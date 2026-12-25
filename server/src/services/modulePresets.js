// The presets a linked RobotoService built for a module: asking for them,
// taking them in and keeping them (migration 059, docs/roboto-builds.md).
//
// A request waits here until the program fetches it with its other work.
// What comes back is from another computer and is kept as a file the user
// downloads again, so it is held to a size, has to be the JSON object a preset
// is, and is named by its own digest: the same file sent twice is one row.

import crypto from 'node:crypto';
import { Op } from 'sequelize';
import { BuildError, destinationJson } from './robotoBuilds.js';
import { safeSegment } from './rackExport.js';

// RobotoService gives out a preset of up to 12 MB (its MAX_EXPORT_BYTES and
// half again); nothing larger is a preset it exported.
export const MAX_PRESET_BYTES = 12 * 1024 * 1024;
export const MAX_PRESETS_PER_MODULE = 200;
export const MAX_SKIPPED = 100;

// The program asks every few seconds while it runs. A request nobody fetched
// in a day was asked of a computer that is off, or of a version that cannot
// answer it.
export const REQUEST_TTL_MS = 24 * 60 * 60 * 1000;

export const MODULE_GONE = 'This module is no longer in one of your racks.';

const cut = (value, length) =>
  String(value ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .trim()
    .slice(0, length);

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

// Requests and deliveries alike: what nobody fetched in time is dropped.
export async function expirePresetRequests(db, userId, { now = Date.now() } = {}) {
  const overdue = { user_id: userId, status: 'waiting', expires_at: { [Op.lt]: new Date(now) } };
  await db.models.RobotoPresetRequest.update({ status: 'expired' }, { where: overdue });
  await db.models.RobotoPresetDelivery.update({ status: 'expired' }, { where: overdue });
}

// Whether the user still has the module racked: presets are kept for a
// module of theirs, and the program is only asked about one.
export async function hasModule(db, userId, moduleId) {
  const { Rack, RackModule } = db.models;
  const racks = await Rack.findAll({ where: { user_id: userId }, attributes: ['id'] });
  if (racks.length === 0) return false;
  return !!(await RackModule.findOne({
    where: { module_id: moduleId, rack_id: racks.map((r) => r.id) },
  }));
}

// Asked once however often it is pressed: a request still waiting for that
// computer is the same request.
export async function requestPresets(db, userId, module, device) {
  const { RobotoPresetRequest } = db.models;
  const waiting = await RobotoPresetRequest.findOne({
    where: { user_id: userId, module_id: module.id, device_token_id: device.id, status: 'waiting' },
  });
  if (waiting) return { request: waiting, created: false };
  const request = await RobotoPresetRequest.create({
    user_id: userId,
    device_token_id: device.id,
    module_id: module.id,
    module_manufacturer: module.manufacturer,
    module_name: module.name,
    request_id: crypto.randomUUID(),
    expires_at: new Date(Date.now() + REQUEST_TTL_MS),
  });
  return { request, created: true };
}

// What the program is handed. The module goes by the id the build manifest
// named it with, which is how the program knows what it built for it.
export const workRequestJson = (request) => ({
  requestId: request.request_id,
  module: {
    moduleId: String(request.module_id),
    manufacturer: cut(request.module_manufacturer, 60),
    model: cut(request.module_name, 60),
  },
});

export function presetRequestJson(request, device = null) {
  return {
    id: request.id,
    module_id: request.module_id,
    device: device ? { ...destinationJson(device), revoked: !!device.revoked_at } : null,
    status: request.status,
    error: request.error,
    received: request.received,
    skipped: parse(request.skipped) ?? [],
    // Nothing more is heard from a computer that is no longer linked.
    finished: request.status !== 'waiting' || !device || !!device.revoked_at,
    created_at: request.created_at,
    answered_at: request.answered_at,
  };
}

export const PRESET_ATTRIBUTES = [
  'id',
  'module_id',
  'name',
  'sha256',
  'bytes',
  'device_name',
  'request_id',
  'created_at',
  'updated_at',
];

// Never the file itself: that is asked for on its own.
export const presetJson = (preset) => ({
  id: preset.id,
  module_id: preset.module_id,
  name: preset.name,
  file_name: presetFileName(preset),
  sha256: preset.sha256,
  bytes: preset.bytes,
  device_name: preset.device_name ?? null,
  created_at: preset.created_at,
  updated_at: preset.updated_at,
});

// The same, with the module it is kept for: what the page of all presets
// lists. `racked` says whether the user still has that module in a rack — a
// preset outlives that, but there is no module page to go to.
export const presetWithModuleJson = (preset, module, racked) => ({
  ...presetJson(preset),
  module: {
    id: preset.module_id,
    manufacturer: module?.manufacturer ?? '',
    name: module?.name ?? 'a module',
    racked,
  },
});

export const presetFileName = (preset) => `${safeSegment(preset.name).slice(0, 100)}.json`;

// One preset out of the program's request body: { name, content, sha256? }.
export function readPreset(body) {
  const content = body?.content;
  if (typeof content !== 'string' || !content) throw new BuildError(400, 'content is required');
  const bytes = Buffer.byteLength(content);
  if (bytes > MAX_PRESET_BYTES) throw new BuildError(413, 'A preset can be at most 12 MB.');
  const preset = parse(content);
  if (!preset || typeof preset !== 'object' || Array.isArray(preset)) {
    throw new BuildError(400, 'content is not a preset file');
  }
  const sha256 = crypto.createHash('sha256').update(content).digest('hex');
  if (body.sha256 !== undefined && String(body.sha256).toLowerCase() !== sha256) {
    throw new BuildError(400, 'The preset arrived damaged.');
  }
  return { name: cut(body.name, 200) || 'Preset', content, sha256, bytes };
}

// Keeps one preset for the request's user and module. The same file again —
// a repeat of this request, or a later one — is the row already there.
export async function storePreset(db, request, device, values) {
  const { ModulePreset } = db.models;
  const mine = { user_id: request.user_id, module_id: request.module_id };
  const from = { device_name: device?.name ?? null, request_id: request.id };
  const kept = () => ModulePreset.findOne({ where: { ...mine, sha256: values.sha256 }, attributes: PRESET_ATTRIBUTES });
  let preset = await kept();
  if (preset) {
    await preset.update(from);
    return { preset, created: false };
  }
  if ((await ModulePreset.count({ where: mine })) >= MAX_PRESETS_PER_MODULE) {
    throw new BuildError(
      409,
      `There are already ${MAX_PRESETS_PER_MODULE} presets kept for this module. Delete some first.`
    );
  }
  try {
    preset = await ModulePreset.create({ ...mine, ...values, ...from });
  } catch (e) {
    // Two of the same at once: the unique index let one of them through.
    if (e?.name !== 'SequelizeUniqueConstraintError') throw e;
    preset = await kept();
    if (!preset) throw e;
    return { preset, created: false };
  }
  return { preset, created: true };
}

// The program is through with a request. Body: { error?, skipped? }.
export async function finishPresetRequest(db, request, body) {
  const { RobotoPresetRequest, ModulePreset } = db.models;
  const error = body?.error ? cut(body.error?.message ?? body.error, 500) : null;
  const skipped = (Array.isArray(body?.skipped) ? body.skipped.slice(0, MAX_SKIPPED) : [])
    .map((entry) => ({ name: cut(entry?.name, 200), message: cut(entry?.message, 500) }))
    .filter((entry) => entry.name || entry.message);
  const received = await ModulePreset.count({
    where: { user_id: request.user_id, module_id: request.module_id, request_id: request.id },
  });
  // The condition is part of the update: a request cancelled in the browser
  // meanwhile stays cancelled.
  await RobotoPresetRequest.update(
    {
      status: error ? 'failed' : 'done',
      error,
      received,
      skipped: skipped.length ? JSON.stringify(skipped) : null,
      answered_at: new Date(),
    },
    { where: { id: request.id, status: 'waiting' } }
  );
}

// ---- sending a kept preset to a linked computer (migration 060) ----

export const MAX_SENT_AT_ONCE = 100;
export const PRESET_GONE = 'This preset is no longer yours.';

// One delivery per preset and computer while it waits: pressing Send again
// is the same delivery.
export async function sendPresets(db, userId, presets, device) {
  const { RobotoPresetDelivery } = db.models;
  const waiting = await RobotoPresetDelivery.findAll({
    where: { user_id: userId, device_token_id: device.id, status: 'waiting' },
  });
  const byPreset = new Map(waiting.map((d) => [d.preset_id, d]));
  const deliveries = [];
  for (const preset of presets) {
    deliveries.push(
      byPreset.get(preset.id) ??
        (await RobotoPresetDelivery.create({
          user_id: userId,
          device_token_id: device.id,
          preset_id: preset.id,
          delivery_id: crypto.randomUUID(),
          expires_at: new Date(Date.now() + REQUEST_TTL_MS),
        }))
    );
  }
  return deliveries;
}

export function deliveryJson(delivery, preset = null, device = null) {
  return {
    id: delivery.id,
    preset_id: delivery.preset_id,
    preset_name: preset?.name ?? null,
    device: device ? { ...destinationJson(device), revoked: !!device.revoked_at } : null,
    status: delivery.status,
    error: delivery.error,
    // The name it got in the library over there.
    result_name: delivery.result_name ?? null,
    finished: delivery.status !== 'waiting' || !device || !!device.revoked_at,
    created_at: delivery.created_at,
    delivered_at: delivery.delivered_at,
  };
}

// What the program is handed: enough to fetch the file and check it, and the
// module it is a preset of. The file itself is a request of its own.
export const workDeliveryJson = (delivery, preset, module) => ({
  deliveryId: delivery.delivery_id,
  name: preset.name,
  sha256: preset.sha256,
  bytes: preset.bytes,
  module: {
    moduleId: String(preset.module_id),
    manufacturer: cut(module?.manufacturer, 60),
    model: cut(module?.name, 60),
  },
});

// The preset behind a delivery, as long as it is still the user's: one that
// went to somebody else with a transferred system is not handed to the old
// owner's computer.
export const deliveryPreset = (db, delivery, attributes = PRESET_ATTRIBUTES) =>
  db.models.ModulePreset.findOne({
    where: { id: delivery.preset_id, user_id: delivery.user_id },
    attributes,
  });

// What became of a delivery. The condition is part of the update: one
// withdrawn in the browser meanwhile stays withdrawn.
export async function closeDelivery(db, delivery, values) {
  await db.models.RobotoPresetDelivery.update(values, { where: { id: delivery.id, status: 'waiting' } });
}

export const deliveredValues = (body) => ({
  status: 'delivered',
  result_name: cut(body?.name, 200) || null,
  delivered_at: new Date(),
});

export const failedValues = (message) => ({
  status: 'failed',
  error: cut(message, 500) || 'RobotoService refused the preset.',
});

// ---- notes on a kept preset (migration 061) ----

export const MAX_NOTE_LENGTH = 5000;

export const presetNoteJson = (note) => ({
  id: note.id,
  preset_id: note.preset_id,
  body: note.body,
  created_at: note.created_at,
  updated_at: note.updated_at,
});

// The text of a note out of a request body, or why it cannot be one.
export function readNote(body) {
  const text = typeof body?.body === 'string' ? body.body.trim() : '';
  if (!text) return { error: 'A note needs some text' };
  if (text.length > MAX_NOTE_LENGTH) {
    return { error: `A note can be at most ${MAX_NOTE_LENGTH} characters` };
  }
  return { text };
}

// How many notes each of these presets has: Map<preset id, count>.
export async function noteCounts(db, presetIds) {
  const counts = new Map();
  if (presetIds.length === 0) return counts;
  const notes = await db.models.PresetNote.findAll({
    where: { preset_id: presetIds },
    attributes: ['preset_id'],
  });
  for (const note of notes) counts.set(note.preset_id, (counts.get(note.preset_id) ?? 0) + 1);
  return counts;
}

// Deletes the copy kept here with what hangs off it: its notes, and any
// delivery of it still on its way. By hand as well as by the foreign keys:
// pg-mem's cascades are not something to lean on.
export async function destroyPreset(db, preset) {
  await db.models.PresetNote.destroy({ where: { preset_id: preset.id } });
  await db.models.RobotoPresetDelivery.destroy({ where: { preset_id: preset.id } });
  await preset.destroy();
}
