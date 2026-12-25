<script setup>
// A module as software: the presets RobotoService built for it. RobotoService
// is a program on the user's own computer, linked like the oscilloscope, and
// nothing here talks to it — the server keeps what was asked until the
// program fetches it. Three things happen on this page: a preset is BUILT
// (the manual chosen here and the instructions typed go to that computer,
// which sends them to its own AI provider), the presets that computer built
// for this module are ASKED FOR, and what arrived is kept here — downloaded
// as the file Rack's "Import preset" reads, or deleted. Private to the user:
// the module record is shared, what their computer made of it is not.
//
// The page reads its own endpoint rather than the module payload: a preset
// arrives from another computer, not from anything the page did, so it asks
// again while something is still on its way.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { RouterLink } from 'vue-router';
import { api } from '../../api.js';
import { dialog } from '../../dialog.js';

const props = defineProps({
  module: { type: Object, required: true },
  moduleId: { type: String, required: true },
});

const POLL_MS = 5000;

const presets = ref([]);
const requests = ref([]);
const builds = ref([]);
const devices = ref([]);
const manuals = ref([]);
const deviceId = ref(null);
const manualId = ref(null);
const prompt = ref('');
const error = ref('');
const loading = ref(true);
const busy = ref(false);
let timer = null;
let gone = false;
// The id the next build goes out under: sending it again after a lost
// answer queues nothing twice. A new one once it has been taken.
let submissionId = null;

const base = computed(() => `/api/modules/${props.moduleId}/presets`);
const origin = window.location.origin;

const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

function show(page) {
  presets.value = page.presets;
  requests.value = page.requests;
  builds.value = page.builds;
  devices.value = page.devices;
  manuals.value = page.build.manuals;
  if (!devices.value.some((d) => d.id === deviceId.value)) deviceId.value = devices.value[0]?.id ?? null;
  return page;
}

const waiting = computed(
  () => requests.value.some((r) => !r.finished) || builds.value.some((b) => !b.finished)
);

// Asks again only while something can still change, and quietly: a request
// that failed is made again in a moment, which is not news.
function schedule() {
  clearTimeout(timer);
  if (gone || !waiting.value) return;
  timer = setTimeout(async () => {
    try {
      show(await api.get(base.value, { quiet: true }));
    } catch {
      /* the next one may work */
    }
    schedule();
  }, POLL_MS);
}
watch([requests, builds], schedule);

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

async function load() {
  loading.value = true;
  await guarded(async () => {
    manualId.value = show(await api.get(base.value)).build.default_manual_id;
  });
  loading.value = false;
}
onMounted(load);
watch(base, load);
onBeforeUnmount(() => {
  gone = true;
  clearTimeout(timer);
});

const reload = async () => show(await api.get(base.value));

// ---- building one ----
const canBuild = computed(
  () => !!deviceId.value && !busy.value && (manualId.value !== null || prompt.value.trim() !== '')
);
const buildPreset = () =>
  guarded(async () => {
    submissionId ??= newId();
    await api.post(`${base.value}/builds`, {
      device_id: deviceId.value,
      submission_id: submissionId,
      manual_id: manualId.value,
      prompt: prompt.value.trim() || undefined,
    });
    submissionId = null;
    prompt.value = '';
    await reload();
  });
const cancelBuild = (build) =>
  guarded(async () => {
    await api.post(`/api/roboto/batches/${build.id}/cancel`);
    await reload();
  });

const BUILD_STATES = {
  awaiting_approval: 'Waiting for your approval on that computer',
  queued: 'Queued',
  paused: 'Paused',
  running: 'Building',
  publishing: 'Saving',
  attention: 'Needs a decision on that computer',
  succeeded: 'Built',
  completed: 'Built',
  failed: 'Failed',
  cancelled: 'Cancelled',
  waiting: 'Waiting for that computer to fetch it',
  expired: 'Expired: the computer did not fetch it in time',
  rejected: 'Refused',
};
const ENDED_HERE = ['cancelled', 'expired', 'rejected'];
function buildText(build) {
  if (ENDED_HERE.includes(build.status)) return BUILD_STATES[build.status];
  const item = build.items[0];
  const settled = build.items.every((i) => ['succeeded', 'completed'].includes(i.state));
  if ((!build.device || build.device.revoked) && !settled) {
    return 'That computer is no longer linked, so no more is known';
  }
  const text = BUILD_STATES[item?.state] ?? item?.state ?? 'Queued';
  return item?.stage && !build.finished ? `${text}: ${item.stage}` : text;
}
const buildProblem = (build) => build.error || build.items.find((i) => i.error)?.error?.message || '';
const canCancel = (build) =>
  build.whole && !build.finished && !build.pending_commands.includes('cancelBatch');

