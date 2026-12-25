// Turns a rack into a build manifest for RobotoService and keeps track of the
// batches confirmed for it (migration 058, docs/roboto-builds.md).
//
// This is deliberately not the rack export: a manifest carries each module's
// identity, the instructions typed for this build and the one manual the user
// picked. Notes, questions, recordings and every other private row are never
// read here.
//
// WHOSE MANUALS: the shared auto-found ones and the user's OWN uploads. A
// document somebody shared with them is readable, which is not the same as
// being theirs to hand to a program that passes it on to an AI provider, so it
// is neither offered nor accepted.

import crypto from 'node:crypto';
import fs from 'node:fs';
import { Op } from 'sequelize';
import { manualPath, safeManualName } from './pdf.js';
import { zipDirectory, zipEntry } from './zip.js';

export const ROBOTO_CLIENT_ID = 'robotoservice';
export const ROBOTO_SCOPE = 'roboto-builds';
export const MANIFEST_VERSION = 1;

// The program's own limits, checked here too so the user hears about them
// before confirming and not from the other computer.
export const MAX_ITEMS = 500;
export const MAX_QUANTITY = 1000;
export const MAX_PROMPT_BYTES = 256 * 1024;
export const MAX_MANUAL_BYTES = 64 * 1024 * 1024;
const MAX_REQUESTS = 100000;

// Each manual of a batch is a request of its own, fetched one after the other
// as fast as the line allows, and a refused one starts the batch over: more of
// them than the API's ceiling per minute (rateLimit.js, 300) would never
// arrive. Well under it, since everything behind one address shares the bucket.
export const MAX_MANUALS = 200;

// The zip for a computer that is not linked. Its format counts in 32 bits.
export const MAX_DOWNLOAD_BYTES = 1024 * 1024 * 1024;

// A batch nobody fetched in this time is not built any more: the user has
// long stopped expecting it to start spending money.
export const WAITING_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const RETRYABLE_STATES = ['failed', 'cancelled', 'attention'];
export const RACK_GONE = 'The rack this batch was made from is no longer yours.';

// An error to show the user, with the HTTP status to show it with.
export class BuildError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Express error middleware for the routers that throw one.
export const buildErrors = (err, req, res, next) =>
  err instanceof BuildError && !res.headersSent
    ? res.status(err.status).json({ error: err.message })
    : next(err);

