// The linked RobotoService's half: it fetches what was confirmed for it, says
// that it has it, reports how it is going, and hands over the presets it was
// asked for (docs/roboto-builds.md).
//
// Authenticated by its device token, never by a session, and limited to the
// batches of that user for that very device. Every request it makes can be
// repeated safely, because answers get lost — which is why a manual is served
// here, under the token, and not through a one-time document link: that one is
// spent by the first request and opens for whoever holds the address.

import { Router } from 'express';
import { STORED_FILE_POLICY } from '../csp.js';
import { requireDeviceAuth } from '../services/deviceAuth.js';
import {
  BuildError,
  RACK_GONE,
  ROBOTO_SCOPE,
  attachmentJson,
  buildErrors,
  cleanProgress,
  commandJson,
  expireWaiting,
  manifestManualIds,
  openAttachment,
  openCommands,
  ownsBatchRack,
  requestCommand,
} from '../services/robotoBuilds.js';
import {
  MODULE_GONE,
  PRESET_GONE,
  closeDelivery,
  deliveredValues,
  deliveryPreset,
  expirePresetRequests,
  failedValues,
  finishPresetRequest,
  hasModule,
  presetJson,
  readPreset,
  storePreset,
  workDeliveryJson,
  workRequestJson,
} from '../services/modulePresets.js';
import { asyncHandler } from './asyncHandler.js';

// Each can be large; the next ones come with the next request.
const WAITING_PER_REQUEST = 5;
const DELIVERED_LOOKED_AT = 50;
const PRESET_REQUESTS_PER_REQUEST = 20;
const PRESET_DELIVERIES_PER_REQUEST = 20;

