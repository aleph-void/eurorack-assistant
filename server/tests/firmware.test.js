import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createTestApp, createUser, fakeBackend, insertModule, login } from './helpers.js';
import { answerQuestion } from '../src/services/ask.js';
import { firmwareSummary, parseInstallDate, readFirmware } from '../src/services/moduleFirmware.js';

async function fixture() {
  const app = await createTestApp();
  const alice = await app.db.models.User.findOne({ where: { username: 'alice' } });
  const module = await insertModule(app.db, alice.id, { manufacturer: 'Mutable', name: 'Plaits' });
  return { ...app, alice, module };
}

const post = (f, body, cookie = f.aliceCookie) =>
  request(f.app).post(`/api/modules/${f.module.id}/firmware`).set('Cookie', cookie).send(body);

describe('firmware fields', () => {
  const now = new Date('2026-06-15T12:00:00Z');

  it('reads a day as midnight UTC of that day', () => {
    expect(parseInstallDate('2025-03-04', now).date.toISOString()).toBe('2025-03-04T00:00:00.000Z');
    expect(parseInstallDate('2025-03-04T18:30:00Z', now).date.toISOString()).toBe(
      '2025-03-04T00:00:00.000Z'
    );
  });

  it('refuses what is not a day, and a day still to come', () => {
    expect(parseInstallDate('soon', now).error).toBeTruthy();
    expect(parseInstallDate('2025-02-30', now).error).toBeTruthy();
    expect(parseInstallDate('2026-07-01', now).error).toMatch(/future/);
    // Tomorrow is today somewhere.
    expect(parseInstallDate('2026-06-16', now).date).toBeTruthy();
  });

  it('needs a version on a create and takes today for a missing day', () => {
    expect(readFirmware({ version: '  ' }, { now }).error).toMatch(/version/);
    expect(readFirmware({ version: 'x'.repeat(101) }, { now }).error).toBeTruthy();
    const { values } = readFirmware({ version: ' 1.2 ', notes: '  ' }, { now });
    expect(values).toEqual({
      version: '1.2',
      installed_at: new Date('2026-06-15T00:00:00Z'),
      notes: null,
    });
  });

  it('leaves omitted fields alone on an edit', () => {
    expect(readFirmware({ notes: 'fixed the bug' }, { partial: true, now }).values).toEqual({
      notes: 'fixed the bug',
    });
  });
});

describe('/api/modules/:id/firmware', () => {
  it('keeps every version, newest first, and serves it on the module', async () => {
    const f = await fixture();
    const first = await post(f, { version: '1.0', installed_on: '2024-01-10', notes: 'as shipped' });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ version: '1.0', installed_on: '2024-01-10', notes: 'as shipped' });
    expect(first.body.created_at).toBeTruthy();
    await post(f, { version: '1.2', installed_on: '2025-05-02' });
    // Recorded today but installed earlier: the install day orders it.
    await post(f, { version: '1.1', installed_on: '2024-09-01' });

    const list = await request(f.app)
      .get(`/api/modules/${f.module.id}/firmware`)
      .set('Cookie', f.aliceCookie);
    expect(list.body.map((r) => r.version)).toEqual(['1.2', '1.1', '1.0']);

    const detail = await request(f.app).get(`/api/modules/${f.module.id}`).set('Cookie', f.aliceCookie);
    expect(detail.body.firmware.map((r) => r.version)).toEqual(['1.2', '1.1', '1.0']);
  });

  it('corrects and removes an entry', async () => {
    const f = await fixture();
    const created = (await post(f, { version: '1.O', installed_on: '2024-01-10' })).body;
    const fixed = await request(f.app)
      .put(`/api/modules/${f.module.id}/firmware/${created.id}`)
      .set('Cookie', f.aliceCookie)
      .send({ version: '1.0' });
    expect(fixed.status).toBe(200);
    expect(fixed.body).toMatchObject({ version: '1.0', installed_on: '2024-01-10' });

    const bad = await request(f.app)
      .put(`/api/modules/${f.module.id}/firmware/${created.id}`)
      .set('Cookie', f.aliceCookie)
      .send({ installed_on: 'whenever' });
    expect(bad.status).toBe(400);

    const gone = await request(f.app)
      .delete(`/api/modules/${f.module.id}/firmware/${created.id}`)
      .set('Cookie', f.aliceCookie);
    expect(gone.status).toBe(200);
    expect(await f.db.models.ModuleFirmware.count()).toBe(0);
  });

  it('refuses an entry with no version', async () => {
    const f = await fixture();
    expect((await post(f, { installed_on: '2024-01-10' })).status).toBe(400);
  });

  // The module record is shared; the firmware on it is the user's own.
  it('is private to the user who recorded it', async () => {
    const f = await fixture();
    const bob = await createUser(f.db, { username: 'bob' });
    const bobCookie = await login(f.app, 'bob');
    const alices = (await post(f, { version: '1.2' })).body;

    // Bob has not racked it: the module is not his to see.
    expect((await post(f, { version: '9' }, bobCookie)).status).toBe(404);

    // Racked, he sees his own history only, and cannot touch Alice's.
    const rack = await f.db.models.Rack.create({ user_id: bob.id, name: 'bob case' });
    await f.db.models.RackModule.create({ rack_id: rack.id, module_id: f.module.id, quantity: 1 });
    const detail = await request(f.app).get(`/api/modules/${f.module.id}`).set('Cookie', bobCookie);
    expect(detail.body.firmware).toEqual([]);
    const edit = await request(f.app)
      .put(`/api/modules/${f.module.id}/firmware/${alices.id}`)
      .set('Cookie', bobCookie)
      .send({ version: 'hacked' });
    expect(edit.status).toBe(404);
    const del = await request(f.app)
      .delete(`/api/modules/${f.module.id}/firmware/${alices.id}`)
      .set('Cookie', bobCookie);
    expect(del.status).toBe(404);
  });
});

describe('firmware in a question', () => {
  it('summarises the current version and the history', () => {
    const modules = [
      { id: 1, manufacturer: 'Mutable', name: 'Plaits' },
      { id: 2, manufacturer: 'Make Noise', name: 'Maths' },
    ];
    const byModule = new Map([
      [
        1,
        [
          { version: '1.2', installed_on: '2025-05-02' },
          { version: '1.0', installed_on: '2024-01-10' },
        ],
      ],
    ]);
    expect(firmwareSummary(modules, byModule)).toEqual([
      '- Mutable Plaits: firmware 1.2 (installed 2025-05-02); previously 1.0 (2024-01-10)',
    ]);
  });

  it('tells the model which firmware the asker is running', async () => {
    const f = await fixture();
    await post(f, { version: '1.2', installed_on: '2025-05-02' });
    const question = await f.db.models.Question.create({
      user_id: f.alice.id,
      prompt: 'what does the timbre knob do on the chord model?',
      status: 'pending',
    });
    await f.db.models.QuestionModule.create({ question_id: question.id, module_id: f.module.id });
    const backend = fakeBackend({ answerWithDocuments: 'it inverts the chord' });
    await answerQuestion(f.db, backend, question, f.manualsDir);
    const [prompt] = backend.calls.answerWithDocuments[0];
    expect(prompt).toContain('Mutable Plaits: firmware 1.2 (installed 2025-05-02)');
  });
});
