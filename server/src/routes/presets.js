// Every preset the user keeps, whichever module it is a preset of: the list,
// moving one to another module, deleting, downloading, and sending some to a
// linked RobotoService so that they are in the RobotoRack library there.
// Session authenticated, and the user's own only. One module's presets, and
// getting them in the first place, is routes/modules/presets.js; the
// program's half is routes/robotoDevice.js.

import { Router } from 'express';
import { requireAuth } from '../auth.js';
import { destinationJson, destinations } from '../services/robotoBuilds.js';
import {
  MAX_SENT_AT_ONCE,
  PRESET_ATTRIBUTES,
  deliveryJson,
  destroyPreset,
  noteCounts,
  presetNoteJson,
  readNote,
  expirePresetRequests,
  hasModule,
  presetFileName,
  presetWithModuleJson,
  sendPresets,
} from '../services/modulePresets.js';
import { asyncHandler } from './asyncHandler.js';

const DELIVERIES_SHOWN = 20;

export function presetRoutes(db) {
  const { ModulePreset, Module, Rack, RackModule, RobotoPresetDelivery, DeviceToken, PresetNote } = db.models;
  const router = Router();
  router.use(requireAuth(db));

  // The modules the user has racked: where a preset can be moved to, and
  // which presets still have a module page.
  const rackedModules = async (userId) => {
    const mappings = await RackModule.findAll({
      include: [{ model: Rack, where: { user_id: userId }, attributes: ['id'] }, Module],
    });
    const byId = new Map();
    for (const m of mappings) if (m.Module) byId.set(m.Module.id, m.Module);
    return [...byId.values()].sort(
      (a, b) => a.manufacturer.localeCompare(b.manufacturer) || a.name.localeCompare(b.name)
    );
  };

  const one = async (preset, userId) =>
    presetWithModuleJson(
      preset,
      await Module.findOne({ where: { id: preset.module_id }, attributes: ['id', 'manufacturer', 'name'] }),
      await hasModule(db, userId, preset.module_id)
    );

  const deliveriesJson = async (deliveries) => {
    const ids = (key) => [...new Set(deliveries.map((d) => d[key]))];
    if (deliveries.length === 0) return [];
    const [presets, devices] = await Promise.all([
      ModulePreset.findAll({ where: { id: ids('preset_id') }, attributes: ['id', 'name'] }),
      DeviceToken.findAll({ where: { id: ids('device_token_id') } }),
    ]);
    const find = (rows, id) => rows.find((row) => row.id === id) ?? null;
    return deliveries.map((d) => deliveryJson(d, find(presets, d.preset_id), find(devices, d.device_token_id)));
  };

  router.get('/', asyncHandler(async (req, res) => {
    await expirePresetRequests(db, req.user.id);
    const [presets, racked, devices, deliveries] = await Promise.all([
      ModulePreset.findAll({ where: { user_id: req.user.id }, attributes: PRESET_ATTRIBUTES }),
      rackedModules(req.user.id),
      destinations(db, req.user.id),
      RobotoPresetDelivery.findAll({
        where: { user_id: req.user.id },
        order: [['id', 'DESC']],
        limit: DELIVERIES_SHOWN,
      }),
    ]);
    const rackedIds = new Set(racked.map((m) => m.id));
    const strays = [...new Set(presets.map((p) => p.module_id))].filter((id) => !rackedIds.has(id));
    const others = strays.length
      ? await Module.findAll({ where: { id: strays }, attributes: ['id', 'manufacturer', 'name'] })
      : [];
    const modules = new Map([...racked, ...others].map((m) => [m.id, m]));
    const notes = await noteCounts(db, presets.map((p) => p.id));
    const rows = presets.map((p) => ({
      ...presetWithModuleJson(p, modules.get(p.module_id), rackedIds.has(p.module_id)),
      notes: notes.get(p.id) ?? 0,
    }));
    rows.sort(
      (a, b) =>
        a.module.manufacturer.localeCompare(b.module.manufacturer) ||
        a.module.name.localeCompare(b.module.name) ||
        a.name.localeCompare(b.name) ||
        a.id - b.id
    );
    res.json({
      presets: rows,
      modules: racked.map((m) => ({ id: m.id, manufacturer: m.manufacturer, name: m.name })),
      devices: devices.map(destinationJson),
      deliveries: await deliveriesJson(deliveries),
    });
  }));

  // Body: { device_id, preset_ids } — put these presets into the RobotoRack
  // library of that linked computer. Sending one that is still on its way
  // there is the same delivery.
  router.post('/send', asyncHandler(async (req, res) => {
    const device = (await destinations(db, req.user.id)).find((d) => d.id === Number(req.body?.device_id));
    if (!device) return res.status(400).json({ error: 'Choose a linked computer' });
    const ids = req.body?.preset_ids;
    if (!Array.isArray(ids) || ids.length === 0 || !ids.every((id) => Number.isInteger(id))) {
      return res.status(400).json({ error: 'preset_ids must name presets of yours' });
    }
    if (ids.length > MAX_SENT_AT_ONCE) {
      return res.status(400).json({ error: `At most ${MAX_SENT_AT_ONCE} presets can be sent at once` });
    }
    const unique = [...new Set(ids)];
    const presets = await ModulePreset.findAll({
      where: { id: unique, user_id: req.user.id },
      attributes: ['id', 'name'],
      order: [['id', 'ASC']],
    });
    if (presets.length !== unique.length) {
      return res.status(400).json({ error: 'preset_ids must name presets of yours' });
    }
    const deliveries = await sendPresets(db, req.user.id, presets, device);
    res.status(201).json(deliveries.map((d) => deliveryJson(d, presets.find((p) => p.id === d.preset_id), device)));
  }));

  // Withdraws a delivery nobody fetched yet.
  router.post('/deliveries/:deliveryId/cancel', asyncHandler(async (req, res) => {
    const where = { id: Number(req.params.deliveryId) || 0, user_id: req.user.id };
    const delivery = await RobotoPresetDelivery.findOne({ where });
    if (!delivery) return res.status(404).json({ error: 'Delivery not found' });
    await RobotoPresetDelivery.update({ status: 'cancelled' }, { where: { ...where, status: 'waiting' } });
    res.json((await deliveriesJson([await delivery.reload()]))[0]);
  }));

  router.use('/:id', asyncHandler(async (req, res, next) => {
    req.preset = await ModulePreset.findOne({
      where: { id: Number(req.params.id) || 0, user_id: req.user.id },
      attributes: PRESET_ATTRIBUTES,
    });
    if (!req.preset) return res.status(404).json({ error: 'Preset not found' });
    next();
  }));

  // Body: { module_id } — the module this is a preset of. It has to be one
  // the user has racked, and a module keeps a file once.
  router.put('/:id', asyncHandler(async (req, res) => {
    const moduleId = Number(req.body?.module_id);
    if (!Number.isInteger(moduleId) || !(await hasModule(db, req.user.id, moduleId))) {
      return res.status(400).json({ error: 'Choose one of your modules' });
    }
    const { preset } = req;
    if (moduleId !== preset.module_id) {
      const there = await ModulePreset.findOne({
        where: { user_id: req.user.id, module_id: moduleId, sha256: preset.sha256 },
        attributes: ['id'],
      });
      if (there) return res.status(409).json({ error: 'That module already keeps this preset' });
      await preset.update({ module_id: moduleId });
    }
    res.json(await one(preset, req.user.id));
  }));

  // One preset with everything its page shows: the module it belongs to and
  // the ones it can be moved to, its notes (oldest first, as they were
  // written), where it was sent, and the computers it can be sent to.
  router.get('/:id', asyncHandler(async (req, res) => {
    await expirePresetRequests(db, req.user.id);
    const [preset, racked, notes, deliveries, devices] = await Promise.all([
      one(req.preset, req.user.id),
      rackedModules(req.user.id),
      PresetNote.findAll({ where: { preset_id: req.preset.id }, order: [['id', 'ASC']] }),
      RobotoPresetDelivery.findAll({
        where: { user_id: req.user.id, preset_id: req.preset.id },
        order: [['id', 'DESC']],
        limit: DELIVERIES_SHOWN,
      }),
      destinations(db, req.user.id),
    ]);
    res.json({
      ...preset,
      notes: notes.map(presetNoteJson),
      modules: racked.map((m) => ({ id: m.id, manufacturer: m.manufacturer, name: m.name })),
      devices: devices.map(destinationJson),
      deliveries: await deliveriesJson(deliveries),
    });
  }));

  // ---- notes: what this preset is, in the user's own words ----

  // Body: { body }
  router.post('/:id/notes', asyncHandler(async (req, res) => {
    const { text, error } = readNote(req.body);
    if (error) return res.status(400).json({ error });
    const note = await PresetNote.create({ preset_id: req.preset.id, body: text });
    res.status(201).json(presetNoteJson(note));
  }));

  const ownNote = (req) =>
    PresetNote.findOne({ where: { id: Number(req.params.noteId) || 0, preset_id: req.preset.id } });

  // Body: { body } — a correction to one note.
  router.put('/:id/notes/:noteId', asyncHandler(async (req, res) => {
    const note = await ownNote(req);
    if (!note) return res.status(404).json({ error: 'Note not found' });
    const { text, error } = readNote(req.body);
    if (error) return res.status(400).json({ error });
    await note.update({ body: text });
    res.json(presetNoteJson(note));
  }));

  router.delete('/:id/notes/:noteId', asyncHandler(async (req, res) => {
    const note = await ownNote(req);
    if (!note) return res.status(404).json({ error: 'Note not found' });
    await note.destroy();
    res.json({ ok: true });
  }));

  router.get('/:id/file', asyncHandler(async (req, res) => {
    const file = await ModulePreset.findOne({ where: { id: req.preset.id }, attributes: ['content'] });
    res.set('Content-Type', 'application/json; charset=utf-8');
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Disposition', `attachment; filename="${presetFileName(req.preset)}"`);
    res.send(file.content);
  }));

  // Only the copy kept here, with its notes and any delivery still waiting.
  router.delete('/:id', asyncHandler(async (req, res) => {
    await destroyPreset(db, req.preset);
    res.json({ ok: true });
  }));

  return router;
}
