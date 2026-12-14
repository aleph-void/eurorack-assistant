<script setup>
// The firmware this module is running and what it ran before. Each update
// is an entry of its own — nothing is overwritten when a new version goes
// on — so the newest is the current one and the rest are its history.
// Private to the user: the module record is shared, the update is yours.
import { computed, reactive, ref } from 'vue';
import { api } from '../../api.js';
import { dialog } from '../../dialog.js';

const props = defineProps({
  module: { type: Object, required: true },
  moduleId: { type: String, required: true },
});
const emit = defineEmits(['reload']);

const history = computed(() => props.module.firmware || []);
const current = computed(() => history.value[0] ?? null);

// Today as the date input reads it: the reader's own calendar day, not UTC's.
function today() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

// When an entry was written here, as a day in the reader's own calendar.
function recordedOn(entry) {
  if (!entry.created_at) return '';
  const date = new Date(entry.created_at);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString();
}

const error = ref('');
const saving = ref(false);
const draft = reactive({ version: '', installed_on: today(), notes: '' });

async function addVersion() {
  if (!draft.version.trim()) return;
  error.value = '';
  saving.value = true;
  try {
    await api.post(`/api/modules/${props.moduleId}/firmware`, {
      version: draft.version.trim(),
      installed_on: draft.installed_on || undefined,
      notes: draft.notes.trim() || undefined,
    });
    draft.version = '';
    draft.installed_on = today();
    draft.notes = '';
    emit('reload');
  } catch (e) {
    error.value = e.message;
  } finally {
    saving.value = false;
  }
}

// ---- correcting one entry ----
const editingId = ref(null);
const edit = reactive({ version: '', installed_on: '', notes: '' });

function startEdit(entry) {
  editingId.value = entry.id;
  edit.version = entry.version;
  edit.installed_on = entry.installed_on || '';
  edit.notes = entry.notes || '';
  error.value = '';
}

async function saveEdit(entry) {
  if (!edit.version.trim()) {
    error.value = 'A firmware entry needs a version';
    return;
  }
  error.value = '';
  try {
    await api.put(`/api/modules/${props.moduleId}/firmware/${entry.id}`, {
      version: edit.version.trim(),
      installed_on: edit.installed_on || undefined,
      notes: edit.notes,
    });
    editingId.value = null;
    emit('reload');
  } catch (e) {
    error.value = e.message;
  }
}

async function removeEntry(entry) {
  const ok = await dialog.confirm({
    title: 'Remove firmware entry',
    message: `Remove firmware ${entry.version} from this module's history?`,
    confirmLabel: 'Remove',
    danger: true,
  });
  if (!ok) return;
  error.value = '';
  try {
    await api.delete(`/api/modules/${props.moduleId}/firmware/${entry.id}`);
    emit('reload');
  } catch (e) {
    error.value = e.message;
  }
}
</script>

<template>
  <details open class="panel" data-test="firmware">
    <summary>
      <h2>Firmware</h2>
      <span class="summary-count">
        {{ history.length }} {{ history.length === 1 ? 'version' : 'versions' }}
      </span>
    </summary>
    <div class="panel-body">
      <p class="muted" style="margin-top: 0">
        Which firmware your module is running, and every version it ran before. Record an update
        when you flash one: the newest entry is the current version, the older ones stay as its
        history, and questions about this module are told which version you are on. Private to
        you.
      </p>

      <p v-if="current" data-test="firmware-current">
        Running <strong>{{ current.version }}</strong>
        <span v-if="current.installed_on" class="muted"> since {{ current.installed_on }}</span>
      </p>
      <p v-else class="muted" data-test="firmware-empty">
        No firmware recorded for this module yet.
      </p>

      <form class="row" data-test="firmware-form" @submit.prevent="addVersion">
        <div>
          <label for="firmware-version">Version</label>
          <input
            id="firmware-version"
            v-model="draft.version"
            placeholder="e.g. 1.2.0"
            maxlength="100"
            data-test="firmware-version"
          />
        </div>
        <div class="shrink">
          <label for="firmware-installed">Installed on</label>
          <input
            id="firmware-installed"
            v-model="draft.installed_on"
            type="date"
            :max="today()"
            data-test="firmware-installed"
          />
        </div>
        <div style="flex: 2">
          <label for="firmware-notes">Notes</label>
          <input
            id="firmware-notes"
            v-model="draft.notes"
            placeholder="What changed (optional)"
            maxlength="2000"
            data-test="firmware-notes"
          />
        </div>
        <div class="shrink">
          <button
            type="submit"
            style="margin: 0"
            :disabled="saving || !draft.version.trim()"
            data-test="firmware-add"
          >
            {{ saving ? 'Saving…' : 'Record version' }}
          </button>
        </div>
      </form>
      <p v-if="error" class="error" data-test="firmware-error">{{ error }}</p>

      <div v-if="history.length" class="table-wrap">
        <table data-test="firmware-history">
          <thead>
            <tr>
              <th>Version</th>
              <th>Installed</th>
              <th>Recorded</th>
              <th>Notes</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(entry, index) in history" :key="entry.id" :data-test="`firmware-${entry.id}`">
              <template v-if="editingId === entry.id">
                <td data-label="Version">
                  <input v-model="edit.version" maxlength="100" :data-test="`edit-firmware-version-${entry.id}`" />
                </td>
                <td data-label="Installed">
                  <input
                    v-model="edit.installed_on"
                    type="date"
                    :max="today()"
                    :data-test="`edit-firmware-installed-${entry.id}`"
                  />
                </td>
                <td data-label="Recorded">{{ recordedOn(entry) }}</td>
                <td data-label="Notes">
                  <input v-model="edit.notes" maxlength="2000" :data-test="`edit-firmware-notes-${entry.id}`" />
                </td>
                <td>
                  <button type="button" :data-test="`save-firmware-${entry.id}`" @click="saveEdit(entry)">
                    Save
                  </button>
                  <button type="button" class="secondary" @click="editingId = null">Cancel</button>
                </td>
              </template>
              <template v-else>
                <td data-label="Version">
                  <strong>{{ entry.version }}</strong>
                  <span v-if="index === 0" class="badge found" style="margin-left: 0.4rem">current</span>
                </td>
                <td data-label="Installed">{{ entry.installed_on }}</td>
                <td data-label="Recorded">{{ recordedOn(entry) }}</td>
                <td data-label="Notes" style="white-space: pre-wrap">{{ entry.notes }}</td>
                <td>
                  <button
                    type="button"
                    class="linklike"
                    :data-test="`edit-firmware-${entry.id}`"
                    @click="startEdit(entry)"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    class="linklike"
                    :data-test="`remove-firmware-${entry.id}`"
                    @click="removeEntry(entry)"
                  >
                    Remove
                  </button>
                </td>
              </template>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </details>
</template>
