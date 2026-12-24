<script setup>
// Building a rack's modules with RobotoService, a program on the user's own
// computer: choose, preview, confirm, follow. Nothing here talks to that
// computer. The server keeps what was confirmed until the program fetches it,
// so the page can be closed as soon as the batch is listed below and opened
// again to see how it went.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { RouterLink } from 'vue-router';
import { api } from '../../api.js';
import { toast } from '../../toast.js';

const props = defineProps({
  recordId: { type: Number, required: true },
  rackName: { type: String, default: '' },
});

const POLL_MS = 5000;

const modules = ref([]);
const devices = ref([]);
const deviceId = ref(null);
const maxRequests = ref('');
const preview = ref(null);
const batches = ref([]);
const error = ref('');
const loading = ref(true);
const busy = ref(false);
// What the preview on screen was made of, and the id its confirmation goes
// out under: sending it again after a lost answer is safe.
let previewed = null;
let submissionId = null;
let timer = null;
let gone = false;

const base = computed(() => `/api/racks/${props.recordId}/build`);
const origin = window.location.origin;

const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

const choices = () => ({
  items: modules.value.map((m) => ({
    module_id: m.module_id,
    exclude: !m.include,
    manual_id: m.manual_id,
    prompt: m.prompt,
    prompt_only: m.prompt_only,
    separate: m.separate,
  })),
  max_requests: maxRequests.value === '' ? undefined : Number(maxRequests.value),
});

async function guarded(action) {
  error.value = '';
  busy.value = true;
  try {
    await action();
  } catch (e) {
    error.value = e.message;
  } finally {
    busy.value = false;
  }
}

async function loadBatches(options) {
  batches.value = await api.get(`/api/roboto/batches?rack_id=${props.recordId}`, options);
}

// Asks again only while something can still change, and quietly: a request
// that failed is made again in a moment, which is not news.
function schedule() {
  clearTimeout(timer);
  if (gone || !batches.value.some((b) => !b.finished)) return;
  timer = setTimeout(async () => {
    try {
      await loadBatches({ quiet: true });
    } catch {
      /* the next one may work */
    }
    schedule();
  }, POLL_MS);
}
watch(batches, schedule);

async function load() {
  loading.value = true;
  await guarded(async () => {
    const options = await api.get(base.value);
    modules.value = options.modules.map((m) => ({
      ...m,
      include: true,
      manual_id: m.default_manual_id,
      prompt: '',
      prompt_only: false,
      separate: false,
    }));
    devices.value = options.devices;
    deviceId.value = options.devices[0]?.id ?? null;
    await loadBatches();
  });
  loading.value = false;
}
onMounted(load);
watch(base, load);
onBeforeUnmount(() => {
  gone = true;
  clearTimeout(timer);
});

// A preview is only worth confirming while it shows what would be sent.
watch([modules, maxRequests], () => (preview.value = null), { deep: true });

const makePreview = () =>
  guarded(async () => {
    const asked = choices();
    const answer = await api.post(`${base.value}/preview`, asked);
    // Changed while it was being worked out: it is of something else now.
    if (JSON.stringify(choices()) !== JSON.stringify(asked)) return;
    previewed = asked;
    submissionId = newId();
    preview.value = answer;
  });

const confirmBatch = () =>
  guarded(async () => {
    await api.post(base.value, {
      ...previewed,
      digest: preview.value.digest,
      device_id: deviceId.value,
      submission_id: submissionId,
    });
    preview.value = null;
    await loadBatches();
  });

// A zip rather than JSON, so it does not go through api.js — but a failure is
// said the way api.js says one.
const download = () =>
  guarded(async () => {
    try {
      const res = await fetch(`${base.value}/manifest`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(previewed),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error || `Request failed (${res.status})`);
      }
      const link = document.createElement('a');
      link.href = URL.createObjectURL(await res.blob());
      link.download = `${props.rackName || 'rack'}_build.zip`;
      link.click();
      URL.revokeObjectURL(link.href);
    } catch (e) {
      toast.error(e.message);
      throw e;
    }
  });

const replace = (batch) => {
  batches.value = batches.value.map((b) => (b.id === batch.id ? batch : b));
};
const cancel = (batch) =>
  guarded(async () => replace(await api.post(`/api/roboto/batches/${batch.id}/cancel`)));

const RETRYABLE = ['failed', 'cancelled', 'attention'];
const retryable = (batch) =>
  batch.status === 'delivered'
    ? batch.items.filter((i) => RETRYABLE.includes(i.state)).map((i) => i.item_id)
    : [];
