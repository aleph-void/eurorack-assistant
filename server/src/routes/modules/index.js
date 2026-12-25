import { Router } from 'express';
import { requireAuth } from '../../auth.js';
import { moduleCoreRoutes } from './core.js';
import { moduleDetailRoutes } from './detail.js';
import { moduleSignalRoutes } from './signals.js';
import { moduleExpanderRoutes } from './expanders.js';
import { moduleBridgeRoutes } from './bridges.js';
import { moduleComponentRoutes } from './components.js';
import { moduleParameterRoutes } from './parameters.js';
import { modulePanelRoutes } from './panel.js';
import { moduleManualRoutes } from './manuals.js';
import { moduleVideoRoutes } from './videos.js';
import { moduleFirmwareRoutes } from './firmware.js';
import { modulePresetRoutes } from './presets.js';

// /api/modules, one router per sub-resource. A request falls through the
// sub-routers in order until one matches; every route sits behind the same
// auth gate here.
export function moduleRoutes(
  db,
  {
    manualsDir = process.env.MANUALS_DIR || '/data/manuals',
    panelsDir = process.env.PANELS_DIR || '/data/panels',
    videosDir = process.env.VIDEOS_DIR || '/data/videos',
    fetchImpl = fetch,
    runImpl,
  } = {}
) {
  const router = Router();
  router.use(requireAuth(db));
  router.use(moduleCoreRoutes(db, { manualsDir }));
  router.use(moduleDetailRoutes(db));
  router.use(moduleSignalRoutes(db));
  router.use(moduleExpanderRoutes(db));
  router.use(moduleBridgeRoutes(db));
  router.use(moduleComponentRoutes(db));
  router.use(moduleParameterRoutes(db));
  router.use(moduleFirmwareRoutes(db));
  router.use(modulePresetRoutes(db, { manualsDir }));
  router.use(modulePanelRoutes(db, { panelsDir, fetchImpl }));
  router.use(moduleManualRoutes(db, { manualsDir }));
  router.use(moduleVideoRoutes(db, { videosDir, fetchImpl, runImpl }));
  return router;
}
