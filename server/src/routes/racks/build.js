// Building a rack's modules with RobotoService: what there is to choose from,
// what the choices come to, and confirming them. The owner's alone — a rack
// shared with somebody is there to be read. Following a batch afterwards is
// routes/roboto.js; the program that fetches it is routes/robotoDevice.js.

import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Router } from 'express';
import {
  BuildError,
  MAX_DOWNLOAD_BYTES,
  WAITING_TTL_MS,
  buildErrors,
  buildManifest,
  buildOptions,
  destinationJson,
  destinations,
  loadBatchJson,
  manifestZip,
} from '../../services/robotoBuilds.js';
import { safeSegment } from '../../services/rackExport.js';
import { asyncHandler } from '../asyncHandler.js';

import { ownRack } from './helpers.js';

const SUBMISSION_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;

const NOT_READY = (preview) =>
  preview.counts.missing
    ? 'Some modules have neither a manual nor instructions. Give them one, or exclude them.'
    : 'There is nothing to build.';

export function rackBuildRoutes(db, { manualsDir = process.env.MANUALS_DIR || '/data/manuals' } = {}) {
  const { RobotoBatch } = db.models;
  const router = Router();

  router.use('/:id/build', asyncHandler(async (req, res, next) => {
    req.rack = await ownRack(db, req.user.id, req.params.id);
    if (!req.rack) return res.status(404).json({ error: 'Rack not found' });
    next();
  }));

  router.get('/:id/build', asyncHandler(async (req, res) => {
    const modules = await buildOptions(db, req.user.id, req.rack);
    const devices = await destinations(db, req.user.id);
    res.json({
      rack: { id: req.rack.id, name: req.rack.name },
      modules,
      devices: devices.map(destinationJson),
    });
  }));

  // Body: the choices (see buildManifest). Stores nothing.
  router.post('/:id/build/preview', asyncHandler(async (req, res) => {
    const { preview } = await buildManifest(db, req.user.id, req.rack, req.body, {
      submissionId: 'preview',
      manualsDir,
    });
    res.json(preview);
  }));

  // Confirm. Body: the choices plus { device_id, submission_id, digest? }. The
  // same submission_id again returns the batch it already made. With the
  // digest of a preview, only what that preview showed is accepted.
  router.post('/:id/build', asyncHandler(async (req, res) => {
    const submissionId = String(req.body?.submission_id ?? '');
    if (!SUBMISSION_ID_RE.test(submissionId)) {
      return res.status(400).json({ error: 'submission_id is required' });
    }
    // The batch this submission already made, if there is one: true when
    // that settled the request.
    const answered = async () => {
      const existing = await RobotoBatch.findOne({ where: { submission_id: submissionId } });
      if (!existing) return false;
      if (existing.user_id !== req.user.id || existing.rack_id !== req.rack.id) {
        res.status(409).json({ error: 'submission_id is already in use' });
      } else {
        res.json(await loadBatchJson(db, existing));
      }
      return true;
    };
    if (await answered()) return;

    const devices = await destinations(db, req.user.id);
    const device = devices.find((d) => d.id === Number(req.body?.device_id));
    if (!device) return res.status(400).json({ error: 'Choose a linked computer' });
    const { manifest, preview } = await buildManifest(db, req.user.id, req.rack, req.body, {
      submissionId,
      manualsDir,
    });
    if (!preview.can_submit) return res.status(409).json({ error: NOT_READY(preview) });
    if (req.body.digest !== undefined && req.body.digest !== preview.digest) {
      return res
        .status(409)
        .json({ error: 'The rack or its manuals have changed since the preview. Preview it again.' });
    }
    let batch;
    try {
      batch = await RobotoBatch.create({
        user_id: req.user.id,
        device_token_id: device.id,
        rack_id: req.rack.id,
        rack_name: req.rack.name,
        submission_id: submissionId,
        manifest: JSON.stringify(manifest),
        expires_at: new Date(Date.now() + WAITING_TTL_MS),
      });
    } catch (e) {
      // Two of the same at once: the unique index let one of them through.
      if (e?.name === 'SequelizeUniqueConstraintError' && (await answered())) return;
      throw e;
    }
    res.status(201).json(await loadBatchJson(db, batch));
  }));

  // The same manifest as a zip with the chosen manuals, for a computer that
  // is not linked. Body: the choices.
  router.post('/:id/build/manifest', asyncHandler(async (req, res) => {
    const { manifest, attachments, preview } = await buildManifest(db, req.user.id, req.rack, req.body, {
      submissionId: crypto.randomUUID(),
      manualsDir,
    });
    if (!preview.can_submit) return res.status(409).json({ error: NOT_READY(preview) });
    if (attachments.reduce((sum, a) => sum + a.bytes, 0) > MAX_DOWNLOAD_BYTES) {
      throw new BuildError(409, 'the manuals are larger than 1 GB together; exclude some modules');
    }
    res.set('Content-Type', 'application/zip');
    res.set('Cache-Control', 'no-store');
    res.set('Content-Disposition', `attachment; filename="${safeSegment(req.rack.name)}_build.zip"`);
    try {
      await pipeline(Readable.from(manifestZip(manifest, attachments)), res);
    } catch (e) {
      // The answer is under way and has been cut short, which is all that can
      // be said to the browser now. One that went away is not news.
      if (e?.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error('build download failed:', e.message);
    }
  }));

  router.use(buildErrors);
  return router;
}
