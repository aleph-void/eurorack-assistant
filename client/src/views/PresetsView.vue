<script setup>
// Every RobotoRack preset the user keeps here, whichever module it is a
// preset of. A module's own page (/modules/:id/presets) is where presets are
// built and asked for; this is where they are looked after together: which
// module each belongs to — and moving one that is filed under the wrong one —
// downloading, deleting, and SENDING some to a linked RobotoService, which
// puts them into the RobotoRack library on that computer, where every
// RobotoRack module in VCV Rack lists them. Nothing here talks to that
// computer: a delivery waits until the program fetches it, so the page asks
// again while one is on its way.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { RouterLink } from 'vue-router';
import { api } from '../api.js';
import { dialog } from '../dialog.js';

const POLL_MS = 5000;

const presets = ref([]);
const modules = ref([]);
const devices = ref([]);
const deliveries = ref([]);
const deviceId = ref(null);
const picked = ref([]);
const filter = ref('');
const error = ref('');
const loading = ref(true);
const busy = ref(false);
let timer = null;
let gone = false;

const origin = window.location.origin;

function show(page) {
  presets.value = page.presets;
  modules.value = page.modules;
  devices.value = page.devices;
  deliveries.value = page.deliveries;
  if (!devices.value.some((d) => d.id === deviceId.value)) deviceId.value = devices.value[0]?.id ?? null;
  // A preset that went away is not sent.
  picked.value = picked.value.filter((id) => presets.value.some((p) => p.id === id));
}
const reload = async (options) => show(await api.get('/api/presets', options));

// Asks again only while a delivery can still change, and quietly.
function schedule() {
  clearTimeout(timer);
  if (gone || !deliveries.value.some((d) => !d.finished)) return;
  timer = setTimeout(async () => {
    try {
      await reload({ quiet: true });
    } catch {
      /* the next one may work */
    }
    schedule();
  }, POLL_MS);
}
watch(deliveries, schedule);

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

onMounted(async () => {
  await guarded(reload);
  loading.value = false;
});
onBeforeUnmount(() => {
  gone = true;
  clearTimeout(timer);
});

const moduleName = (m) => `${m.manufacturer} ${m.name}`.trim();
const shown = computed(() => {
  const words = filter.value.trim().toLowerCase();
  if (!words) return presets.value;
  return presets.value.filter((p) => `${p.name} ${moduleName(p.module)}`.toLowerCase().includes(words));
});

// Where a preset can be filed: the user's racked modules, plus the one it is
// under now when that has left the racks.
const choices = (preset) =>
  modules.value.some((m) => m.id === preset.module.id) ? modules.value : [preset.module, ...modules.value];

const moveTo = (preset, event) =>
  guarded(async () => {
    const moduleId = Number(event.target.value);
    try {
      const moved = await api.put(`/api/presets/${preset.id}`, { module_id: moduleId });
      presets.value = presets.value.map((p) => (p.id === moved.id ? moved : p));
    } catch (e) {
      // The select shows what was asked for; it goes back to what is true.
      event.target.value = String(preset.module.id);
      throw e;
    }
  });

