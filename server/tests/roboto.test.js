// Racks confirmed for building by a linked RobotoService: what may be chosen
// and sent, the program's half of the protocol, and who is kept away from it.

import fs from 'node:fs';
import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { rollback } from '../src/db/migrate.js';
import { createTestApp, createTestDb, createUser, insertModule, login, PDF_BYTES, PDF_HASH } from './helpers.js';
import { issueDeviceToken } from '../src/services/deviceAuth.js';
import { sha256Buffer, manualPath } from '../src/services/pdf.js';
import { MAX_MANUALS, WAITING_TTL_MS } from '../src/services/robotoBuilds.js';

const OWN_PDF = Buffer.from('%PDF-1.4 PRIVATE-UPLOAD');
const SUBMISSION = 'submission-0123456789';

let t;
let alice;
let bob;
let rackId;
let filter;
let osc;
let ownManual;

beforeEach(async () => {
  t = await createTestApp();
  alice = (await t.db.models.User.findOne({ where: { username: 'alice' } })).id;
  bob = (await t.db.models.User.findOne({ where: { username: 'admin' } })).id;
  fs.writeFileSync(manualPath(t.manualsDir, PDF_HASH), PDF_BYTES);
  fs.writeFileSync(manualPath(t.manualsDir, sha256Buffer(OWN_PDF)), OWN_PDF);
  filter = await insertModule(t.db, alice, { name: 'Dual Filter', quantity: 2, manual_hash: PDF_HASH });
  osc = await insertModule(t.db, alice, { name: 'Oscillator' });
  rackId = (await t.db.models.Rack.findOne({ where: { user_id: alice } })).id;
  ownManual = (
    await t.db.models.Manual.create({
      module_id: osc.id,
      user_id: alice,
      hash: sha256Buffer(OWN_PDF),
      name: 'my scan',
      original_name: 'SECRET-FILE-NAME.pdf',
      source: 'upload',
    })
  ).id;
});

const browser = (method, path, body, cookie = t.aliceCookie) =>
  request(t.app)[method](path).set('Cookie', cookie).send(body);

async function pair(userId = alice, scopes = 'roboto-builds') {
  const { token, accessToken } = await issueDeviceToken(t.db, { userId, clientId: 'robotoservice', name: 'Studio PC', scopes });
  const call = (method, path, body) =>
    request(t.app)[method](`/api/roboto/device${path}`).set('Authorization', `Bearer ${accessToken}`).send(body);
  return { id: token.id, token, accessToken, call };
}

const choices = () => ({ items: [{ module_id: osc.id, prompt: 'Build a sine and triangle oscillator.' }], max_requests: 80 });

const confirm = (device, extra = {}) =>
  browser('post', `/api/racks/${rackId}/build`, { ...choices(), device_id: device.id, submission_id: SUBMISSION, ...extra });