const retry = (batch) =>
  guarded(async () =>
    replace(await api.post(`/api/roboto/batches/${batch.id}/retry`, { item_ids: retryable(batch) }))
  );
const isPending = (batch, operation) => batch.pending_commands.includes(operation);

const STATES = {
  awaiting_approval: 'Waiting for your approval on that computer',
  queued: 'Queued',
  paused: 'Paused',
  running: 'Building',
  publishing: 'Saving',
  attention: 'Needs a decision on that computer',
  completed: 'Done',
  partially_completed: 'Done, but not everything succeeded',
  failed: 'Failed',
  cancelled: 'Cancelled',
  excluded: 'Not included',
  waiting: 'Waiting',
  expired: 'Expired',
  rejected: 'Refused',
};
const stateText = (state) => STATES[state] ?? state;

const ENDED_HERE = ['cancelled', 'expired', 'rejected'];
function batchText(batch) {
  if (ENDED_HERE.includes(batch.status)) {
    return batch.status === 'expired'
      ? 'Expired: the computer did not fetch it in time'
      : stateText(batch.status);
  }
  const settled = batch.items.every((i) => ['completed', 'excluded'].includes(i.state));
  if ((!batch.device || batch.device.revoked) && !settled) {
    return 'That computer is no longer linked, so no more is known';
  }
  if (batch.status === 'waiting') return 'Waiting for that computer to fetch it';
  return batch.state ? stateText(batch.state) : 'Queued';
}

const batchFacts = (batch) =>
  [
    `${new Date(batch.created_at).toLocaleString()}${batch.device ? ` on ${batch.device.name}` : ''}`,
    ...(batch.requests?.used !== undefined ? [`${batch.requests.used} AI requests`] : []),
  ].join(', ');

const DECISIONS = {
  build: 'Will be built',
  excluded: 'Not included',
  missing_input: 'Needs a manual or instructions',
};
const canConfirm = computed(() => preview.value?.can_submit && deviceId.value && !busy.value);
const moduleName = (m) => `${m.manufacturer} ${m.name}`;
const itemName = (item) =>
  moduleName(item) +
  (item.quantity > 1 ? ` ×${item.quantity}` : '') +
  (item.variant ? ` (${item.variant})` : '');
</script>

