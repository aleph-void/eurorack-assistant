// The firmware a user has had on their modules (migration 056).
//
// A history per (user, module): each row is a version the user says went
// onto the module, and the day it did. The newest is what the module runs
// now. Private to the user like a note — the module record is shared, the
// update you flashed last week is yours.

export const MAX_VERSION_LENGTH = 100;
export const MAX_NOTES_LENGTH = 2000;

const DAY_MS = 24 * 60 * 60 * 1000;

// Newest first: the day installed, then the order recorded for two updates
// on the same day.
export const FIRMWARE_ORDER = [
  ['installed_at', 'DESC'],
  ['id', 'DESC'],
];

// A stored date as the day it names. Install dates are kept as midnight UTC
// of the day the user picked, so the UTC date is that day.
const dayOf = (value) => (value ? new Date(value).toISOString().slice(0, 10) : null);

export function firmwareJson(row) {
  return {
    id: row.id,
    module_id: row.module_id,
    version: row.version,
    installed_on: dayOf(row.installed_at),
    notes: row.notes ?? null,
    // When the version was recorded here.
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

// 'YYYY-MM-DD' (what a date input sends) or a full timestamp, as the
// midnight-UTC Date of that day. Tomorrow is allowed — a user ahead of UTC
// is already there — anything later is not a day an update has happened.
export function parseInstallDate(value, now = new Date()) {
  const textValue = String(value ?? '').trim();
  if (!textValue) return { error: 'installed_on must be a date' };
  const day = /^\d{4}-\d{2}-\d{2}$/.test(textValue) ? textValue : null;
  const date = new Date(day ? `${day}T00:00:00Z` : textValue);
  if (Number.isNaN(date.getTime())) return { error: 'installed_on must be a date (YYYY-MM-DD)' };
  const midnight = new Date(`${date.toISOString().slice(0, 10)}T00:00:00Z`);
  if (day && midnight.toISOString().slice(0, 10) !== day) {
    return { error: 'installed_on must be a real date (YYYY-MM-DD)' };
  }
  if (midnight.getTime() > now.getTime() + DAY_MS) {
    return { error: 'installed_on cannot be in the future' };
  }
  return { date: midnight };
}

// The writable fields of a firmware row out of a request body. `partial`
// (an edit) leaves every omitted field alone; a create needs the version and
// takes today for a missing date.
export function readFirmware(body, { partial = false, now = new Date() } = {}) {
  const values = {};
  if (!partial || body?.version !== undefined) {
    const version = String(body?.version ?? '').trim();
    if (!version) return { error: 'version is required' };
    if (version.length > MAX_VERSION_LENGTH) {
      return { error: `version must be at most ${MAX_VERSION_LENGTH} characters` };
    }
    values.version = version;
  }
  if (body?.installed_on !== undefined && body?.installed_on !== null && body?.installed_on !== '') {
    const { date, error } = parseInstallDate(body.installed_on, now);
    if (error) return { error };
    values.installed_at = date;
  } else if (!partial) {
    values.installed_at = parseInstallDate(now.toISOString(), now).date;
  }
  if (body?.notes !== undefined) {
    const notes = String(body.notes ?? '').trim();
    if (notes.length > MAX_NOTES_LENGTH) {
      return { error: `notes must be at most ${MAX_NOTES_LENGTH} characters` };
    }
    values.notes = notes || null;
  }
  return { values };
}

// One user's firmware history on each of `moduleIds`, newest first:
// Map<module id, firmwareJson[]>. A module with none is absent.
export async function firmwareByModule(db, userId, moduleIds) {
  const ids = [...new Set(moduleIds.map(Number))].filter(Boolean);
  const byModule = new Map();
  if (ids.length === 0 || !userId) return byModule;
  const rows = await db.models.ModuleFirmware.findAll({
    where: { user_id: userId, module_id: ids },
    order: FIRMWARE_ORDER,
  });
  for (const row of rows) {
    if (!byModule.has(row.module_id)) byModule.set(row.module_id, []);
    byModule.get(row.module_id).push(firmwareJson(row));
  }
  return byModule;
}

// What the model is told about the firmware of the modules a question is
// about: one line per module with a version recorded, its current one first.
export function firmwareSummary(modules, byModule) {
  const lines = [];
  for (const module of modules) {
    const history = byModule.get(module.id);
    if (!history?.length) continue;
    const [current, ...earlier] = history;
    let line = `- ${module.manufacturer} ${module.name}: firmware ${current.version}`;
    if (current.installed_on) line += ` (installed ${current.installed_on})`;
    if (earlier.length) {
      line += `; previously ${earlier
        .map((f) => (f.installed_on ? `${f.version} (${f.installed_on})` : f.version))
        .join(', ')}`;
    }
    lines.push(line);
  }
  return lines;
}
