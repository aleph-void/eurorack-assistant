import { Router } from 'express';
import {
  FIRMWARE_ORDER,
  firmwareJson,
  readFirmware,
} from '../../services/moduleFirmware.js';
import { requireOwnedModule } from './helpers.js';
import { asyncHandler } from '../asyncHandler.js';

// /:id/firmware — the firmware versions the user has had on this module,
// newest (the one it runs now) first. Every row is the requesting user's
// own: the module record is shared, its firmware history is not.
export function moduleFirmwareRoutes(db) {
  const { ModuleFirmware } = db.models;
  const router = Router();

  const ownRow = (req) =>
    ModuleFirmware.findOne({
      where: {
        id: Number(req.params.firmwareId) || 0,
        module_id: req.module.id,
        user_id: req.user.id,
      },
    });

  router.get('/:id/firmware', requireOwnedModule(db), asyncHandler(async (req, res) => {
    const rows = await ModuleFirmware.findAll({
      where: { module_id: req.module.id, user_id: req.user.id },
      order: FIRMWARE_ORDER,
    });
    res.json(rows.map(firmwareJson));
  }));

  // Body: { version, installed_on?, notes? } — installed_on is a day
  // (YYYY-MM-DD), today when omitted. Recording a version never rewrites the
  // ones before it: the history is the point.
  router.post('/:id/firmware', requireOwnedModule(db), asyncHandler(async (req, res) => {
    const { values, error } = readFirmware(req.body || {});
    if (error) return res.status(400).json({ error });
    const row = await ModuleFirmware.create({
      ...values,
      user_id: req.user.id,
      module_id: req.module.id,
    });
    res.status(201).json(firmwareJson(row));
  }));

  // Body: { version?, installed_on?, notes? } — a correction to one entry
  // (a typo in the version, the wrong day); omitted fields are left alone.
  router.put('/:id/firmware/:firmwareId', requireOwnedModule(db), asyncHandler(async (req, res) => {
    const row = await ownRow(req);
    if (!row) return res.status(404).json({ error: 'Firmware entry not found' });
    const { values, error } = readFirmware(req.body || {}, { partial: true });
    if (error) return res.status(400).json({ error });
    await row.update(values);
    res.json(firmwareJson(row));
  }));

  router.delete('/:id/firmware/:firmwareId', requireOwnedModule(db), asyncHandler(async (req, res) => {
    const row = await ownRow(req);
    if (!row) return res.status(404).json({ error: 'Firmware entry not found' });
    await row.destroy();
    res.json({ ok: true });
  }));

  return router;
}
