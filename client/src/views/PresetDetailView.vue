<script setup>
// One kept preset: what it is, the module it belongs to, where it was sent,
// and the NOTES on it. A preset is a file with a name, and the name is all
// that said which of three attempts at the filter this one is; the notes are
// where that is written down, as many as it takes, each with its day.
// Everything else here is what the list of all presets does, for this one.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { RouterLink, useRouter } from 'vue-router';
import { api } from '../api.js';
import { dialog } from '../dialog.js';

const props = defineProps({ id: { type: String, required: true } });
const router = useRouter();

const POLL_MS = 5000;

const preset = ref(null);
const deviceId = ref(null);
const draft = ref('');
const editingId = ref(null);
const edit = ref('');
const error = ref('');
const loading = ref(true);
const busy = ref(false);
let timer = null;
let gone = false;

const base = computed(() => `/api/presets/${props.id}`);
const origin = window.location.origin;

function show(record) {
  preset.value = record;
  if (!record.devices.some((d) => d.id === deviceId.value)) deviceId.value = record.devices[0]?.id ?? null;
}
const reload = async (options) => show(await api.get(base.value, options));

// Asks again only while a delivery can still change, and quietly.
function schedule() {
  clearTimeout(timer);
  if (gone || !preset.value?.deliveries.some((d) => !d.finished)) return;
  timer = setTimeout(async () => {
    try {
      await reload({ quiet: true });
    } catch {
      /* the next one may work */
    }
    schedule();
  }, POLL_MS);
}
watch(preset, schedule);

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
  preset.value = null;
  await guarded(reload);
  loading.value = false;
}
onMounted(load);
watch(base, load);
onBeforeUnmount(() => {
  gone = true;
  clearTimeout(timer);
});

const moduleName = (m) => `${m.manufacturer} ${m.name}`.trim();
const choices = computed(() => {
  const { module, modules } = preset.value;
  return modules.some((m) => m.id === module.id) ? modules : [module, ...modules];
});

const moveTo = (event) =>
  guarded(async () => {
    try {
      await api.put(base.value, { module_id: Number(event.target.value) });
      await reload();
    } catch (e) {
      // The select shows what was asked for; it goes back to what is true.
      event.target.value = String(preset.value.module.id);
      throw e;
    }
  });