// ---- asking for what was built ----
const askForPresets = () =>
  guarded(async () => {
    await api.post(`${base.value}/requests`, { device_id: deviceId.value });
    await reload();
  });
const cancelRequest = (request) =>
  guarded(async () => {
    await api.post(`${base.value}/requests/${request.id}/cancel`);
    await reload();
  });
const asking = computed(() => requests.value.some((r) => !r.finished && r.device?.id === deviceId.value));

function requestText(request) {
  if (request.status === 'waiting') {
    return request.finished
      ? 'That computer is no longer linked, so no answer will come'
      : 'Waiting for that computer to fetch the request';
  }
  if (request.status === 'done') {
    if (request.received === 0) return 'That computer has no presets built for this module';
    return `${request.received} ${request.received === 1 ? 'preset' : 'presets'} received`;
  }
  if (request.status === 'expired') {
    return 'Expired: the computer did not answer in a day. Is RobotoService running, and up to date?';
  }
  if (request.status === 'cancelled') return 'Withdrawn';
  return request.error || 'Failed';
}
const when = (row) =>
  `${new Date(row.created_at).toLocaleString()}${row.device ? ` on ${row.device.name}` : ''}`;

// ---- what is kept ----
function size(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
const received = (preset) => new Date(preset.updated_at || preset.created_at).toLocaleDateString();

async function removePreset(preset) {
  const ok = await dialog.confirm({
    title: 'Delete preset',
    message: `Delete "${preset.name}" from this module? Only the copy kept here goes: the preset in RobotoRack's own library is not touched.`,
    confirmLabel: 'Delete',
    danger: true,
  });
  if (!ok) return;
  await guarded(async () => {
    await api.delete(`${base.value}/${preset.id}`);
    presets.value = presets.value.filter((p) => p.id !== preset.id);
  });
}
</script>

<template>
  <details open class="panel" data-test="presets">
    <summary>
      <h2>RobotoRack presets</h2>
      <span class="summary-count">
        {{ presets.length }} {{ presets.length === 1 ? 'preset' : 'presets' }}
      </span>
    </summary>
    <div class="panel-body">
      <p class="muted" style="margin-top: 0">
        RobotoService, a program on your own computer, builds a software version of this module for
        VCV Rack: a preset. Have it build one here, ask it for the presets it has built for this
        module, and keep them here to download wherever you are. Private to you.
      </p>
      <p v-if="error" class="error" role="alert" data-test="presets-error">{{ error }}</p>
      <p v-if="loading" class="muted">Loading…</p>
      <template v-else>
        <div v-if="presets.length" class="table-wrap">
          <table data-test="presets-table">
            <thead>
              <tr>
                <th>Preset</th>
                <th>Size</th>
                <th>From</th>
                <th>Received</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="preset in presets" :key="preset.id" :data-test="`preset-${preset.id}`">
                <td data-label="Preset">
                  <RouterLink :to="`/presets/${preset.id}`" :data-test="`open-preset-${preset.id}`">
                    <strong>{{ preset.name }}</strong>
                  </RouterLink>
                  <span v-if="preset.notes" class="muted">
                    · {{ preset.notes }} {{ preset.notes === 1 ? 'note' : 'notes' }}
                  </span>
                </td>
                <td data-label="Size">{{ size(preset.bytes) }}</td>
                <td data-label="From">{{ preset.device_name }}</td>
                <td data-label="Received">{{ received(preset) }}</td>
                <td>
                  <a
                    :href="`${base}/${preset.id}/file`"
                    :download="preset.file_name"
                    :data-test="`download-preset-${preset.id}`"
                  >
                    Download
                  </a>
                  <button
                    type="button"
                    class="linklike"
                    :disabled="busy"
                    :data-test="`delete-preset-${preset.id}`"
                    @click="removePreset(preset)"
                  >
                    Delete
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else class="muted" data-test="presets-empty">No presets are kept for this module yet.</p>
        <p v-if="presets.length" class="muted">
          A downloaded file is what <em>Import preset…</em> in RobotoRack reads. To put presets
          straight into RobotoRack on a linked computer, or to file one under another module, see
          <RouterLink to="/presets">all presets</RouterLink>.
        </p>

        <p v-if="devices.length === 0" class="muted" data-test="no-device">
          No computer is linked yet. Run <code>RobotoService pair {{ origin }}</code> on yours and
          enter its code under <RouterLink to="/link">Link a device</RouterLink>.
        </p>
        <template v-else>
          <div class="row">
            <div class="shrink">
              <label for="preset-device">Linked computer</label>
              <select id="preset-device" v-model="deviceId" data-test="preset-device">
                <option v-for="d in devices" :key="d.id" :value="d.id">{{ d.name }}</option>
              </select>
            </div>
          </div>

          <h3>Get the presets it has built</h3>
          <p class="muted">
            Asks that computer for every preset it built for this module. It answers the next time
            RobotoService looks here, usually within seconds while it is running. Nothing is built
            and no AI request is made.
          </p>
          <div class="actions">
            <button type="button" :disabled="busy || asking" data-test="request-presets" @click="askForPresets">
              {{ asking ? 'Asked…' : 'Request presets' }}
            </button>
          </div>
        </template>
        <ul v-if="requests.length" data-test="preset-requests">
          <li v-for="request in requests" :key="request.id" :data-test="`preset-request-${request.id}`">
            <span :class="{ error: request.status === 'failed' }">{{ requestText(request) }}</span>
            <span class="muted"> · {{ when(request) }}</span>
            <button
              v-if="request.status === 'waiting'"
              type="button"
              class="linklike"
              :disabled="busy"
              :data-test="`cancel-request-${request.id}`"
              @click="cancelRequest(request)"
            >
              Withdraw
            </button>
            <ul v-if="request.skipped.length" class="muted">
              <li v-for="(skipped, index) in request.skipped" :key="index">
                {{ skipped.name }}: {{ skipped.message }}
              </li>
            </ul>
          </li>
        </ul>

        <template v-if="devices.length">
          <h3>Build a preset</h3>
          <p class="muted">
            That computer fetches the manual chosen here and builds from it, with its own AI
            provider and at your cost. Your notes and questions are never sent. When it is built,
            request the presets above to keep a copy here.
          </p>
          <form class="row" data-test="build-form" @submit.prevent="buildPreset">
            <div class="shrink">
              <label for="preset-manual">Manual to send</label>
              <select id="preset-manual" v-model="manualId" data-test="build-manual">
                <option :value="null">None</option>
                <option v-for="manual in manuals" :key="manual.id" :value="manual.id">
                  {{ manual.name }}{{ manual.own ? ' (your upload)' : '' }}
                </option>
              </select>
            </div>
            <div style="flex: 2">
              <label for="preset-prompt">Instructions</label>
              <textarea
                id="preset-prompt"
                v-model="prompt"
                rows="1"
                :placeholder="manualId ? 'Optional' : 'What should it do?'"
                data-test="build-prompt"
              ></textarea>
            </div>
            <div class="shrink">
              <button type="submit" style="margin: 0" :disabled="!canBuild" data-test="build-preset">
                Build preset
              </button>
            </div>
          </form>
        </template>
        <ul v-if="builds.length" data-test="preset-builds">
          <li v-for="build in builds" :key="build.id" :data-test="`preset-build-${build.id}`">
            {{ buildText(build) }}
            <strong v-if="build.items[0]?.preset">“{{ build.items[0].preset }}”</strong>
            <span class="muted">
              · {{ when(build) }}<template v-if="!build.whole">, with the rest of {{ build.rack_name }}</template>
            </span>
            <button
              v-if="canCancel(build)"
              type="button"
              class="linklike"
              :disabled="busy"
              :data-test="`cancel-build-${build.id}`"
              @click="cancelBuild(build)"
            >
              Cancel
            </button>
            <div v-if="buildProblem(build)" class="error">{{ buildProblem(build) }}</div>
          </li>
        </ul>
      </template>
    </div>
  </details>
</template>
