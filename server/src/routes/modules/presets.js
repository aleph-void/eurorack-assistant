import { Router } from 'express';
import {
  buildErrors,
  buildManifest,
  buildOptions,
  confirmBatch,
  destinationJson,
  destinations,
  loadBatchJson,
  moduleBuilds,
} from '../../services/robotoBuilds.js';
import {
  PRESET_ATTRIBUTES,
  expirePresetRequests,
  presetFileName,
  presetJson,
  presetRequestJson,
  requestPresets,
} from '../../services/modulePresets.js';
import { requireOwnedModule } from './helpers.js';
import { asyncHandler } from '../asyncHandler.js';

const REQUESTS_SHOWN = 5;
const SUBMISSION_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;

// /:id/presets — the presets a linked RobotoService built for this module,
// kept here: having that computer build one, asking it for what it built,
// and listing, downloading and deleting what arrived. Every row is the requesting user's own: the module record is shared,
// what their computer made of it is not. The program's half is
// routes/robotoDevice.js.
export function modulePresetRoutes(db, { manualsDir = process.env.MANUALS_DIR || '/data/manuals' } = {}) {
  const { ModulePreset, RobotoPresetRequest, DeviceToken } = db.models;
  const router = Router();

  const mine = (req) => ({ module_id: req.module.id, user_id: req.user.id });

  const requestJson = async (request) =>
    presetRequestJson(request, await DeviceToken.findOne({ where: { id: request.device_token_id } }));

  // Everything the page shows: the presets kept (never their files), the
  // last few requests, and the linked computers one can be asked of.
  router.get('/:id/presets', requireOwnedModule(db), asyncHandler(async (req, res) => {
    await expirePresetRequests(db, req.user.id);
    const [presets, requests, devices, options, builds] = await Promise.all([
      ModulePreset.findAll({
        where: mine(req),
        attributes: PRESET_ATTRIBUTES,
        order: [['name', 'ASC'], ['id', 'ASC']],
      }),
      RobotoPresetRequest.findAll({ where: mine(req), order: [['id', 'DESC']], limit: REQUESTS_SHOWN }),
      destinations(db, req.user.id),
      buildOptions(db, req.user.id, req.module.racks[0]),
      moduleBuilds(db, req.user.id, req.module.id),
    ]);
    const option = options.find((m) => m.module_id === req.module.id);
    res.json({
      presets: presets.map(presetJson),
      requests: await Promise.all(requests.map(requestJson)),
      devices: devices.map(destinationJson),
      // What a preset can be built from: the manuals that may be sent (the
      // shared ones and the user's own uploads, an own upload never chosen for
      // them), and the racks of theirs the module stands in.
      build: {
        racks: req.module.racks,
        manuals: option?.manuals ?? [],
        default_manual_id: option?.default_manual_id ?? null,
      },
      builds,
    });
  }));

  // Body: { device_id, submission_id, manual_id?, prompt?, rack_id? } — have
  // that linked computer build a preset for this module, from the manual
  // chosen (sent to it when it fetches the batch) and the instructions typed.
  // It is an ordinary batch of one module, made from a rack of the user's the
  // module stands in — the first unless one is named — so everything a rack's
  // batch does holds: followed, cancelled and retried under /api/roboto, and
  // withdrawn when that rack leaves the user.
  router.post('/:id/presets/builds', requireOwnedModule(db), asyncHandler(async (req, res) => {
    const submissionId = String(req.body?.submission_id ?? '');
    if (!SUBMISSION_ID_RE.test(submissionId)) {
      return res.status(400).json({ error: 'submission_id is required' });
    }
    const rack =
      req.body?.rack_id === undefined || req.body.rack_id === null
        ? req.module.racks[0]
        : req.module.racks.find((r) => r.id === Number(req.body.rack_id));
    if (!rack) return res.status(400).json({ error: 'This module is not in that rack' });
    const device = (await destinations(db, req.user.id)).find((d) => d.id === Number(req.body?.device_id));
    if (!device) return res.status(400).json({ error: 'Choose a linked computer' });
    const item = { module_id: req.module.id, prompt: req.body?.prompt };
    // undefined is "the default manual"; null is "none, on purpose".
    if (req.body?.manual_id !== undefined) item.manual_id = req.body.manual_id;
    const { manifest, preview } = await buildManifest(
      db,
      req.user.id,
      rack,
      { items: [item], max_requests: req.body?.max_requests },
      { submissionId, manualsDir, onlyModuleIds: [req.module.id] }
    );
    if (!preview.can_submit) {
      return res.status(409).json({ error: 'Choose a manual or type instructions to build from.' });
    }
    const { batch, created } = await confirmBatch(db, {
      userId: req.user.id,
      rack,
      device,
      submissionId,
      manifest,
    });
    res.status(created ? 201 : 200).json(await loadBatchJson(db, batch));
  }));

  // Body: { device_id } — ask that linked computer for what it built for
  // this module. Asking again while it has not answered is the same request.
  router.post('/:id/presets/requests', requireOwnedModule(db), asyncHandler(async (req, res) => {
    const device = (await destinations(db, req.user.id)).find((d) => d.id === Number(req.body?.device_id));
    if (!device) return res.status(400).json({ error: 'Choose a linked computer' });
    const { request, created } = await requestPresets(db, req.user.id, req.module, device);
    res.status(created ? 201 : 200).json(presetRequestJson(request, device));
  }));

  // Withdraws a request nobody answered yet. What already arrived is kept.
  router.post('/:id/presets/requests/:requestId/cancel', requireOwnedModule(db), asyncHandler(async (req, res) => {
    const where = { ...mine(req), id: Number(req.params.requestId) || 0 };
    const request = await RobotoPresetRequest.findOne({ where });
    if (!request) return res.status(404).json({ error: 'Request not found' });
    await RobotoPresetRequest.update({ status: 'cancelled' }, { where: { ...where, status: 'waiting' } });
    res.json(await requestJson(await request.reload()));
  }));

  const ownPreset = (req, attributes) =>
    ModulePreset.findOne({
      where: { ...mine(req), id: Number(req.params.presetId) || 0 },
      attributes,
    });

  // The file, as Rack's "Import preset" reads it. It came from another
  // computer, so it is only ever a download.
  router.get('/:id/presets/:presetId/file', requireOwnedModule(db), asyncHandler(async (req, res) => {
    const preset = await ownPreset(req);
    if (!preset) return res.status(404).json({ error: 'Preset not found' });
    res.set('Content-Type', 'application/json; charset=utf-8');
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Disposition', `attachment; filename="${presetFileName(preset)}"`);
    res.send(preset.content);
  }));

  // Only the copy kept here: the preset in the library of the computer that
  // built it is untouched, and asking for the module's presets again brings
  // it back.
  router.delete('/:id/presets/:presetId', requireOwnedModule(db), asyncHandler(async (req, res) => {
    const preset = await ownPreset(req, ['id']);
    if (!preset) return res.status(404).json({ error: 'Preset not found' });
    // A delivery of it still waiting goes too (by hand as well as by the
    // foreign key: pg-mem's cascades are not something to lean on).
    await db.models.RobotoPresetDelivery.destroy({ where: { preset_id: preset.id } });
    await preset.destroy();
    res.json({ ok: true });
  }));

  router.use(buildErrors);
  return router;
}