function size(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
const day = (value) => new Date(value).toLocaleDateString();

async function removePreset() {
  const ok = await dialog.confirm({
    title: 'Delete preset',
    message: `Delete "${preset.value.name}" and its notes? Only the copy kept here goes: the preset in RobotoRack's own library is not touched.`,
    confirmLabel: 'Delete',
    danger: true,
  });
  if (!ok) return;
  await guarded(async () => {
    await api.delete(base.value);
    router.push('/presets');
  });
}

// ---- notes ----
const addNote = () =>
  guarded(async () => {
    await api.post(`${base.value}/notes`, { body: draft.value.trim() });
    draft.value = '';
    await reload();
  });

function startEdit(note) {
  editingId.value = note.id;
  edit.value = note.body;
  error.value = '';
}
const saveEdit = (note) =>
  guarded(async () => {
    await api.put(`${base.value}/notes/${note.id}`, { body: edit.value.trim() });
    editingId.value = null;
    await reload();
  });

async function removeNote(note) {
  const ok = await dialog.confirm({
    title: 'Remove note',
    message: 'Remove this note from the preset?',
    confirmLabel: 'Remove',
    danger: true,
  });
  if (!ok) return;
  await guarded(async () => {
    await api.delete(`${base.value}/notes/${note.id}`);
    await reload();
  });
}
const noteDate = (note) =>
  note.updated_at && note.updated_at !== note.created_at
    ? `${day(note.created_at)}, edited ${day(note.updated_at)}`
    : day(note.created_at);

// ---- sending ----
const sending = computed(() =>
  preset.value.deliveries.some((d) => !d.finished && d.device?.id === deviceId.value)
);
const send = () =>
  guarded(async () => {
    await api.post('/api/presets/send', { device_id: deviceId.value, preset_ids: [preset.value.id] });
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
  <p><RouterLink to="/presets">← All presets</RouterLink></p>
  <p v-if="error" class="error" role="alert" data-test="preset-error">{{ error }}</p>
  <p v-if="loading" class="muted">Loading…</p>
  <template v-else-if="preset">
    <h1 data-test="preset-name">{{ preset.name }}</h1>
    <div class="panel" data-test="preset-facts">
      <div class="row">
        <div>
          <label for="preset-module">Preset of</label>
          <select
            id="preset-module"
            :value="preset.module.id"
            :disabled="busy"
            data-test="preset-module"
            @change="moveTo"
          >
            <option v-for="m in choices" :key="m.id" :value="m.id">
              {{ moduleName(m) }}{{ m.racked === false ? ' (no longer racked)' : '' }}
            </option>
          </select>
        </div>
      </div>
      <p class="muted">
        {{ size(preset.bytes) }}<template v-if="preset.device_name">, from {{ preset.device_name }}</template>,
        received {{ day(preset.updated_at || preset.created_at) }}.
        <RouterLink
          v-if="preset.module.racked"
          :to="`/modules/${preset.module.id}/presets`"
          data-test="open-module"
        >
          All presets of {{ moduleName(preset.module) }}
        </RouterLink>
      </p>
      <div class="actions">
        <a :href="`${base}/file`" :download="preset.file_name" data-test="download-preset">Download</a>
        <button type="button" class="linklike" :disabled="busy" data-test="delete-preset" @click="removePreset">
          Delete
        </button>
      </div>
    </div>

    <div class="panel" data-test="preset-notes">
      <h2>Notes</h2>
      <p class="muted">
        What this preset is and how it came out, in your own words. Private to you, and kept only
        here: notes do not travel with the file.
      </p>
      <ul v-if="preset.notes.length">
        <li v-for="note in preset.notes" :key="note.id" :data-test="`note-${note.id}`">
          <template v-if="editingId === note.id">
            <textarea
              v-model="edit"
              rows="3"
              maxlength="5000"
              aria-label="Note"
              :data-test="`edit-note-body-${note.id}`"
            ></textarea>
            <div class="actions">
              <button
                type="button"
                :disabled="busy || !edit.trim()"
                :data-test="`save-note-${note.id}`"
                @click="saveEdit(note)"
              >
                Save
              </button>
              <button type="button" class="secondary" @click="editingId = null">Cancel</button>
            </div>
          </template>
          <template v-else>
            <div style="white-space: pre-wrap">{{ note.body }}</div>
            <span class="muted">{{ noteDate(note) }}</span>
            <button type="button" class="linklike" :data-test="`edit-note-${note.id}`" @click="startEdit(note)">
              Edit
            </button>
            <button
              type="button"
              class="linklike"
              :disabled="busy"
              :data-test="`remove-note-${note.id}`"
              @click="removeNote(note)"
            >
              Remove
            </button>
          </template>
        </li>
      </ul>
      <p v-else class="muted" data-test="notes-empty">No notes on this preset yet.</p>
      <form data-test="note-form" @submit.prevent="addNote">
        <label for="note-body">Add a note</label>
        <textarea
          id="note-body"
          v-model="draft"
          rows="3"
          maxlength="5000"
          placeholder="e.g. Second attempt: the resonance tracks now, but the fold is too bright."
          data-test="note-body"
        ></textarea>
        <div class="actions">
          <button type="submit" :disabled="busy || !draft.trim()" data-test="add-note">Add note</button>
        </div>
      </form>
    </div>

    <div class="panel" data-test="preset-send">
      <h2>Send to RobotoRack</h2>
      <p v-if="preset.devices.length === 0" class="muted" data-test="no-device">
        No computer is linked yet. Run <code>RobotoService pair {{ origin }}</code> on yours and
        enter its code under <RouterLink to="/link">Link a device</RouterLink>.
      </p>
      <div v-else class="row">
        <div class="shrink">
          <label for="send-device">Linked computer</label>
          <select id="send-device" v-model="deviceId" data-test="send-device">
            <option v-for="d in preset.devices" :key="d.id" :value="d.id">{{ d.name }}</option>
          </select>
        </div>
        <div class="shrink">
          <button
            type="button"
            style="margin: 0"
            :disabled="busy || sending || !deviceId"
            data-test="send-preset"
            @click="send"
          >
            {{ sending ? 'Sent…' : 'Send this preset' }}
          </button>
        </div>
      </div>
      <ul v-if="preset.deliveries.length" data-test="deliveries">
        <li v-for="delivery in preset.deliveries" :key="delivery.id" :data-test="`delivery-${delivery.id}`">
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
