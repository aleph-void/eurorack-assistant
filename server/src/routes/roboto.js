// Following the batches confirmed for a linked RobotoService: how they are
// going, cancelling what is left, building the failed ones again. Session
// authenticated, and the user's own only. Confirming one is routes/racks/build.js;
// the program's half is routes/robotoDevice.js.

import { Router } from 'express';
import { requireAuth } from '../auth.js';
import {
  RACK_GONE,
  RETRYABLE_STATES,
  batchJson,
  expireWaiting,
  loadBatchJson,
  ownsBatchRack,
  requestCommand,
} from '../services/robotoBuilds.js';
import { asyncHandler } from './asyncHandler.js';

const LIST_LIMIT = 20;

export function robotoRoutes(db) {
  const { RobotoBatch } = db.models;
  const router = Router();
  router.use(requireAuth(db));

  // Newest first; ?rack_id= narrows it to one rack.
  router.get('/batches', asyncHandler(async (req, res) => {
    await expireWaiting(db, req.user.id);
    const where = { user_id: req.user.id };
    if (req.query.rack_id !== undefined) where.rack_id = Number(req.query.rack_id) || 0;
    const batches = await RobotoBatch.findAll({ where, order: [['id', 'DESC']], limit: LIST_LIMIT });
    res.json(await Promise.all(batches.map((batch) => loadBatchJson(db, batch))));
  }));

  router.use('/batches/:id', asyncHandler(async (req, res, next) => {
    await expireWaiting(db, req.user.id);
    req.batch = await RobotoBatch.findOne({
      where: { id: Number(req.params.id) || 0, user_id: req.user.id },
    });
    if (!req.batch) return res.status(404).json({ error: 'Batch not found' });
    next();
  }));

  router.get('/batches/:id', asyncHandler(async (req, res) => {
    res.json(await loadBatchJson(db, req.batch));
  }));

  // Before delivery a batch is simply withdrawn. The condition is part of the
  // update, so it cannot be withdrawn and delivered at once; a program that
  // fetched it just before is told to cancel when it reports the receipt.
  router.post('/batches/:id/cancel', asyncHandler(async (req, res) => {
    const { batch } = req;
    const [withdrawn] = await RobotoBatch.update(
      { status: 'cancelled' },
      { where: { id: batch.id, status: 'waiting' } }
    );
    await batch.reload();
    if (!withdrawn && batch.status === 'delivered') await requestCommand(db, batch.id, 'cancelBatch');
    res.json(await loadBatchJson(db, batch));
  }));

  // Body: { item_ids } — the ones that did not succeed, to build again. What
  // succeeded is left alone.
  router.post('/batches/:id/retry', asyncHandler(async (req, res) => {
    const { batch } = req;
    if (batch.status !== 'delivered') return res.status(409).json({ error: 'This batch is not being built' });
    // Building is only ever done for whoever has the rack now.
    if (!(await ownsBatchRack(db, batch))) return res.status(409).json({ error: RACK_GONE });
    const ids = req.body?.item_ids;
    const states = new Map(batchJson(batch).items.map((item) => [item.item_id, item.state]));
    if (!Array.isArray(ids) || ids.length === 0 || !ids.every((id) => states.has(id))) {
      return res.status(400).json({ error: 'item_ids must name items of this batch' });
    }
    if (!ids.every((id) => RETRYABLE_STATES.includes(states.get(id)))) {
      return res.status(409).json({ error: 'Only builds that did not succeed can be retried' });
    }
    await requestCommand(db, batch.id, 'retryItems', ids);
    res.json(await loadBatchJson(db, batch));
  }));

  return router;
}