export function robotoDeviceRoutes(db, { manualsDir = process.env.MANUALS_DIR || '/data/manuals' } = {}) {
  const { RobotoBatch, RobotoCommand, RobotoPresetRequest, RobotoPresetDelivery, Module } = db.models;
  const router = Router();
  router.use(requireDeviceAuth(db, { scope: ROBOTO_SCOPE }));

  const commandsOf = async (batch) => (await openCommands(db, batch.id)).map(commandJson);

  // Gives a waiting batch up, with a reason for the user to read.
  const reject = (batch, error) =>
    RobotoBatch.update(
      { status: 'rejected', error: String(error).slice(0, 500) },
      { where: { id: batch.id, status: 'waiting' } }
    );

  // One manual of a snapshot, as far as the user still owns what is in it.
  const attachment = (batch, manualId) =>
    openAttachment(db, batch.user_id, manualId.replace(/^manual-/, ''), { manualsDir });

  const requireRack = async (batch) => {
    if (!(await ownsBatchRack(db, batch))) throw new BuildError(409, RACK_GONE);
  };

  // Everything there is to do: batches to take on, and commands for those it
  // already has.
  router.get('/work', asyncHandler(async (req, res) => {
    await expireWaiting(db, req.user.id);
    const mine = { user_id: req.user.id, device_token_id: req.deviceToken.id };
    const waiting = [];
    for (const batch of await RobotoBatch.findAll({
      where: { ...mine, status: 'waiting' },
      order: [['id', 'ASC']],
      limit: WAITING_PER_REQUEST,
    })) {
      try {
        await requireRack(batch);
        const attachments = [];
        for (const id of manifestManualIds(batch)) {
          attachments.push(attachmentJson(await attachment(batch, id)));
        }
        waiting.push({
          submissionId: batch.submission_id,
          manifest: JSON.parse(batch.manifest),
          attachments,
        });
      } catch (e) {
        if (!(e instanceof BuildError)) throw e;
        await reject(batch, e.message);
      }
    }
    const commands = [];
    for (const batch of await RobotoBatch.findAll({
      where: { ...mine, status: 'delivered' },
      attributes: ['id', 'submission_id'],
      order: [['id', 'DESC']],
      limit: DELIVERED_LOOKED_AT,
    })) {
      const open = await commandsOf(batch);
      if (open.length) commands.push({ submissionId: batch.submission_id, commands: open });
    }
    // The modules whose presets the user asked this computer for. A program
    // from before these existed does not read the key, and the request
    // expires unanswered.
    await expirePresetRequests(db, req.user.id);
    const presetRequests = [];
    for (const request of await RobotoPresetRequest.findAll({
      where: { ...mine, status: 'waiting' },
      order: [['id', 'ASC']],
      limit: PRESET_REQUESTS_PER_REQUEST,
    })) {
      if (await hasModule(db, req.user.id, request.module_id)) {
        presetRequests.push(workRequestJson(request));
      } else {
        await RobotoPresetRequest.update(
          { status: 'failed', error: MODULE_GONE },
          { where: { id: request.id, status: 'waiting' } }
        );
      }
    }
    // Kept presets the user sent to this computer, to go into its library.
    const presetDeliveries = [];
    for (const delivery of await RobotoPresetDelivery.findAll({
      where: { ...mine, status: 'waiting' },
      order: [['id', 'ASC']],
      limit: PRESET_DELIVERIES_PER_REQUEST,
    })) {
      const preset = await deliveryPreset(db, delivery);
      if (!preset) {
        await closeDelivery(db, delivery, failedValues(PRESET_GONE));
        continue;
      }
      const module = await Module.findOne({
        where: { id: preset.module_id },
        attributes: ['id', 'manufacturer', 'name'],
      });
      presetDeliveries.push(workDeliveryJson(delivery, preset, module));
    }
    res.json({
      account: { id: req.user.id, username: req.user.username },
      deviceId: req.deviceToken.id,
      waiting,
      commands,
      presetRequests,
      presetDeliveries,
    });
  }));

  // ---- kept presets sent here (services/modulePresets.js) ----

  router.use('/preset-deliveries/:deliveryId', asyncHandler(async (req, res, next) => {
    req.delivery = await RobotoPresetDelivery.findOne({
      where: {
        delivery_id: String(req.params.deliveryId),
        user_id: req.user.id,
        device_token_id: req.deviceToken.id,
      },
    });
    if (!req.delivery) return res.status(404).json({ error: 'Delivery not found' });
    next();
  }));

  // The file, of the size and SHA-256 announced. Only until the receipt.
  router.get('/preset-deliveries/:deliveryId/content', asyncHandler(async (req, res) => {
    const { delivery } = req;
    if (delivery.status !== 'waiting') return res.status(404).json({ error: 'Delivery not found' });
    const preset = await deliveryPreset(db, delivery, ['id', 'content']);
    if (!preset) {
      await closeDelivery(db, delivery, failedValues(PRESET_GONE));
      return res.status(404).json({ error: 'Delivery not found' });
    }
    res.set('Content-Type', 'application/json; charset=utf-8');
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Disposition', 'attachment');
    res.send(preset.content);
  }));

  // It is in the library over there. Body: { name? } — what it is called
  // there, where a taken name gets a number.
  router.post('/preset-deliveries/:deliveryId/receipt', asyncHandler(async (req, res) => {
    await closeDelivery(db, req.delivery, deliveredValues(req.body));
    res.json({ ok: true });
  }));

  // It could not be imported there. Body: { message }
  router.post('/preset-deliveries/:deliveryId/reject', asyncHandler(async (req, res) => {
    await closeDelivery(db, req.delivery, failedValues(req.body?.message));
    res.json({ ok: true });
  }));

  // ---- presets asked for (services/modulePresets.js) ----

  router.use('/preset-requests/:requestId', asyncHandler(async (req, res, next) => {
    req.presetRequest = await RobotoPresetRequest.findOne({
      where: {
        request_id: String(req.params.requestId),
        user_id: req.user.id,
        device_token_id: req.deviceToken.id,
      },
    });
    if (!req.presetRequest) return res.status(404).json({ error: 'Request not found' });
    next();
  }));

  // One preset built for the module. Body: { name, content, sha256? } — the
  // text of the file "Export preset" writes. The same file again is kept once.
  router.post('/preset-requests/:requestId/presets', asyncHandler(async (req, res) => {
    const request = req.presetRequest;
    // Withdrawn, expired or answered already: nothing more is taken for it.
    if (request.status !== 'waiting') return res.status(409).json({ error: 'This request is closed' });
    if (!(await hasModule(db, req.user.id, request.module_id))) throw new BuildError(409, MODULE_GONE);
    const { preset, created } = await storePreset(db, request, req.deviceToken, readPreset(req.body));
    res.status(created ? 201 : 200).json({ ok: true, preset: presetJson(preset) });
  }));

  // Everything there was has been sent. Body: { skipped?: [{ name, message }],
  // error? } — presets that could not be handed over, or why none could.
  router.post('/preset-requests/:requestId/done', asyncHandler(async (req, res) => {
    await finishPresetRequest(db, req.presetRequest, req.body);
    res.json({ ok: true });
  }));

  router.use('/batches/:submissionId', asyncHandler(async (req, res, next) => {
    req.batch = await RobotoBatch.findOne({
      where: {
        submission_id: String(req.params.submissionId),
        user_id: req.user.id,
        device_token_id: req.deviceToken.id,
      },
    });
    if (!req.batch) return res.status(404).json({ error: 'Batch not found' });
    next();
  }));

  // Only what the batch names, and only until its receipt.
  router.get('/batches/:submissionId/attachments/:manualId', asyncHandler(async (req, res) => {
    const { batch } = req;
    if (batch.status !== 'waiting') return res.status(404).json({ error: 'Batch not found' });
    if (!manifestManualIds(batch).includes(req.params.manualId)) {
      return res.status(404).json({ error: 'Attachment not found' });
    }
    await requireRack(batch);
    const { file } = await attachment(batch, req.params.manualId);
    // A user-supplied file from the app's own origin: the same headers as the
    // manuals route, for a browser that is pointed here all the same.
    res.set('Content-Type', 'application/pdf');
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Security-Policy', STORED_FILE_POLICY);
    res.set('Content-Disposition', 'attachment');
    res.sendFile(file, { dotfiles: 'allow', cacheControl: false });
  }));

  // The batch is safely stored over there. If it was withdrawn in the
  // meantime, the answer carries the command to cancel it.
  router.post('/batches/:submissionId/receipt', asyncHandler(async (req, res) => {
    const { batch } = req;
    if (batch.status === 'waiting' && !(await ownsBatchRack(db, batch))) await reject(batch, RACK_GONE);
    const delivered = { status: 'delivered', delivered_at: new Date() };
    const [accepted] = await RobotoBatch.update(delivered, {
      where: { id: batch.id, status: 'waiting' },
    });
    if (!accepted) {
      const [late] = await RobotoBatch.update(delivered, {
        where: { id: batch.id, status: ['cancelled', 'expired', 'rejected'] },
      });
      if (late) await requestCommand(db, batch.id, 'cancelBatch');
    }
    res.json({ ok: true, commands: await commandsOf(batch) });
  }));

  // It cannot be built there. Body: { message }
  router.post('/batches/:submissionId/reject', asyncHandler(async (req, res) => {
    await reject(req.batch, req.body?.message || 'RobotoService refused the batch.');
    res.json({ ok: true });
  }));

  // Body: { epoch, revision, state, counts, requests, items,
  //         done: [{ requestId, error? }] }
  // A report older than the one stored is ignored: they can arrive in any
  // order after an outage.
  router.post('/batches/:submissionId/status', asyncHandler(async (req, res) => {
    const { batch } = req;
    const revision = Number(req.body?.revision);
    const epoch = String(req.body?.epoch ?? '').slice(0, 100);
    if (!Number.isSafeInteger(revision) || revision < 1 || !epoch) {
      return res.status(400).json({ error: 'epoch and revision are required' });
    }
    const stale = batch.progress_epoch === epoch && Number(batch.progress_revision) >= revision;
    if (!stale) {
      await batch.update({
        progress: JSON.stringify(cleanProgress(req.body)),
        progress_epoch: epoch,
        progress_revision: revision,
      });
    }
    for (const done of Array.isArray(req.body?.done) ? req.body.done.slice(0, 100) : []) {
      await RobotoCommand.update(
        { done_at: new Date(), error: done?.error ? String(done.error).slice(0, 500) : null },
        { where: { batch_id: batch.id, request_id: String(done?.requestId ?? ''), done_at: null } }
      );
    }
    res.json({ ok: true, stale, commands: await commandsOf(batch) });
  }));

  router.use(buildErrors);
  return router;
}