function size(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

async function removePreset(preset) {
  const ok = await dialog.confirm({
    title: 'Delete preset',
    message: `Delete "${preset.name}" (${moduleName(preset.module)})? Only the copy kept here goes: the preset in RobotoRack's own library is not touched.`,
    confirmLabel: 'Delete',
    danger: true,
  });
  if (!ok) return;
  await guarded(async () => {
    await api.delete(`/api/presets/${preset.id}`);
    await reload();
  });
}

// ---- sending ----
const allShownPicked = computed(
  () => shown.value.length > 0 && shown.value.every((p) => picked.value.includes(p.id))
);
function pickAll(event) {
  const ids = shown.value.map((p) => p.id);
  picked.value = event.target.checked
    ? [...new Set([...picked.value, ...ids])]
    : picked.value.filter((id) => !ids.includes(id));
}
const canSend = computed(() => !!deviceId.value && picked.value.length > 0 && !busy.value);
const send = () =>
  guarded(async () => {
    await api.post('/api/presets/send', { device_id: deviceId.value, preset_ids: picked.value });
    picked.value = [];
    await reload();
  });
const cancelDelivery = (delivery) =>
  guarded(async () => {
    await api.post(`/api/presets/deliveries/${delivery.id}/cancel`);
    await reload();
  });

function deliveryText(delivery) {
  if (delivery.status === 'waiting') {
    return delivery.finished
      ? 'That computer is no longer linked, so it will not arrive'
      : 'Waiting for that computer to fetch it';
  }
  if (delivery.status === 'delivered') {
    return delivery.result_name && delivery.result_name !== delivery.preset_name
      ? `In the RobotoRack library there as “${delivery.result_name}”`
      : 'In the RobotoRack library there';
  }
  if (delivery.status === 'expired') {
    return 'Expired: the computer did not fetch it in a day. Is RobotoService running, and up to date?';
  }
  if (delivery.status === 'cancelled') return 'Withdrawn';
  return delivery.error || 'Failed';
}
const when = (row) =>
  `${new Date(row.created_at).toLocaleString()}${row.device ? ` to ${row.device.name}` : ''}`;
</script>

<template>
  <h1>RobotoRack presets</h1>
  <p class="muted">
    The presets RobotoService built for your modules, kept here. Build one, or fetch the ones a
    computer has built, on a module's own <em>RobotoRack presets</em> page. Send presets from here
    to a linked computer and they are added to the RobotoRack library there, ready to load into
    any RobotoRack module in VCV Rack.
  </p>
  <p v-if="error" class="error" role="alert" data-test="presets-error">{{ error }}</p>
  <p v-if="loading" class="muted">Loading…</p>
  <template v-else>
    <div class="panel">
      <p v-if="presets.length === 0" class="muted" data-test="presets-empty">
        No presets are kept yet. Open a module and choose <em>RobotoRack presets</em> to build one
        or to fetch the ones a linked computer has built.
      </p>
      <template v-else>
        <div class="row">
          <div>
            <label for="preset-filter">Find</label>
            <input
              id="preset-filter"
              v-model="filter"
              type="search"
              placeholder="Preset or module"
              data-test="preset-filter"
            />
          </div>
        </div>
        <div class="table-wrap">
          <table data-test="presets-table">
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    class="tick"
                    aria-label="Select every preset shown"
                    :checked="allShownPicked"
                    data-test="pick-all"
                    @change="pickAll"
                  />
                </th>
                <th>Preset</th>
                <th>Module</th>
                <th>Notes</th>
                <th>Size</th>
                <th>From</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="preset in shown" :key="preset.id" :data-test="`preset-${preset.id}`">
                <td>
                  <input
                    v-model="picked"
                    type="checkbox"
                    class="tick"
                    :value="preset.id"
                    :aria-label="`Select ${preset.name}`"
                    :data-test="`pick-${preset.id}`"
                  />
                </td>
                <td data-label="Preset">
                  <RouterLink :to="`/presets/${preset.id}`" :data-test="`open-preset-${preset.id}`">
                    <strong>{{ preset.name }}</strong>
                  </RouterLink>
                </td>
                <td data-label="Module">
                  <select
                    :value="preset.module.id"
                    :disabled="busy"
                    :aria-label="`Module ${preset.name} is a preset of`"
                    :data-test="`module-of-${preset.id}`"
                    @change="moveTo(preset, $event)"
                  >
                    <option v-for="m in choices(preset)" :key="m.id" :value="m.id">
                      {{ moduleName(m) }}{{ m.racked === false ? ' (no longer racked)' : '' }}
                    </option>
                  </select>
                  <RouterLink
                    v-if="preset.module.racked"
                    :to="`/modules/${preset.module.id}/presets`"
                    :data-test="`open-module-${preset.id}`"
                  >
                    Open
                  </RouterLink>
                </td>
                <td data-label="Notes">{{ preset.notes || '' }}</td>
                <td data-label="Size">{{ size(preset.bytes) }}</td>
                <td data-label="From">{{ preset.device_name }}</td>
                <td>
                  <a
                    :href="`/api/presets/${preset.id}/file`"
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
        <p v-if="shown.length === 0" class="muted">No preset matches.</p>

        <h2>Send to RobotoRack</h2>
        <p v-if="devices.length === 0" class="muted" data-test="no-device">
          No computer is linked yet. Run <code>RobotoService pair {{ origin }}</code> on yours and
          enter its code under <RouterLink to="/link">Link a device</RouterLink>.
        </p>
        <div v-else class="row">
          <div class="shrink">
            <label for="send-device">Linked computer</label>
            <select id="send-device" v-model="deviceId" data-test="send-device">
              <option v-for="d in devices" :key="d.id" :value="d.id">{{ d.name }}</option>
            </select>
          </div>
          <div class="shrink">
            <button type="button" style="margin: 0" :disabled="!canSend" data-test="send-presets" @click="send">
              Send {{ picked.length || '' }} {{ picked.length === 1 ? 'preset' : 'presets' }}
            </button>
          </div>
        </div>
        <p v-if="devices.length" class="muted">
          Tick the presets to send. That computer fetches them the next time RobotoService looks
          here, usually within seconds while it is running. Nothing in its library is replaced: a
          name that is taken gets a number.
        </p>
      </template>
    </div>

    <div v-if="deliveries.length" class="panel">
      <h2>Sent</h2>
      <ul data-test="deliveries">
        <li v-for="delivery in deliveries" :key="delivery.id" :data-test="`delivery-${delivery.id}`">
          <strong>{{ delivery.preset_name || 'A deleted preset' }}</strong>:
          <span :class="{ error: delivery.status === 'failed' }">{{ deliveryText(delivery) }}</span>
          <span class="muted"> · {{ when(delivery) }}</span>
          <button
            v-if="delivery.status === 'waiting'"
            type="button"
            class="linklike"
            :disabled="busy"
            :data-test="`cancel-delivery-${delivery.id}`"
            @click="cancelDelivery(delivery)"
          >
            Withdraw
          </button>
        </li>
      </ul>
    </div>
  </template>
</template>
