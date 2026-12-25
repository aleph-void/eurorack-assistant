// The presets a linked RobotoService built for a module: asking that computer
// for them, what it may hand over, and managing what is kept.

import crypto from 'node:crypto';
import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { rollback } from '../src/db/migrate.js';
import fs from 'node:fs';
import { createTestApp, createTestDb, insertModule, PDF_BYTES, PDF_HASH } from './helpers.js';
import { manualPath, sha256Buffer } from '../src/services/pdf.js';
import { issueDeviceToken } from '../src/services/deviceAuth.js';
import { MAX_PRESETS_PER_MODULE, REQUEST_TTL_MS } from '../src/services/modulePresets.js';

let t;
let alice;
let admin;
let osc;
let filter;

beforeEach(async () => {
  t = await createTestApp();
  alice = (await t.db.models.User.findOne({ where: { username: 'alice' } })).id;
  admin = (await t.db.models.User.findOne({ where: { username: 'admin' } })).id;
  osc = await insertModule(t.db, alice, { name: 'Oscillator' });
  filter = await insertModule(t.db, alice, { name: 'Dual Filter' });
});

const browser = (method, path, body, cookie = t.aliceCookie) =>
  request(t.app)[method](path).set('Cookie', cookie).send(body);

async function pair(userId = alice, scopes = 'roboto-builds') {
  const { token, accessToken } = await issueDeviceToken(t.db, { userId, clientId: 'robotoservice', name: 'Studio PC', scopes });
  const call = (method, path, body) =>
    request(t.app)[method](`/api/roboto/device${path}`).set('Authorization', `Bearer ${accessToken}`).send(body);
  return { id: token.id, call };
}

const file = (name) => JSON.stringify({ name, script: `-- ${name}` });
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const ask = (device, module = osc, cookie) =>
  browser('post', `/api/modules/${module.id}/presets/requests`, { device_id: device.id }, cookie);
const page = async (module = osc, cookie) => (await browser('get', `/api/modules/${module.id}/presets`, undefined, cookie)).body;

// Asks, and has the computer answer with these presets.
async function exported(device, names, module = osc) {
  await ask(device, module);
  const { requestId } = (await device.call('get', '/work')).body.presetRequests.find(
    (r) => r.module.moduleId === String(module.id)
  );
  for (const name of names) {
    await device.call('post', `/preset-requests/${requestId}/presets`, { name, content: file(name) });
  }
  await device.call('post', `/preset-requests/${requestId}/done`, {});
  return requestId;
}