<template>
  <div data-test="build-panel">
    <p class="muted">
      RobotoService, a program on your own computer, builds a software version of each module for VCV
      Rack. It sends the manuals and instructions chosen here to its own AI provider, at your cost.
      Your notes and questions are never sent.
    </p>
    <p v-if="error" class="error" role="alert" data-test="build-error">{{ error }}</p>
    <p v-if="loading" class="muted">Loading…</p>
    <template v-else>
      <div v-if="modules.length" class="table-wrap">
        <table data-test="build-modules">
          <thead>
            <tr>
              <th>Build</th>
              <th>Module</th>
              <th>Manual</th>
              <th>Instructions</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="m in modules" :key="m.module_id">
              <td data-label="Build">
                <input
                  v-model="m.include"
                  type="checkbox"
                  class="tick"
                  :aria-label="`Build ${moduleName(m)}`"
                  :data-test="`include-${m.module_id}`"
                />
              </td>
              <td data-label="Module">
                {{ moduleName(m) }}<template v-if="m.quantity > 1"> ×{{ m.quantity }}</template>
                <div v-if="m.quantity > 1">
                  <label class="inline-check">
                    <input
                      v-model="m.separate"
                      type="checkbox"
                      :disabled="!m.include"
                      :data-test="`separate-${m.module_id}`"
                    />
                    build each one separately
                  </label>
                </div>
              </td>
              <td data-label="Manual">
                <select
                  v-model="m.manual_id"
                  :disabled="!m.include"
                  :aria-label="`Manual for ${moduleName(m)}`"
                  :data-test="`manual-${m.module_id}`"
                >
                  <option :value="null">None</option>
                  <option v-for="manual in m.manuals" :key="manual.id" :value="manual.id">
                    {{ manual.name }}{{ manual.own ? ' (your upload)' : '' }}
                  </option>
                </select>
              </td>
              <td data-label="Instructions">
                <textarea
                  v-model="m.prompt"
                  class="instructions"
                  rows="1"
                  :disabled="!m.include"
                  :placeholder="m.manual_id ? 'Optional' : 'What should it do?'"
                  :aria-label="`Instructions for ${moduleName(m)}`"
                  :data-test="`prompt-${m.module_id}`"
                ></textarea>
                <label v-if="m.include && !m.manual_id && !m.prompt.trim()" class="inline-check">
                  <input
                    v-model="m.prompt_only"
                    type="checkbox"
                    :data-test="`prompt-only-${m.module_id}`"
                  />
                  build from its name alone
                </label>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="row">
        <div>
          <label for="build-device">On</label>
          <select id="build-device" v-model="deviceId" :disabled="!devices.length" data-test="device">
            <option v-for="d in devices" :key="d.id" :value="d.id">{{ d.name }}</option>
          </select>
        </div>
        <div>
          <label for="build-max">At most this many AI requests</label>
          <input
            id="build-max"
            v-model="maxRequests"
            type="number"
            min="1"
            placeholder="that computer's own limit"
            data-test="max-requests"
          />
        </div>
      </div>
      <p v-if="devices.length === 0" class="muted" data-test="no-device">
        No computer is linked yet. Run <code>RobotoService pair {{ origin }}</code> on yours and enter
        its code under <RouterLink to="/link">Link a device</RouterLink>, or preview and download the
        batch.
      </p>
      <div class="actions spaced">
        <button :disabled="busy || modules.length === 0" data-test="preview" @click="makePreview">
          Preview
        </button>
      </div>

      <div v-if="preview" class="subpanel" data-test="build-preview">
        <p>
          {{ preview.counts.physical_modules }} modules, {{ preview.counts.builds }} to build,
          {{ preview.counts.excluded }} not included.
          <strong v-if="preview.counts.missing">
            {{ preview.counts.missing }} without a manual or instructions.
          </strong>
          <template v-if="preview.max_requests">At most {{ preview.max_requests }} AI requests.</template>
          What that computer has built before from the same inputs is used again.
        </p>
        <ul>
          <li v-for="item in preview.items" :key="item.item_id">
            {{ itemName(item) }}:
            {{ DECISIONS[item.decision] }}<template v-if="item.manual"> from {{ item.manual }}</template>
          </li>
        </ul>
        <div class="actions">
          <button :disabled="!canConfirm" data-test="confirm" @click="confirmBatch">
            Build {{ preview.counts.builds }}
          </button>
          <button
            class="secondary"
            :disabled="busy || !preview.can_submit"
            title="For a computer that is not linked: unpack it and run RobotoService submit --manifest rack.json"
            data-test="download"
            @click="download"
          >
            Download instead
          </button>
        </div>
      </div>

      <div v-for="batch in batches" :key="batch.id" class="subpanel" :data-test="`batch-${batch.id}`">
        <p>
          <strong role="status">{{ batchText(batch) }}</strong>
          <span class="muted">
            — {{ batchFacts(batch) }}
          </span>
        </p>
        <p v-if="batch.error || batch.command_error" class="error">
          {{ batch.error || batch.command_error }}
        </p>
        <p v-if="batch.status === 'waiting' && !batch.finished" class="muted">
          You can close this page. The batch starts when that computer is on.
        </p>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Module</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="item in batch.items" :key="item.item_id">
                <td data-label="Module">
                  {{ itemName(item) }}
                </td>
                <td data-label="Result">
                  {{ stateText(item.state)
                  }}<template v-if="item.preset">: preset "{{ item.preset }}"</template>
                  <div v-if="item.error" class="error">{{ item.error.message }}</div>
                  <div v-for="(warning, index) in item.warnings" :key="index" class="muted">{{ warning }}</div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-if="!batch.finished || retryable(batch).length" class="actions spaced">
          <button
            v-if="!batch.finished"
            class="danger"
            :disabled="busy || isPending(batch, 'cancelBatch')"
            :data-test="`cancel-${batch.id}`"
            @click="cancel(batch)"
          >
            {{ isPending(batch, 'cancelBatch') ? 'Cancelling…' : 'Cancel what is left' }}
          </button>
          <button
            v-if="retryable(batch).length"
            :disabled="busy || isPending(batch, 'retryItems') || !batch.device || batch.device.revoked"
            :data-test="`retry-${batch.id}`"
            @click="retry(batch)"
          >
            {{
              isPending(batch, 'retryItems')
                ? 'Retrying…'
                : `Retry ${retryable(batch).length} that did not succeed`
            }}
          </button>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.tick {
  width: auto;
  margin: 0;
}

.instructions {
  min-width: 12rem;
  margin: 0;
}
</style>