const cut = (value, length) =>
  String(value ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .trim()
    .slice(0, length);

// Tested in JS rather than in the query, as everywhere an OR would meet an
// AND: pg-mem drops rows on it.
const mayBeSent = (manual, userId) => manual.user_id === null || manual.user_id === userId;

// What the build panel offers: every module of the rack with its manuals.
// `own` marks the user's uploads, which are never chosen for them.
export async function buildOptions(db, userId, rack) {
  const { RackModule, Module, Manual } = db.models;
  const mappings = (
    await RackModule.findAll({ where: { rack_id: rack.id }, include: Module })
  ).filter((m) => m.Module);
  mappings.sort(
    (a, b) =>
      a.Module.manufacturer.localeCompare(b.Module.manufacturer) ||
      a.Module.name.localeCompare(b.Module.name)
  );
  const manuals = mappings.length
    ? await Manual.findAll({
        where: { module_id: mappings.map((m) => m.module_id) },
        order: [['id', 'ASC']],
      })
    : [];
  return mappings.map((m) => {
    const choices = manuals
      .filter((manual) => manual.module_id === m.module_id && mayBeSent(manual, userId))
      .map((manual) => ({
        id: manual.id,
        name: manual.name,
        original_name: manual.original_name,
        own: manual.user_id !== null,
      }));
    return {
      module_id: m.module_id,
      manufacturer: m.Module.manufacturer,
      name: m.Module.name,
      quantity: m.quantity,
      manuals: choices,
      default_manual_id: choices.find((c) => !c.own)?.id ?? null,
    };
  });
}

function requestLimit(value) {
  if (value === undefined || value === null || value === '') return null;
  const max = Number(value);
  if (!Number.isInteger(max) || max < 1 || max > MAX_REQUESTS) {
    throw new BuildError(400, 'the limit of provider requests must be a whole number of at least 1');
  }
  return max;
}

// Builds the manifest for the choices made in the panel. `choices` is
//   { items: [{ module_id, exclude?, manual_id?, prompt?, prompt_only?, separate? }],
//     max_requests? }
// Modules that are not mentioned are built with the defaults, so a rack that
// changed while the panel was open cannot lose a module silently.
//
// Returns the manifest plus what the preview shows. Items missing both a
// manual and instructions stay in the manifest but block confirmation.
//
// `onlyModuleIds` narrows the batch to those modules of the rack: that is a
// preset built from a module's own page, where the rest of the rack was never
// on the table.
export async function buildManifest(db, userId, rack, choices, { submissionId, manualsDir, onlyModuleIds = null }) {
  const given = choices?.items ?? [];
  if (!Array.isArray(given)) throw new BuildError(400, 'items must be a list');
  const byModule = new Map();
  for (const choice of given) {
    const id = Number(choice?.module_id);
    if (!Number.isInteger(id)) throw new BuildError(400, 'every item needs a module_id');
    if (byModule.has(id)) throw new BuildError(400, 'a module is listed twice');
    byModule.set(id, choice);
  }
  const modules = (await buildOptions(db, userId, rack)).filter(
    (m) => !onlyModuleIds || onlyModuleIds.includes(m.module_id)
  );
  const inRack = new Set(modules.map((m) => m.module_id));
  for (const id of byModule.keys()) {
    if (!inRack.has(id)) {
      throw new BuildError(400, 'a module is no longer in this rack; reload the page');
    }
  }
  if (modules.length === 0) throw new BuildError(400, 'this rack has no modules');

  const manifest = {
    version: MANIFEST_VERSION,
    submissionId,
    rack: { id: String(rack.id), name: cut(rack.name, 60) },
    items: [],
  };
  const items = [];
  const manualIds = new Set();
  const counts = { physical_modules: 0, builds: 0, missing: 0, excluded: 0 };
  for (const module of modules) {
    const choice = byModule.get(module.module_id) ?? {};
    const prompt = String(choice.prompt ?? '').trim();
    if (Buffer.byteLength(prompt) > MAX_PROMPT_BYTES) {
      throw new BuildError(400, `the instructions for ${module.name} are too long`);
    }
    if (module.quantity > MAX_QUANTITY) {
      throw new BuildError(400, `there are more than ${MAX_QUANTITY} of ${module.name}`);
    }
    // undefined means "the default"; null means "deliberately none".
    const manualId =
      choice.manual_id === undefined ? module.default_manual_id : choice.manual_id && Number(choice.manual_id);
    let manual = null;
    if (manualId) {
      manual = module.manuals.find((m) => m.id === manualId);
      if (!manual) throw new BuildError(400, `that manual does not belong to ${module.name}`);
    }
    const base = {
      moduleId: String(module.module_id),
      manufacturer: cut(module.manufacturer, 60),
      model: cut(module.name, 60),
    };
    let decision = 'build';
    if (choice.exclude) decision = 'excluded';
    else if (!manual && !prompt && !choice.prompt_only) decision = 'missing_input';
    if (decision === 'build') {
      if (manual) {
        manualIds.add(manual.id);
        base.manualId = `manual-${manual.id}`;
      }
      if (prompt) base.prompt = prompt;
      if (!manual && !prompt) base.promptOnly = true;
    }
    if (decision === 'excluded') base.exclude = true;

    // One item per position of the rack, or one per physical module if the
    // user wants them to differ.
    const copies = choice.separate && decision === 'build' ? module.quantity : 1;
    for (let copy = 1; copy <= copies; copy += 1) {
      const itemId = `rack-${rack.id}-module-${module.module_id}${copies > 1 ? `-v${copy}` : ''}`;
      const item = { itemId, ...base, quantity: copies > 1 ? 1 : module.quantity };
      if (copies > 1) item.variant = `v${copy}`;
      manifest.items.push(item);
      items.push({
        item_id: itemId,
        module_id: module.module_id,
        manufacturer: module.manufacturer,
        name: module.name,
        quantity: item.quantity,
        decision,
        manual: manual && decision === 'build' ? manual.original_name || manual.name : null,
      });
    }
    counts.physical_modules += module.quantity;
    if (decision === 'build') counts.builds += copies;
    if (decision === 'missing_input') counts.missing += copies;
    if (decision === 'excluded') counts.excluded += copies;
  }
  if (manifest.items.length > MAX_ITEMS) {
    throw new BuildError(400, `a batch can have at most ${MAX_ITEMS} builds; exclude some modules`);
  }
  if (manualIds.size > MAX_MANUALS) {
    throw new BuildError(400, `a batch can have at most ${MAX_MANUALS} manuals; exclude some modules`);
  }
  const maxRequests = requestLimit(choices?.max_requests);
  if (maxRequests !== null) manifest.maxProviderRequests = maxRequests;

  const attachments = [];
  for (const id of manualIds) attachments.push(await openAttachment(db, userId, id, { manualsDir }));
  return {
    manifest,
    attachments,
    preview: {
      counts,
      // Whether an earlier result can be used again is only known to the
      // computer that has it; it is decided there.
      max_requests: maxRequests,
      can_submit: counts.missing === 0 && counts.builds > 0,
      items,
      digest: manifestDigest(manifest, attachments),
    },
  };
}

// What a preview showed, as one value the confirmation sends back: a rack that
// changed in between is previewed again rather than built unseen.
const manifestDigest = (manifest, attachments) =>
  crypto
    .createHash('sha256')
    .update(
      JSON.stringify([
        manifest.items,
        manifest.maxProviderRequests ?? null,
        attachments.map((a) => [a.manualId, a.sha256]),
      ])
    )
    .digest('hex');

// The file behind a manual, provided this user may (still) send it.
export async function openAttachment(db, userId, manualId, { manualsDir }) {
  const manual = await db.models.Manual.findOne({
    where: { id: Number(manualId) || 0 },
    include: db.models.Module,
  });
  if (!manual || !mayBeSent(manual, userId)) throw new BuildError(404, 'Manual not found');
  const of = manual.Module?.name ?? 'a module';
  const file = manualPath(manualsDir, manual.hash);
  let bytes;
  try {
    bytes = (await fs.promises.stat(file)).size;
  } catch {
    throw new BuildError(409, `the file of the manual for ${of} is missing`);
  }
  if (bytes > MAX_MANUAL_BYTES) {
    throw new BuildError(409, `the manual for ${of} is larger than 64 MB`);
  }
  return {
    manualId: `manual-${manual.id}`,
    // Not the name of the user's own file, which may say more than it should.
    name: safeManualName(manual.Module?.manufacturer ?? 'manual', manual.Module?.name ?? String(manual.id)),
    // Documents are content-addressed by their sha256.
    sha256: manual.hash,
    bytes,
    file,
  };
}

export const attachmentJson = ({ manualId, name, sha256, bytes }) => ({ manualId, name, sha256, bytes });

// The manuals a confirmed batch names, by the id they go out under.
export const manifestManualIds = (batch) => [
  ...new Set(JSON.parse(batch.manifest).items.map((item) => item.manualId).filter(Boolean)),
];

export const ownsBatchRack = async (db, batch) =>
  !!(await db.models.Rack.findOne({ where: { id: batch.rack_id, user_id: batch.user_id } }));

// The same manifest as a zip with the chosen manuals, for a computer that is
// not linked: rack.json names each manual by its path in the zip. Yielded one
// file at a time, so the manuals are never all in memory.
export async function* manifestZip(manifest, attachments) {
  const paths = new Map(attachments.map((a) => [a.manualId, `manuals/${a.manualId}_${a.name}`]));
  const packed = {
    ...manifest,
    items: manifest.items.map(({ manualId, ...item }) =>
      manualId ? { ...item, manualFile: paths.get(manualId) } : item
    ),
  };
  const files = [
    { name: 'rack.json', read: async () => Buffer.from(JSON.stringify(packed, null, 2)) },
    ...attachments.map((a) => ({
      name: paths.get(a.manualId),
      read: () => fs.promises.readFile(a.file),
    })),
  ];
  const centrals = [];
  let offset = 0;
  for (const { name, read } of files) {
    const entry = zipEntry(name, await read(), offset);
    yield* entry.localChunks;
    centrals.push(entry.central);
    offset += entry.size;
  }
  yield zipDirectory(centrals, offset);
}

// Stores a confirmation as a batch waiting for its computer. The same
// submission id again is the batch it already made: a double click, or a
// request sent again after a lost answer, queues nothing twice.
export async function confirmBatch(db, { userId, rack, device, submissionId, manifest }) {
  const { RobotoBatch } = db.models;
  const existing = async () => {
    const batch = await RobotoBatch.findOne({ where: { submission_id: submissionId } });
    if (batch && (batch.user_id !== userId || batch.rack_id !== rack.id)) {
      throw new BuildError(409, 'submission_id is already in use');
    }
    return batch;
  };
  let batch = await existing();
  if (batch) return { batch, created: false };
  try {
    batch = await RobotoBatch.create({
      user_id: userId,
      device_token_id: device.id,
      rack_id: rack.id,
      rack_name: rack.name,
      submission_id: submissionId,
      manifest: JSON.stringify(manifest),
      expires_at: new Date(Date.now() + WAITING_TTL_MS),
    });
  } catch (e) {
    // Two of the same at once: the unique index let one of them through.
    if (e?.name !== 'SequelizeUniqueConstraintError') throw e;
    batch = await existing();
    if (!batch) throw e;
    return { batch, created: false };
  }
  return { batch, created: true };
}

// The newest batches of the user that build this module, each cut down to
// that module's items: what a module's page shows of them.
export async function moduleBuilds(db, userId, moduleId, { limit = 5, lookedAt = 50 } = {}) {
  const batches = await db.models.RobotoBatch.findAll({
    where: { user_id: userId },
    order: [['id', 'DESC']],
    limit: lookedAt,
  });
  const builds = [];
  for (const batch of batches) {
    if (builds.length >= limit) break;
    const items = parse(batch.manifest)?.items ?? [];
    if (!items.some((item) => Number(item.moduleId) === moduleId && !item.exclude)) continue;
    const json = await loadBatchJson(db, batch);
    builds.push({
      ...json,
      // Cancelling a batch cancels all of it, so the page only offers that
      // for a batch that is this module's alone.
      whole: json.items.every((item) => item.module_id === moduleId),
      items: json.items.filter((item) => item.module_id === moduleId),
    });
  }
  return builds;
}

// Linked computers a batch can go to.
export async function destinations(db, userId) {
  return db.models.DeviceToken.findAll({
    where: { user_id: userId, client_id: ROBOTO_CLIENT_ID, revoked_at: null },
    order: [['id', 'DESC']],
  });
}

export const destinationJson = (device) => ({
  id: device.id,
  name: device.name,
  last_seen_at: device.last_seen_at,
});

export async function expireWaiting(db, userId, { now = Date.now() } = {}) {
  await db.models.RobotoBatch.update(
    { status: 'expired' },
    { where: { user_id: userId, status: 'waiting', expires_at: { [Op.lt]: new Date(now) } } }
  );
}

// Racks deleted or handed to somebody else: what was confirmed for them and
// not fetched yet is not built, and nothing of them is built again. What is
// being built already was the owner's when it was handed over, and goes on.
export async function withdrawRackBatches(db, rackIds, { transaction = null } = {}) {
  if (rackIds.length === 0) return;
  const { RobotoBatch, RobotoCommand } = db.models;
  await RobotoBatch.update(
    { status: 'cancelled', error: RACK_GONE },
    { where: { rack_id: rackIds, status: 'waiting' }, transaction }
  );
  const batches = await RobotoBatch.findAll({
    where: { rack_id: rackIds },
    attributes: ['id'],
    transaction,
  });
  if (batches.length === 0) return;
  await RobotoCommand.update(
    { done_at: new Date(), error: RACK_GONE },
    {
      where: { batch_id: batches.map((b) => b.id), operation: 'retryItems', done_at: null },
      transaction,
    }
  );
}

// ---- commands ----

export function openCommands(db, batchId) {
  return db.models.RobotoCommand.findAll({
    where: { batch_id: batchId, done_at: null },
    order: [['id', 'ASC']],
  });
}

// Asked for once however often it is pressed: a command still on its way is
// the same command.
export async function requestCommand(db, batchId, operation, itemIds = null) {
  const { RobotoCommand } = db.models;
  const items = itemIds ? JSON.stringify([...new Set(itemIds)].sort()) : null;
  const pending = (await openCommands(db, batchId)).find(
    (c) => c.operation === operation && c.item_ids === items
  );
  if (pending) return pending;
  return RobotoCommand.create({
    batch_id: batchId,
    request_id: crypto.randomUUID(),
    operation,
    item_ids: items,
  });
}

export const commandJson = (command) => ({
  requestId: command.request_id,
  operation: command.operation,
  ...(command.item_ids ? { itemIds: JSON.parse(command.item_ids) } : {}),
});

// ---- what the browser sees ----

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const FINAL_STATES = ['completed', 'partially_completed', 'failed', 'cancelled'];

// The snapshot with the reported results joined onto it, so every item of the
// inventory is always there.
export function batchJson(batch, commands = [], device = null) {
  const manifest = parse(batch.manifest) ?? { items: [] };
  const progress = parse(batch.progress);
  const reported = new Map((progress?.items ?? []).map((item) => [item.itemId, item]));
  return {
    id: batch.id,
    rack_id: batch.rack_id,
    rack_name: batch.rack_name,
    device: device ? { ...destinationJson(device), revoked: !!device.revoked_at } : null,
    status: batch.status,
    error: batch.error,
    state: progress?.state ?? null,
    // Nothing more is heard from a computer that is no longer linked.
    finished:
      !device ||
      !!device.revoked_at ||
      (batch.status !== 'waiting' &&
        (batch.status !== 'delivered' || FINAL_STATES.includes(progress?.state))),
    counts: progress?.counts ?? null,
    requests: progress?.requests ?? null,
    created_at: batch.created_at,
    delivered_at: batch.delivered_at,
    pending_commands: commands.filter((c) => !c.done_at).map((c) => c.operation),
    command_error: commands.length ? commands[commands.length - 1].error : null,
    items: manifest.items.map((item) => {
      const result = reported.get(item.itemId) ?? {};
      return {
        item_id: item.itemId,
        module_id: Number(item.moduleId),
        manufacturer: item.manufacturer,
        name: item.model,
        quantity: item.quantity,
        variant: item.variant ?? null,
        state:
          result.state ??
          (item.exclude ? 'excluded' : batch.status === 'delivered' ? 'queued' : batch.status),
        stage: result.stage ?? null,
        preset: result.resultName ?? null,
        warnings: result.warnings ?? [],
        error: result.error ?? null,
      };
    }),
  };
}

export async function loadBatchJson(db, batch) {
  const [commands, device] = await Promise.all([
    db.models.RobotoCommand.findAll({ where: { batch_id: batch.id }, order: [['id', 'ASC']] }),
    db.models.DeviceToken.findOne({ where: { id: batch.device_token_id } }),
  ]);
  return batchJson(batch, commands, device);
}

// Keeps only the known fields of a report, in the sizes they can have: this
// comes from another computer and is shown to the user.
export function cleanProgress(body) {
  const text = (value, length = 200) => (typeof value === 'string' ? cut(value, length) : undefined);
  const count = (value) => (Number.isInteger(value) && value >= 0 ? value : undefined);
  const numbers = (object) =>
    Object.fromEntries(
      Object.entries(object && typeof object === 'object' ? object : {})
        .slice(0, 30)
        .filter(([key, value]) => /^[a-zA-Z]{1,40}$/.test(key) && count(value) !== undefined)
    );
  const items = Array.isArray(body?.items) ? body.items.slice(0, MAX_ITEMS) : [];
  return {
    state: text(body?.state, 40),
    counts: numbers(body?.counts),
    requests: numbers(body?.requests),
    items: items.map((item) => ({
      itemId: text(item?.itemId, 128),
      state: text(item?.state, 40),
      stage: text(item?.stage, 100),
      resultName: text(item?.resultName),
      warnings: Array.isArray(item?.warnings)
        ? item.warnings.slice(0, 20).map((w) => text(w, 500)).filter(Boolean)
        : undefined,
      error: item?.error
        ? { code: text(item.error.code, 60), message: text(item.error.message, 500) }
        : undefined,
    })),
  };
}