describe('presets of a module: asking a linked computer', () => {
  it('offers the linked computers and starts with nothing', async () => {
    expect(await page()).toMatchObject({ presets: [], requests: [], devices: [], builds: [] });
    const device = await pair();
    await pair(admin);
    expect((await page()).devices).toMatchObject([{ id: device.id, name: 'Studio PC' }]);
  });

  it('asks once however often it is pressed, and only a computer of the user', async () => {
    const device = await pair();
    const first = await ask(device);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ status: 'waiting', finished: false, received: 0, device: { id: device.id } });
    const again = await ask(device);
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(first.body.id);
    expect((await ask(await pair(admin))).status).toBe(400);
    expect((await browser('post', `/api/modules/${osc.id}/presets/requests`, {})).status).toBe(400);
    // The admin has not racked this module.
    expect((await ask(device, osc, t.adminCookie)).status).toBe(404);
  });

  it('hands the request to that computer, which sends the presets and says it is done', async () => {
    const device = await pair();
    await ask(device);
    const work = (await device.call('get', '/work')).body;
    expect(work.presetRequests).toEqual([
      { requestId: expect.any(String), module: { moduleId: String(osc.id), manufacturer: osc.manufacturer, model: 'Oscillator' } },
    ]);
    const { requestId } = work.presetRequests[0];
    const sine = file('Sine');
    const sent = await device.call('post', `/preset-requests/${requestId}/presets`, { name: 'Sine', content: sine, sha256: sha(sine) });
    expect(sent.status).toBe(201);
    expect(sent.body.preset).toMatchObject({ name: 'Sine', file_name: 'Sine.json', sha256: sha(sine), bytes: sine.length });
    // An answer that got lost is sent again, and is the same preset.
    const repeat = await device.call('post', `/preset-requests/${requestId}/presets`, { name: 'Sine', content: sine });
    expect(repeat.status).toBe(200);
    expect(repeat.body.preset.id).toBe(sent.body.preset.id);
    await device.call('post', `/preset-requests/${requestId}/presets`, { name: 'Sub / Octave', content: file('Sub') });

    const done = { skipped: [{ name: 'Broken', message: 'It was changed since it was built.' }] };
    expect((await device.call('post', `/preset-requests/${requestId}/done`, done)).status).toBe(200);
    expect((await device.call('post', `/preset-requests/${requestId}/done`, done)).status).toBe(200);
    expect((await device.call('get', '/work')).body.presetRequests).toEqual([]);

    const shown = await page();
    expect(shown.presets.map((p) => [p.name, p.file_name, p.device_name])).toEqual([
      ['Sine', 'Sine.json', 'Studio PC'],
      ['Sub / Octave', 'Sub_Octave.json', 'Studio PC'],
    ]);
    expect(shown.presets[0]).not.toHaveProperty('content');
    expect(shown.requests).toMatchObject([{ status: 'done', finished: true, received: 2, skipped: done.skipped, error: null }]);
    // Closed: nothing more is taken for it.
    expect((await device.call('post', `/preset-requests/${requestId}/presets`, { name: 'Late', content: file('Late') })).status).toBe(409);
  });

  it('says so when the computer could not answer', async () => {
    const device = await pair();
    await ask(device);
    const { requestId } = (await device.call('get', '/work')).body.presetRequests[0];
    await device.call('post', `/preset-requests/${requestId}/done`, { error: 'Nothing was built for this module here.' });
    expect((await page()).requests).toMatchObject([{ status: 'failed', received: 0, error: 'Nothing was built for this module here.' }]);
  });

  it('takes only what a preset file can be', async () => {
    const device = await pair();
    await ask(device);
    const { requestId } = (await device.call('get', '/work')).body.presetRequests[0];
    const send = (body) => device.call('post', `/preset-requests/${requestId}/presets`, body);
    expect((await send({ name: 'x' })).status).toBe(400);
    expect((await send({ name: 'x', content: 'not json' })).status).toBe(400);
    expect((await send({ name: 'x', content: '[1]' })).status).toBe(400);
    expect((await send({ name: 'x', content: file('x'), sha256: 'f'.repeat(64) })).status).toBe(400);
    expect((await send({ name: 'x', content: JSON.stringify({ script: 'x'.repeat(12 * 1024 * 1024) }) })).status).toBe(413);
    expect((await page()).presets).toEqual([]);
  });

  it('keeps no more than the ceiling for one module', async () => {
    const device = await pair();
    await ask(device);
    const { requestId } = (await device.call('get', '/work')).body.presetRequests[0];
    await t.db.models.ModulePreset.bulkCreate(
      Array.from({ length: MAX_PRESETS_PER_MODULE }, (_, i) => ({
        user_id: alice, module_id: osc.id, name: `P${i}`, content: '{}', sha256: String(i).padStart(64, '0'), bytes: 2,
      }))
    );
    const res = await device.call('post', `/preset-requests/${requestId}/presets`, { name: 'One more', content: file('One more') });
    expect(res.status).toBe(409);
  });

  it('can be withdrawn, and expires when nobody fetches it', async () => {
    const device = await pair();
    const { body: asked } = await ask(device);
    const cancelled = await browser('post', `/api/modules/${osc.id}/presets/requests/${asked.id}/cancel`);
    expect(cancelled.body).toMatchObject({ status: 'cancelled', finished: true });
    expect((await device.call('get', '/work')).body.presetRequests).toEqual([]);
    // Another module's page does not reach it.
    expect((await browser('post', `/api/modules/${filter.id}/presets/requests/${asked.id}/cancel`)).status).toBe(404);

    const { body: second } = await ask(device);
    expect(second.id).not.toBe(asked.id);
    await t.db.models.RobotoPresetRequest.update(
      { expires_at: new Date(Date.now() - REQUEST_TTL_MS) },
      { where: { id: second.id } }
    );
    expect((await device.call('get', '/work')).body.presetRequests).toEqual([]);
    expect((await page()).requests[0]).toMatchObject({ id: second.id, status: 'expired' });
  });

  it('is not answered for a module that left the racks', async () => {
    const device = await pair();
    await ask(device);
    const { requestId } = (await device.call('get', '/work')).body.presetRequests[0];
    await t.db.models.RackModule.destroy({ where: { module_id: osc.id } });
    expect((await device.call('post', `/preset-requests/${requestId}/presets`, { name: 'x', content: file('x') })).status).toBe(409);
    expect((await device.call('get', '/work')).body.presetRequests).toEqual([]);
    expect((await t.db.models.RobotoPresetRequest.findOne()).status).toBe('failed');
    expect(await t.db.models.ModulePreset.count()).toBe(0);
  });

  it('keeps users and their computers apart', async () => {
    const mine = await pair();
    const other = await pair();
    const admins = await pair(admin);
    await ask(mine);
    const { requestId } = (await mine.call('get', '/work')).body.presetRequests[0];
    for (const device of [other, admins]) {
      expect((await device.call('get', '/work')).body.presetRequests).toEqual([]);
      expect((await device.call('post', `/preset-requests/${requestId}/presets`, { name: 'x', content: file('x') })).status).toBe(404);
      expect((await device.call('post', `/preset-requests/${requestId}/done`, {})).status).toBe(404);
    }
    const scope = await pair(alice, 'oscilloscope');
    expect((await scope.call('post', `/preset-requests/${requestId}/done`, {})).status).toBe(403);
    // A login is not a device.
    expect((await browser('post', `/api/roboto/device/preset-requests/${requestId}/done`, {})).status).toBe(401);
    expect((await page()).requests[0].status).toBe('waiting');
  });

  it('hears nothing more from a computer that was unlinked', async () => {
    const device = await pair();
    await ask(device);
    await browser('delete', `/api/devices/${device.id}`);
    expect((await page()).requests[0]).toMatchObject({ status: 'waiting', finished: true, device: { revoked: true } });
    expect((await device.call('get', '/work')).status).toBe(401);
    expect((await ask(device)).status).toBe(400);
  });
});