describe('building a rack: choosing', () => {
  it('offers manuals, and never picks an own upload by itself', async () => {
    const res = await browser('get', `/api/racks/${rackId}/build`);
    expect(res.status).toBe(200);
    const [f, o] = res.body.modules;
    expect(f.default_manual_id).toBe(f.manuals[0].id);
    expect(o.manuals).toHaveLength(1);
    expect(o.manuals[0].own).toBe(true);
    expect(o.default_manual_id).toBe(null);
  });

  it('previews three physical modules as two builds', async () => {
    const res = await browser('post', `/api/racks/${rackId}/build/preview`, choices());
    expect(res.body.counts).toEqual({ physical_modules: 3, builds: 2, missing: 0, excluded: 0 });
    expect(res.body.can_submit).toBe(true);
    expect(res.body.max_requests).toBe(80);
  });

  it('wants a decision for modules without a manual, and takes any of three', async () => {
    const preview = async (item) =>
      (await browser('post', `/api/racks/${rackId}/build/preview`, { items: [{ module_id: osc.id, ...item }] })).body;
    expect((await preview({})).can_submit).toBe(false);
    expect((await preview({ prompt_only: true })).counts.builds).toBe(2);
    expect((await preview({ exclude: true })).counts).toMatchObject({ builds: 1, excluded: 1 });
    expect((await preview({ manual_id: ownManual })).items[1].manual).toBe('SECRET-FILE-NAME.pdf');
  });

  it('builds copies separately on request', async () => {
    const res = await browser('post', `/api/racks/${rackId}/build/preview`, {
      items: [{ module_id: filter.id, separate: true }, { module_id: osc.id, exclude: true }],
    });
    expect(res.body.counts).toMatchObject({ builds: 2, physical_modules: 3 });
    expect(res.body.items.map((i) => i.item_id).slice(0, 2)).toEqual([
      `rack-${rackId}-module-${filter.id}-v1`,
      `rack-${rackId}-module-${filter.id}-v2`,
    ]);
  });

  it('refuses other racks, manuals and modules', async () => {
    const device = await pair();
    for (const path of ['', '/preview', '/manifest']) {
      const res = await browser('post', `/api/racks/${rackId}/build${path}`, { ...choices(), device_id: device.id, submission_id: SUBMISSION }, t.adminCookie);
      expect(res.status).toBe(404);
    }
    const bobs = await insertModule(t.db, bob, { name: 'Other' });
    const bobsManual = await t.db.models.Manual.create({ module_id: osc.id, user_id: bob, hash: PDF_HASH, name: 'bobs' });
    for (const item of [{ module_id: bobs.id }, { module_id: osc.id, manual_id: bobsManual.id }, { module_id: filter.id, manual_id: ownManual }]) {
      expect((await browser('post', `/api/racks/${rackId}/build/preview`, { items: [item] })).status).toBe(400);
    }
  });

  it('checks the destination, the limit and the submission id', async () => {
    const device = await pair();
    const bobs = await pair(bob);
    expect((await confirm(bobs)).status).toBe(400);
    expect((await confirm(device, { submission_id: 'x' })).status).toBe(400);
    expect((await confirm(device, { max_requests: 0 })).status).toBe(400);
    expect((await confirm(device, { items: [] })).status).toBe(409);
    expect(await t.db.models.RobotoBatch.count()).toBe(0);
  });

  it('makes one batch however often it is confirmed', async () => {
    const device = await pair();
    const first = await confirm(device);
    expect(first.status).toBe(201);
    const second = await confirm(device);
    expect(second.body.id).toBe(first.body.id);
    expect(await t.db.models.RobotoBatch.count()).toBe(1);
    expect(first.body.status).toBe('waiting');
  });

  it('packs the same manifest for a computer that is not paired', async () => {
    const res = await browser('post', `/api/racks/${rackId}/build/manifest`, choices()).buffer().parse((r, done) => {
      const parts = [];
      r.on('data', (d) => parts.push(d));
      r.on('end', () => done(null, Buffer.concat(parts)));
    });
    expect(res.status).toBe(200);
    const text = res.body.toString('latin1');
    expect(text).toContain('rack.json');
    expect(text).toContain('"manualFile": "manuals/manual-');
    expect(text).not.toContain('PRIVATE-UPLOAD');
    expect(res.body.includes(PDF_BYTES)).toBe(true);
  });
});