describe('presets of a module: managing what is kept', () => {
  it('downloads the file as it was exported, and only as a download', async () => {
    const device = await pair();
    await exported(device, ['Sine "wave"']);
    const [preset] = (await page()).presets;
    const res = await browser('get', `/api/modules/${osc.id}/presets/${preset.id}/file`).buffer(true).parse((r, done) => {
      let text = '';
      r.on('data', (chunk) => (text += chunk));
      r.on('end', () => done(null, text));
    });
    expect(res.status).toBe(200);
    expect(res.body).toBe(file('Sine "wave"'));
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.headers['content-disposition']).toBe('attachment; filename="Sine_wave.json"');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toMatch(/no-cache|no-store/);
  });

  it('deletes a preset, and asking again brings it back', async () => {
    const device = await pair();
    await exported(device, ['Sine', 'Saw']);
    const [saw, sine] = (await page()).presets;
    expect((await browser('delete', `/api/modules/${osc.id}/presets/${sine.id}`)).body).toEqual({ ok: true });
    expect((await page()).presets.map((p) => p.name)).toEqual(['Saw']);
    expect((await browser('get', `/api/modules/${osc.id}/presets/${sine.id}/file`)).status).toBe(404);
    expect((await browser('delete', `/api/modules/${osc.id}/presets/${sine.id}`)).status).toBe(404);

    await exported(device, ['Sine', 'Saw']);
    const after = await page();
    expect(after.presets.map((p) => p.name)).toEqual(['Saw', 'Sine']);
    // The one that was still here is the same row.
    expect(after.presets[0].id).toBe(saw.id);
    expect(after.requests[0]).toMatchObject({ status: 'done', received: 2 });
  });

  it('keeps one user\'s presets from another, and one module\'s from the next', async () => {
    const device = await pair();
    await exported(device, ['Sine']);
    const [preset] = (await page()).presets;
    expect((await page(filter)).presets).toEqual([]);
    // Reached through another module of the user's own, it is not found.
    expect((await browser('get', `/api/modules/${filter.id}/presets/${preset.id}/file`)).status).toBe(404);
    expect((await browser('delete', `/api/modules/${filter.id}/presets/${preset.id}`)).status).toBe(404);

    // The module record is shared: the admin racks the same oscillator.
    const rack = await t.db.models.Rack.create({ user_id: admin, name: 'admin case' });
    await t.db.models.RackModule.create({ rack_id: rack.id, module_id: osc.id, quantity: 1 });
    expect((await page(osc, t.adminCookie)).presets).toEqual([]);
    expect((await browser('get', `/api/modules/${osc.id}/presets/${preset.id}/file`, undefined, t.adminCookie)).status).toBe(404);
    expect((await browser('delete', `/api/modules/${osc.id}/presets/${preset.id}`, undefined, t.adminCookie)).status).toBe(404);
    expect((await page()).presets).toHaveLength(1);
    expect((await request(t.app).get(`/api/modules/${osc.id}/presets`)).status).toBe(401);
  });

  it('refuses a delete another site makes the browser send', async () => {
    const device = await pair();
    await exported(device, ['Sine']);
    const [preset] = (await page()).presets;
    const res = await request(t.app)
      .delete(`/api/modules/${osc.id}/presets/${preset.id}`)
      .set('Cookie', t.aliceCookie)
      .set('Origin', 'https://evil.example');
    expect(res.status).toBe(403);
    expect((await page()).presets).toHaveLength(1);
  });

  it('goes with the account', async () => {
    const device = await pair();
    await exported(device, ['Sine']);
    await ask(device);
    await t.db.models.User.destroy({ where: { id: alice } });
    expect(await t.db.models.ModulePreset.count()).toBe(0);
    expect(await t.db.models.RobotoPresetRequest.count()).toBe(0);
  });
});

describe('presets of a module: building one', () => {
  const OWN_PDF = Buffer.from('%PDF-1.4 PRIVATE-UPLOAD');
  const SUBMISSION = 'submission-0123456789';
  let rackId;
  let shared;
  let own;

  beforeEach(async () => {
    fs.writeFileSync(manualPath(t.manualsDir, PDF_HASH), PDF_BYTES);
    fs.writeFileSync(manualPath(t.manualsDir, sha256Buffer(OWN_PDF)), OWN_PDF);
    rackId = (await t.db.models.Rack.findOne({ where: { user_id: alice } })).id;
    const { Manual } = t.db.models;
    shared = (await Manual.create({ module_id: osc.id, user_id: null, hash: PDF_HASH, name: 'manual', source: 'auto' })).id;
    own = (
      await Manual.create({ module_id: osc.id, user_id: alice, hash: sha256Buffer(OWN_PDF), name: 'my scan', original_name: 'SECRET.pdf', source: 'upload' })
    ).id;
    // Somebody else's upload is never offered.
    await Manual.create({ module_id: osc.id, user_id: admin, hash: 'c'.repeat(64), name: 'theirs', source: 'upload' });
  });

  const build = (device, body = {}, module = osc) =>
    browser('post', `/api/modules/${module.id}/presets/builds`, { device_id: device.id, submission_id: SUBMISSION, ...body });

  it('offers the manuals that may be sent, and never picks an own upload by itself', async () => {
    const { build: options } = await page();
    expect(options.racks).toMatchObject([{ id: rackId }]);
    expect(options.manuals.map((m) => [m.id, m.own])).toEqual([[shared, false], [own, true]]);
    expect(options.default_manual_id).toBe(shared);
    expect((await page(filter)).build).toMatchObject({ manuals: [], default_manual_id: null });
  });

  it('queues this module alone, and the computer fetches its manual', async () => {
    const device = await pair();
    const res = await build(device, { prompt: 'Only the sine output.' });
    expect(res.status).toBe(201);
    expect(res.body.items).toMatchObject([{ module_id: osc.id, state: 'waiting' }]);
    // Pressed twice, or sent again after a lost answer: the same batch.
    const again = await build(device, { prompt: 'Only the sine output.' });
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(res.body.id);

    const { waiting } = (await device.call('get', '/work')).body;
    expect(waiting).toHaveLength(1);
    expect(waiting[0].manifest.items).toEqual([
      {
        itemId: `rack-${rackId}-module-${osc.id}`,
        moduleId: String(osc.id),
        manufacturer: osc.manufacturer,
        model: 'Oscillator',
        manualId: `manual-${shared}`,
        prompt: 'Only the sine output.',
        quantity: 1,
      },
    ]);
    expect(waiting[0].attachments).toMatchObject([{ manualId: `manual-${shared}`, sha256: PDF_HASH, bytes: PDF_BYTES.length }]);
    const pdf = await device.call('get', `/batches/${SUBMISSION}/attachments/manual-${shared}`);
    expect(pdf.status).toBe(200);
    expect(Buffer.compare(pdf.body, PDF_BYTES)).toBe(0);

    // The module's page follows it; the other module's page does not see it.
    await device.call('post', `/batches/${SUBMISSION}/receipt`, {});
    await device.call('post', `/batches/${SUBMISSION}/status`, {
      epoch: 'e', revision: 1, state: 'completed',
      items: [{ itemId: `rack-${rackId}-module-${osc.id}`, state: 'succeeded', resultName: 'Oscillator' }],
    });
    expect((await page()).builds).toMatchObject([
      { id: res.body.id, whole: true, finished: true, items: [{ state: 'succeeded', preset: 'Oscillator' }] },
    ]);
    expect((await page(filter)).builds).toEqual([]);
  });

  it('sends an own upload only when it is chosen, and builds from instructions alone', async () => {
    const device = await pair();
    await build(device, { manual_id: own });
    const [{ manifest, attachments }] = (await device.call('get', '/work')).body.waiting;
    expect(manifest.items[0].manualId).toBe(`manual-${own}`);
    expect(JSON.stringify(attachments)).not.toContain('SECRET');

    const second = await build(device, { manual_id: null, prompt: 'A sine VCO.', submission_id: `${SUBMISSION}-2` });
    expect(second.status).toBe(201);
    const { waiting } = (await device.call('get', '/work')).body;
    expect(waiting[1].manifest.items[0]).not.toHaveProperty('manualId');
    expect(waiting[1].attachments).toEqual([]);
  });

  it('needs something to build from, a linked computer and a manual of this module', async () => {
    const device = await pair();
    expect((await build(device, { manual_id: null })).status).toBe(409);
    expect((await build(device, {}, filter)).status).toBe(409);
    expect((await build(device, { manual_id: shared }, filter)).status).toBe(400);
    expect((await build({ id: 0 })).status).toBe(400);
    expect((await build(await pair(admin))).status).toBe(400);
    expect((await build(device, { submission_id: 'short' })).status).toBe(400);
    expect((await build(device, { rack_id: 999999 })).status).toBe(400);
    expect(await t.db.models.RobotoBatch.count()).toBe(0);
  });

  it('shows a rack batch on the page of each module in it, without offering to cancel it', async () => {
    const device = await pair();
    await browser('post', `/api/racks/${rackId}/build`, {
      items: [{ module_id: filter.id, prompt: 'A filter.' }],
      device_id: device.id,
      submission_id: SUBMISSION,
    });
    const { builds } = await page();
    expect(builds).toMatchObject([{ whole: false, items: [{ module_id: osc.id }] }]);
    expect(builds[0].items).toHaveLength(1);
  });
});