describe('building a rack: the paired computer', () => {
  it('fetches, acknowledges and reports; the browser sees every item', async () => {
    const device = await pair();
    const { body: batch } = await confirm(device);
    // The rack changes afterwards; what was confirmed does not.
    await t.db.models.RackModule.destroy({ where: { module_id: osc.id } });
    const work = (await device.call('get', '/work')).body;
    expect(work.account.username).toBe('alice');
    expect(work.waiting).toHaveLength(1);
    const { manifest, attachments } = work.waiting[0];
    expect(manifest).toMatchObject({ version: 1, submissionId: SUBMISSION, maxProviderRequests: 80 });
    expect(manifest.items).toHaveLength(2);
    expect(manifest.items[0]).toMatchObject({ quantity: 2, moduleId: String(filter.id) });
    const file = await device.call('get', `/batches/${SUBMISSION}/attachments/${attachments[0].manualId}`).buffer();
    expect(sha256Buffer(file.body)).toBe(attachments[0].sha256);

    expect((await device.call('post', `/batches/${SUBMISSION}/receipt`, {})).status).toBe(200);
    // The answer was lost, so it comes again.
    expect((await device.call('post', `/batches/${SUBMISSION}/receipt`, {})).body.commands).toEqual([]);
    expect((await device.call('get', '/work')).body.waiting).toEqual([]);

    const report = (revision, state) => ({
      epoch: 'e', revision, state, counts: { finishedModules: 2, evil: 'x' },
      items: [{ itemId: manifest.items[0].itemId, state: 'completed', resultName: 'Dual Filter', secret: 'x' }],
    });
    await device.call('post', `/batches/${SUBMISSION}/status`, report(5, 'running'));
    expect((await device.call('post', `/batches/${SUBMISSION}/status`, report(4, 'queued'))).body.stale).toBe(true);
    const seen = (await browser('get', `/api/roboto/batches/${batch.id}`)).body;
    expect(seen.state).toBe('running');
    expect(seen.items).toHaveLength(2);
    expect(seen.items[0]).toMatchObject({ preset: 'Dual Filter', state: 'completed', quantity: 2 });
    expect(seen.items[1].state).toBe('queued');
    expect(seen.counts).toEqual({ finishedModules: 2 });
    expect(JSON.stringify(seen)).not.toContain('secret');
  });

  it('never gets notes, questions, unselected uploads or their names', async () => {
    const device = await pair();
    const note = await t.db.models.Note.create({ user_id: alice, title: 'PRIVATE-NOTE', body: 'PRIVATE-NOTE' });
    await t.db.models.NoteModule.create({ note_id: note.id, module_id: osc.id });
    await confirm(device);
    const work = JSON.stringify((await device.call('get', '/work')).body);
    for (const secret of ['PRIVATE', 'SECRET', 'my scan', `manual-${ownManual}`]) expect(work).not.toContain(secret);
    expect((await device.call('get', `/batches/${SUBMISSION}/attachments/manual-${ownManual}`)).status).toBe(404);
    // Once chosen it does go, under a neutral name.
    await confirm(device, { submission_id: `${SUBMISSION}-2`, items: [{ module_id: osc.id, manual_id: ownManual }] });
    const { waiting } = (await device.call('get', '/work')).body;
    expect(waiting[1].attachments).toHaveLength(2);
    expect(JSON.stringify(waiting)).not.toContain('SECRET');
  });

  it('is told to cancel what was withdrawn while it was fetching', async () => {
    const device = await pair();
    const { body: batch } = await confirm(device);
    expect((await browser('post', `/api/roboto/batches/${batch.id}/cancel`)).body.status).toBe('cancelled');
    expect((await device.call('get', '/work')).body.waiting).toEqual([]);
    const receipt = (await device.call('post', `/batches/${SUBMISSION}/receipt`, {})).body;
    expect(receipt.commands).toMatchObject([{ operation: 'cancelBatch' }]);
    const again = (await device.call('post', `/batches/${SUBMISSION}/receipt`, {})).body;
    expect(again.commands).toEqual(receipt.commands);
    await device.call('post', `/batches/${SUBMISSION}/status`, {
      epoch: 'e', revision: 1, state: 'cancelled', items: [], done: [{ requestId: receipt.commands[0].requestId }],
    });
    expect((await device.call('get', '/work')).body.commands).toEqual([]);
    expect((await browser('get', `/api/roboto/batches/${batch.id}`)).body).toMatchObject({ state: 'cancelled', finished: true });
  });

  it('gets retries for failed items only, once', async () => {
    const device = await pair();
    const { body: batch } = await confirm(device);
    const [good, bad] = batch.items.map((i) => i.item_id);
    const retry = (ids, cookie) => browser('post', `/api/roboto/batches/${batch.id}/retry`, { item_ids: ids }, cookie);
    expect((await retry([bad])).status).toBe(409);
    await device.call('post', `/batches/${SUBMISSION}/receipt`, {});
    await device.call('post', `/batches/${SUBMISSION}/status`, {
      epoch: 'e', revision: 1, state: 'partially_completed',
      items: [{ itemId: good, state: 'completed' }, { itemId: bad, state: 'failed', error: { code: 'x', message: 'No.' } }],
    });
    expect((await retry([good])).status).toBe(409);
    expect((await retry(['nope'])).status).toBe(400);
    expect((await retry([bad], t.adminCookie)).status).toBe(404);
    expect((await retry([bad])).status).toBe(200);
    await retry([bad]);
    const { commands } = (await device.call('get', '/work')).body;
    expect(commands[0].commands).toMatchObject([{ operation: 'retryItems', itemIds: [bad] }]);
  });

  it('keeps users and their computers apart', async () => {
    const mine = await pair();
    const other = await pair();
    const bobs = await pair(bob);
    const scope = await pair(alice, 'oscilloscope');
    const { body: batch } = await confirm(mine);
    for (const device of [other, bobs]) {
      expect((await device.call('get', '/work')).body.waiting).toEqual([]);
      for (const path of ['receipt', 'status', 'reject']) {
        expect((await device.call('post', `/batches/${SUBMISSION}/${path}`, { epoch: 'e', revision: 1 })).status).toBe(404);
      }
    }
    expect((await scope.call('get', '/work')).status).toBe(403);
    expect((await request(t.app).get('/api/roboto/device/work')).status).toBe(401);
    // A login is not a device, nor a device a login.
    expect((await browser('get', '/api/roboto/device/work')).status).toBe(401);
    expect((await browser('get', `/api/roboto/batches/${batch.id}`, undefined, t.adminCookie)).status).toBe(404);
    expect((await browser('post', `/api/roboto/batches/${batch.id}/cancel`, undefined, t.adminCookie)).status).toBe(404);
  });

  it('stops working once it is unpaired', async () => {
    const device = await pair();
    const { body: batch } = await confirm(device);
    await browser('delete', `/api/devices/${device.id}`);
    expect((await browser('get', `/api/roboto/batches/${batch.id}`)).body).toMatchObject({ finished: true, device: { revoked: true } });
    expect((await device.call('get', '/work')).status).toBe(401);
    expect((await confirm(device, { submission_id: `${SUBMISSION}-2` })).status).toBe(400);
  });

  it('does not deliver what has expired or is no longer the user\'s', async () => {
    const device = await pair();
    const { body: old } = await confirm(device);
    await t.db.models.RobotoBatch.update({ expires_at: new Date(Date.now() - 1) }, { where: { id: old.id } });
    expect((await device.call('get', '/work')).body.waiting).toEqual([]);
    expect((await browser('get', `/api/roboto/batches/${old.id}`)).body.status).toBe('expired');
    expect(WAITING_TTL_MS).toBeGreaterThan(0);

    const { body: batch } = await confirm(device, { submission_id: `${SUBMISSION}-2` });
    await t.db.models.Rack.update({ user_id: bob }, { where: { id: rackId } });
    expect((await device.call('get', '/work')).body.waiting).toEqual([]);
    const seen = (await browser('get', `/api/roboto/batches/${batch.id}`)).body;
    expect(seen.status).toBe('rejected');
    expect(seen.error).toContain('rack');
  });

  it('can refuse a batch with a reason', async () => {
    const device = await pair();
    const { body: batch } = await confirm(device);
    await device.call('post', `/batches/${SUBMISSION}/reject`, { message: 'Too much.' });
    expect((await browser('get', `/api/roboto/batches/${batch.id}`)).body).toMatchObject({ status: 'rejected', error: 'Too much.', finished: true });
  });

  it('pairs through the device grant, approved by a logged-in user', async () => {
    const asked = (await request(t.app).post('/api/oauth/device_authorization').send({ client_id: 'robotoservice', device_name: 'Studio PC' })).body;
    expect(asked.scope).toBe('roboto-builds');
    const poll = () =>
      request(t.app).post('/api/oauth/token').send({
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code', client_id: 'robotoservice', device_code: asked.device_code,
      });
    expect((await poll()).body.error).toBe('authorization_pending');
    await browser('post', `/api/devices/authorizations/${asked.user_code}/approve`, {});
    const token = (await poll()).body.access_token;
    const work = await request(t.app).get('/api/roboto/device/work').set('Authorization', `Bearer ${token}`);
    expect(work.body.account.id).toBe(alice);
    expect((await browser('get', `/api/racks/${rackId}/build`)).body.devices).toMatchObject([{ name: 'Studio PC' }]);
  });
});