describe('all presets: the list, the module each belongs to, and sending them', () => {
  const all = async (cookie) => (await browser('get', '/api/presets', undefined, cookie)).body;
  const send = (device, ids, cookie) => browser('post', '/api/presets/send', { device_id: device.id, preset_ids: ids }, cookie);

  it('lists every preset with its module, and the modules one can be moved to', async () => {
    const device = await pair();
    await exported(device, ['Sine', 'Saw']);
    await exported(device, ['Lowpass'], filter);
    const list = await all();
    expect(list.presets.map((p) => [p.module.name, p.name, p.module.racked])).toEqual([
      ['Dual Filter', 'Lowpass', true],
      ['Oscillator', 'Saw', true],
      ['Oscillator', 'Sine', true],
    ]);
    expect(list.presets[0]).not.toHaveProperty('content');
    expect(list.modules.map((m) => m.name)).toEqual(['Dual Filter', 'Oscillator']);
    expect(list.devices).toMatchObject([{ id: device.id }]);
    expect(list.deliveries).toEqual([]);
    expect(await all(t.adminCookie)).toMatchObject({ presets: [], modules: [], devices: [] });
    expect((await request(t.app).get('/api/presets')).status).toBe(401);

    // A preset outlives its module leaving the racks, and says so.
    await t.db.models.RackModule.destroy({ where: { module_id: filter.id } });
    expect((await all()).presets[0]).toMatchObject({ name: 'Lowpass', module: { name: 'Dual Filter', racked: false } });
  });

  it('moves a preset to another module of the user, once', async () => {
    const device = await pair();
    await exported(device, ['Sine']);
    await exported(device, ['Sine'], filter);
    const [onFilter, onOsc] = (await all()).presets;
    const put = (id, module_id, cookie) => browser('put', `/api/presets/${id}`, { module_id }, cookie);
    // The filter already keeps this very file.
    expect((await put(onOsc.id, filter.id)).status).toBe(409);
    await browser('delete', `/api/presets/${onFilter.id}`);
    const moved = await put(onOsc.id, filter.id);
    expect(moved.body).toMatchObject({ id: onOsc.id, module: { id: filter.id, name: 'Dual Filter', racked: true } });
    expect((await page()).presets).toEqual([]);
    expect((await page(filter)).presets).toHaveLength(1);

    const foreign = await insertModule(t.db, admin, { name: 'Not hers' });
    expect((await put(onOsc.id, foreign.id)).status).toBe(400);
    expect((await put(onOsc.id, 'x')).status).toBe(400);
    expect((await put(onOsc.id, osc.id, t.adminCookie)).status).toBe(404);
  });

  it('downloads and deletes from the list, the user\'s own only', async () => {
    const device = await pair();
    await exported(device, ['Sine']);
    const [preset] = (await all()).presets;
    for (const [method, path] of [['get', `/api/presets/${preset.id}/file`], ['delete', `/api/presets/${preset.id}`]]) {
      expect((await browser(method, path, undefined, t.adminCookie)).status).toBe(404);
    }
    const res = await browser('get', `/api/presets/${preset.id}/file`);
    expect(res.headers['content-disposition']).toBe('attachment; filename="Sine.json"');
    expect(res.body).toEqual(JSON.parse(file('Sine')));
    expect((await browser('delete', `/api/presets/${preset.id}`)).body).toEqual({ ok: true });
    expect((await all()).presets).toEqual([]);
  });

  it('sends presets to a linked computer, which fetches each and says it has it', async () => {
    const device = await pair();
    const other = await pair();
    await exported(device, ['Sine', 'Saw']);
    const [saw, sine] = (await all()).presets;
    const sent = await send(other, [sine.id, saw.id, sine.id]);
    expect(sent.status).toBe(201);
    expect(sent.body.map((d) => [d.preset_name, d.status, d.device.id])).toEqual([
      ['Sine', 'waiting', other.id],
      ['Saw', 'waiting', other.id],
    ]);
    // Pressed again: the same deliveries.
    expect((await send(other, [sine.id])).body[0].id).toBe(sent.body[0].id);
    expect((await device.call('get', '/work')).body.presetDeliveries).toEqual([]);

    const { presetDeliveries } = (await other.call('get', '/work')).body;
    expect(presetDeliveries).toEqual([
      { deliveryId: expect.any(String), name: 'Sine', sha256: sha(file('Sine')), bytes: file('Sine').length, module: { moduleId: String(osc.id), manufacturer: osc.manufacturer, model: 'Oscillator' } },
      expect.objectContaining({ name: 'Saw' }),
    ]);
    const [first, second] = presetDeliveries.map((d) => d.deliveryId);
    const content = await other.call('get', `/preset-deliveries/${first}/content`).buffer(true).parse((r, done) => {
      let text = '';
      r.on('data', (chunk) => (text += chunk));
      r.on('end', () => done(null, text));
    });
    expect(content.body).toBe(file('Sine'));
    // Another computer of the same user does not reach it.
    expect((await device.call('get', `/preset-deliveries/${first}/content`)).status).toBe(404);
    expect((await device.call('post', `/preset-deliveries/${first}/receipt`, {})).status).toBe(404);

    expect((await other.call('post', `/preset-deliveries/${first}/receipt`, { name: 'Sine 2' })).status).toBe(200);
    expect((await other.call('post', `/preset-deliveries/${first}/receipt`, { name: 'Sine 3' })).status).toBe(200);
    expect((await other.call('post', `/preset-deliveries/${second}/reject`, { message: 'The script did not pass the check.' })).status).toBe(200);
    expect((await other.call('get', `/preset-deliveries/${first}/content`)).status).toBe(404);
    expect((await other.call('get', '/work')).body.presetDeliveries).toEqual([]);
    expect((await all()).deliveries).toMatchObject([
      { preset_name: 'Saw', status: 'failed', error: 'The script did not pass the check.', finished: true },
      { preset_name: 'Sine', status: 'delivered', result_name: 'Sine 2', finished: true },
    ]);
  });

  it('sends only the user\'s own presets, to the user\'s own computer', async () => {
    const device = await pair();
    await exported(device, ['Sine']);
    const [preset] = (await all()).presets;
    expect((await send(await pair(admin), [preset.id])).status).toBe(400);
    expect((await send(device, [])).status).toBe(400);
    expect((await send(device, ['1'])).status).toBe(400);
    expect((await send(device, [preset.id, 999999])).status).toBe(400);
    const admins = await pair(admin);
    expect((await send(admins, [preset.id], t.adminCookie)).status).toBe(400);
    expect(await t.db.models.RobotoPresetDelivery.count()).toBe(0);
  });

  it('withdraws a delivery, drops one nobody fetched, and takes them along with a deleted preset', async () => {
    const device = await pair();
    await exported(device, ['Sine', 'Saw', 'Square']);
    const [saw, sine, square] = (await all()).presets;
    const { body: sent } = await send(device, [saw.id, sine.id, square.id]);
    const cancelled = await browser('post', `/api/presets/deliveries/${sent[0].id}/cancel`);
    expect(cancelled.body).toMatchObject({ status: 'cancelled', finished: true });
    expect((await browser('post', `/api/presets/deliveries/${sent[1].id}/cancel`, undefined, t.adminCookie)).status).toBe(404);
    await t.db.models.RobotoPresetDelivery.update(
      { expires_at: new Date(Date.now() - REQUEST_TTL_MS) },
      { where: { id: sent[1].id } }
    );
    await browser('delete', `/api/modules/${osc.id}/presets/${square.id}`);
    expect((await device.call('get', '/work')).body.presetDeliveries).toEqual([]);
    expect((await all()).deliveries.map((d) => d.status)).toEqual(['expired', 'cancelled']);
  });

  it('does not hand a preset that changed hands to the old owner\'s computer', async () => {
    const device = await pair();
    await exported(device, ['Sine']);
    const [preset] = (await all()).presets;
    await send(device, [preset.id]);
    const { deliveryId } = (await device.call('get', '/work')).body.presetDeliveries[0];
    await t.db.models.ModulePreset.update({ user_id: admin }, { where: { id: preset.id } });
    expect((await device.call('get', `/preset-deliveries/${deliveryId}/content`)).status).toBe(404);
    expect((await device.call('get', '/work')).body.presetDeliveries).toEqual([]);
    expect((await t.db.models.RobotoPresetDelivery.findOne()).status).toBe('failed');
  });
});

describe('one preset: its page and its notes', () => {
  let preset;
  let device;

  beforeEach(async () => {
    device = await pair();
    await exported(device, ['Sine']);
    [preset] = (await browser('get', '/api/presets')).body.presets;
  });

  const note = (body, id = preset.id, cookie) => browser('post', `/api/presets/${id}/notes`, { body }, cookie);

  it('shows the preset with its module, its notes and where it was sent', async () => {
    await note('  The first attempt: too bright.  ');
    await note('Second pass fixed the fold.');
    await browser('post', '/api/presets/send', { device_id: device.id, preset_ids: [preset.id] });
    const res = await browser('get', `/api/presets/${preset.id}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: preset.id,
      name: 'Sine',
      module: { id: osc.id, name: 'Oscillator', racked: true },
      devices: [{ id: device.id }],
      deliveries: [{ preset_id: preset.id, status: 'waiting' }],
    });
    expect(res.body.notes.map((n) => n.body)).toEqual(['The first attempt: too bright.', 'Second pass fixed the fold.']);
    expect(res.body.modules.map((m) => m.name)).toEqual(['Dual Filter', 'Oscillator']);
    expect(res.body).not.toHaveProperty('content');
    // Both lists say how many notes there are.
    expect((await browser('get', '/api/presets')).body.presets[0].notes).toBe(2);
    expect((await page()).presets[0].notes).toBe(2);
  });

  it('corrects and removes a note', async () => {
    const { body: written } = await note('too brihgt');
    const fixed = await browser('put', `/api/presets/${preset.id}/notes/${written.id}`, { body: 'too bright' });
    expect(fixed.body).toMatchObject({ id: written.id, body: 'too bright' });
    expect((await browser('put', `/api/presets/${preset.id}/notes/${written.id}`, { body: '  ' })).status).toBe(400);
    expect((await browser('delete', `/api/presets/${preset.id}/notes/${written.id}`)).body).toEqual({ ok: true });
    expect((await browser('delete', `/api/presets/${preset.id}/notes/${written.id}`)).status).toBe(404);
    expect((await browser('get', `/api/presets/${preset.id}`)).body.notes).toEqual([]);
  });

  it('wants text of a note, and not too much of it', async () => {
    expect((await note('')).status).toBe(400);
    expect((await note(5)).status).toBe(400);
    expect((await note('x'.repeat(5001))).status).toBe(400);
    expect((await note('x'.repeat(5000))).status).toBe(201);
  });

  it('is the owner\'s alone, and a note is reached only through its own preset', async () => {
    const { body: written } = await note('mine');
    expect((await browser('get', `/api/presets/${preset.id}`, undefined, t.adminCookie)).status).toBe(404);
    expect((await note('theirs', preset.id, t.adminCookie)).status).toBe(404);
    expect((await browser('put', `/api/presets/${preset.id}/notes/${written.id}`, { body: 'x' }, t.adminCookie)).status).toBe(404);
    expect((await browser('delete', `/api/presets/${preset.id}/notes/${written.id}`, undefined, t.adminCookie)).status).toBe(404);
    await exported(device, ['Lowpass'], filter);
    const other = (await browser('get', '/api/presets')).body.presets.find((p) => p.name === 'Lowpass');
    expect((await browser('put', `/api/presets/${other.id}/notes/${written.id}`, { body: 'x' })).status).toBe(404);
    expect((await browser('delete', `/api/presets/${other.id}/notes/${written.id}`)).status).toBe(404);
    expect((await request(t.app).get(`/api/presets/${preset.id}`)).status).toBe(401);
    expect((await browser('get', `/api/presets/${preset.id}`)).body.notes).toHaveLength(1);
  });

  it('takes its notes along when it is deleted, from either page', async () => {
    await note('gone with it');
    await browser('delete', `/api/modules/${osc.id}/presets/${preset.id}`);
    expect(await t.db.models.PresetNote.count()).toBe(0);
    await exported(device, ['Sine']);
    const [again] = (await browser('get', '/api/presets')).body.presets;
    // It came back as a new copy, without the old notes.
    expect(again.notes).toBe(0);
    await note('gone again', again.id);
    await browser('delete', `/api/presets/${again.id}`);
    expect(await t.db.models.PresetNote.count()).toBe(0);
  });

  it('keeps its notes when it is filed under another module', async () => {
    await note('still here');
    await browser('put', `/api/presets/${preset.id}`, { module_id: filter.id });
    const res = await browser('get', `/api/presets/${preset.id}`);
    expect(res.body.module.name).toBe('Dual Filter');
    expect(res.body.notes.map((n) => n.body)).toEqual(['still here']);
  });
});

describe('migration 061', () => {
  it('goes back, leaving the presets', async () => {
    const db = await createTestDb();
    expect(await rollback(db, { to: '060_preset_deliveries' })).toEqual(['061_preset_notes']);
    await expect(db.query('SELECT * FROM preset_notes')).rejects.toThrow();
    await db.query('SELECT * FROM module_presets');
  });
});

describe('migration 060', () => {
  it('goes back, leaving the presets kept', async () => {
    const db = await createTestDb();
    expect(await rollback(db, { to: '059_module_presets' })).toEqual(['061_preset_notes', '060_preset_deliveries']);
    await expect(db.query('SELECT * FROM roboto_preset_deliveries')).rejects.toThrow();
    await db.query('SELECT * FROM module_presets');
  });
});

describe('migration 059', () => {
  it('goes back, leaving the link and its batches', async () => {
    const db = await createTestDb();
    expect(await rollback(db, { to: '058_roboto_builds' })).toEqual(['061_preset_notes', '060_preset_deliveries', '059_module_presets']);
    await expect(db.query('SELECT * FROM module_presets')).rejects.toThrow();
    await expect(db.query('SELECT * FROM roboto_preset_requests')).rejects.toThrow();
    await db.query('SELECT * FROM roboto_batches');
  });
});