describe('building a rack: whose it is', () => {
  const share = (type, id, ownerId, userId) =>
    t.db.models.Share.create({ resource_type: type, resource_id: id, owner_id: ownerId, user_id: userId });

  it('is the owner\'s alone, however widely the rack is shared', async () => {
    const device = await pair(bob);
    await share('rack', rackId, alice, bob);
    await share('rack', rackId, alice, null);
    // Bob can read it, and that is all.
    expect((await browser('get', `/api/racks/${rackId}`, undefined, t.adminCookie)).status).toBe(200);
    expect((await browser('get', `/api/racks/${rackId}/build`, undefined, t.adminCookie)).status).toBe(404);
    const body = { ...choices(), device_id: device.id, submission_id: SUBMISSION };
    for (const path of ['', '/preview', '/manifest']) {
      expect((await browser('post', `/api/racks/${rackId}/build${path}`, body, t.adminCookie)).status).toBe(404);
    }
    expect(await t.db.models.RobotoBatch.count()).toBe(0);
  });

  it('does not pass on a document somebody else shared', async () => {
    const theirs = await t.db.models.Manual.create({
      module_id: osc.id, user_id: bob, hash: sha256Buffer(OWN_PDF), name: 'bobs scan', source: 'upload',
    });
    await share('document', theirs.id, bob, alice);
    const options = (await browser('get', `/api/racks/${rackId}/build`)).body;
    expect(options.modules[1].manuals.map((m) => m.id)).toEqual([ownManual]);
    const item = { module_id: osc.id, manual_id: theirs.id };
    expect((await browser('post', `/api/racks/${rackId}/build/preview`, { items: [item] })).status).toBe(400);
  });

  it('does not hand over an upload that has changed hands since', async () => {
    const device = await pair();
    const { body: batch } = await confirm(device, { items: [{ module_id: osc.id, manual_id: ownManual }] });
    await t.db.models.Manual.update({ user_id: bob }, { where: { id: ownManual } });
    expect((await device.call('get', `/batches/${SUBMISSION}/attachments/manual-${ownManual}`)).status).toBe(404);
    expect((await device.call('get', '/work')).body.waiting).toEqual([]);
    expect((await browser('get', `/api/roboto/batches/${batch.id}`)).body.status).toBe('rejected');
  });

  it('withdraws what is waiting when the rack is deleted', async () => {
    const device = await pair();
    const { body: batch } = await confirm(device);
    expect((await browser('delete', `/api/racks/${rackId}`)).status).toBe(200);
    expect((await device.call('get', '/work')).body.waiting).toEqual([]);
    expect((await browser('get', `/api/roboto/batches/${batch.id}`)).body).toMatchObject({
      status: 'cancelled', error: expect.stringContaining('no longer yours'),
    });
    // It had been fetched just before: it is told not to go on.
    const { commands } = (await device.call('post', `/batches/${SUBMISSION}/receipt`, {})).body;
    expect(commands).toMatchObject([{ operation: 'cancelBatch' }]);
  });

  it('cancels at the receipt what is no longer the user\'s', async () => {
    const device = await pair();
    await confirm(device);
    await t.db.models.Rack.update({ user_id: bob }, { where: { id: rackId } });
    const { commands } = (await device.call('post', `/batches/${SUBMISSION}/receipt`, {})).body;
    expect(commands).toMatchObject([{ operation: 'cancelBatch' }]);
  });

  it('stays behind when the system is transferred, and is not built for the old owner', async () => {
    const device = await pair();
    const system = (await browser('post', '/api/systems', { name: 'studio' })).body;
    await browser('put', `/api/racks/${rackId}/system`, { system_id: system.id });
    const { body: going } = await confirm(device);
    const [good, bad] = going.items.map((i) => i.item_id);
    await device.call('post', `/batches/${SUBMISSION}/receipt`, {});
    await device.call('post', `/batches/${SUBMISSION}/status`, {
      epoch: 'e', revision: 1, state: 'partially_completed',
      items: [{ itemId: good, state: 'completed' }, { itemId: bad, state: 'failed' }],
    });
    const retry = () => browser('post', `/api/roboto/batches/${going.id}/retry`, { item_ids: [bad] });
    expect((await retry()).body.pending_commands).toEqual(['retryItems']);
    const { body: waiting } = await confirm(device, { submission_id: `${SUBMISSION}-2` });

    const moved = await browser('post', `/api/systems/${system.id}/transfer`, { user_id: bob }, t.adminCookie);
    expect(moved.status).toBe(200);
    expect((await device.call('get', '/work')).body).toMatchObject({ waiting: [], commands: [] });
    expect((await browser('get', `/api/roboto/batches/${waiting.id}`)).body.status).toBe('cancelled');
    expect((await retry()).status).toBe(409);
    // The new owner has the rack, not what the old one had built from it.
    expect((await browser('get', '/api/roboto/batches', undefined, t.adminCookie)).body).toEqual([]);
    expect((await browser('get', `/api/roboto/batches/${going.id}`, undefined, t.adminCookie)).status).toBe(404);
    expect((await browser('get', `/api/racks/${rackId}/build`, undefined, t.adminCookie)).status).toBe(200);
  });

  it('goes with the account', async () => {
    const device = await pair();
    const { body: batch } = await confirm(device);
    await device.call('post', `/batches/${SUBMISSION}/receipt`, {});
    await browser('post', `/api/roboto/batches/${batch.id}/cancel`);
    expect(await t.db.models.RobotoCommand.count()).toBe(1);
    expect((await browser('delete', `/api/users/${alice}`, undefined, t.adminCookie)).status).toBe(200);
    expect(await t.db.models.RobotoBatch.count()).toBe(0);
    expect(await t.db.models.RobotoCommand.count()).toBe(0);
    expect((await device.call('get', '/work')).status).toBe(401);
  });
});

describe('building a rack: the rules every route follows', () => {
  it('refuses a locked account on both halves', async () => {
    const device = await pair();
    await confirm(device);
    await browser('put', `/api/users/${alice}/lock`, { locked: true }, t.adminCookie);
    expect((await device.call('get', '/work')).status).toBe(401);
    expect((await browser('get', '/api/roboto/batches')).status).toBe(401);
    expect((await browser('get', `/api/racks/${rackId}/build`)).status).toBe(401);
    // Unlocking does not bring the credential back.
    await browser('put', `/api/users/${alice}/lock`, { locked: false }, t.adminCookie);
    expect((await device.call('get', '/work')).status).toBe(401);
  });

  it('ends the link with a password reset, and waits for the new password', async () => {
    const device = await pair();
    await browser('post', `/api/users/${alice}/password`, { password: 'another-password' }, t.adminCookie);
    expect((await device.call('get', '/work')).status).toBe(401);
    const cookie = await login(t.app, 'alice', 'another-password');
    for (const path of ['/api/roboto/batches', `/api/racks/${rackId}/build`]) {
      expect((await browser('get', path, undefined, cookie)).body.code).toBe('password_change_required');
    }
  });

  it('refuses a confirmation another site makes the browser send', async () => {
    const device = await pair();
    const res = await request(t.app)
      .post(`/api/racks/${rackId}/build`)
      .set('Cookie', t.aliceCookie)
      .set('Sec-Fetch-Site', 'cross-site')
      .send({ ...choices(), device_id: device.id, submission_id: SUBMISSION });
    expect(res.status).toBe(403);
    expect(await t.db.models.RobotoBatch.count()).toBe(0);
  });

  it('counts the program\'s requests against the API\'s ceiling', async () => {
    const device = await pair();
    const app = createApp(t.db, { manualsDir: t.manualsDir, rateLimit: { api: { limit: 2 } } });
    const work = () =>
      request(app).get('/api/roboto/device/work').set('Authorization', `Bearer ${device.accessToken}`);
    expect([(await work()).status, (await work()).status, (await work()).status]).toEqual([200, 200, 429]);
  });

  it('keeps answers and manuals out of caches, and manuals from being a page', async () => {
    const device = await pair();
    await confirm(device);
    const work = await device.call('get', '/work');
    expect(work.headers['cache-control']).toBe('no-store');
    const { manualId } = work.body.waiting[0].attachments[0];
    const file = await device.call('get', `/batches/${SUBMISSION}/attachments/${manualId}`);
    expect(file.status).toBe(200);
    expect(file.headers).toMatchObject({
      'content-type': 'application/pdf',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-length': String(PDF_BYTES.length),
    });
    expect(file.headers['content-security-policy']).toContain("default-src 'none'");
    // Asked for again, because the answer was lost: it is not a one-time link.
    expect((await device.call('get', `/batches/${SUBMISSION}/attachments/${manualId}`)).status).toBe(200);
    await device.call('post', `/batches/${SUBMISSION}/receipt`, {});
    expect((await device.call('get', `/batches/${SUBMISSION}/attachments/${manualId}`)).status).toBe(404);
  });

  it('builds what the preview showed, or asks for another preview', async () => {
    const device = await pair();
    const { digest } = (await browser('post', `/api/racks/${rackId}/build/preview`, choices())).body;
    const added = await insertModule(t.db, alice, { name: 'Added since', manual_hash: PDF_HASH });
    const refused = await confirm(device, { digest });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain('Preview it again');
    await t.db.models.RackModule.destroy({ where: { module_id: added.id } });
    expect((await confirm(device, { digest })).status).toBe(201);
  });

  it('makes one batch of confirmations that race', async () => {
    const device = await pair();
    const answers = await Promise.all([1, 2, 3].map(() => confirm(device)));
    expect(new Set(answers.map((r) => r.body.id)).size).toBe(1);
    expect(answers.every((r) => [200, 201].includes(r.status))).toBe(true);
    expect(await t.db.models.RobotoBatch.count()).toBe(1);
  });

  it('does not take more manuals than can be fetched under the ceiling', async () => {
    const { Module, Manual, RackModule } = t.db.models;
    for (let n = 0; n < MAX_MANUALS; n += 1) {
      const module = await Module.create({ manufacturer: 'Z', name: `Module ${n}` });
      await Manual.create({ module_id: module.id, user_id: null, hash: PDF_HASH, source: 'found' });
      await RackModule.create({ rack_id: rackId, module_id: module.id, quantity: 1 });
    }
    const res = await browser('post', `/api/racks/${rackId}/build/preview`, choices());
    expect(res.status).toBe(400);
    expect(res.body.error).toContain(`${MAX_MANUALS} manuals`);
  }, 30000);
});

describe('migration 058', () => {
  it('goes back, taking the client and its credentials along', async () => {
    const db = await createTestDb();
    const user = await createUser(db, { username: 'carol' });
    await issueDeviceToken(db, { userId: user.id, clientId: 'robotoservice', name: 'PC', scopes: 'roboto-builds' });
    await issueDeviceToken(db, { userId: user.id, clientId: 'cvosc', name: 'Scope', scopes: 'oscilloscope' });
    expect(await rollback(db, { to: '057_document_links' })).toEqual(['061_preset_notes', '060_preset_deliveries', '059_module_presets', '058_roboto_builds']);
    await expect(db.query('SELECT * FROM roboto_batches')).rejects.toThrow();
    expect((await db.models.OAuthClient.findAll()).map((c) => c.client_id)).toEqual(['cvosc']);
    expect((await db.models.DeviceToken.findAll()).map((d) => d.client_id)).toEqual(['cvosc']);
  });
});
