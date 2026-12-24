// One-time links to a document: random, good for ten minutes, opened without
// a session, and opened once.

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import request from 'supertest';
import { createTestApp, insertModule, PDF_BYTES } from './helpers.js';
import { createDocumentLink, findDocumentLink } from '../src/services/documentLinks.js';

async function withDocument() {
  const fixture = await createTestApp();
  const { app, db, aliceCookie } = fixture;
  const { rows } = await db.query("SELECT id FROM users WHERE username = 'alice'");
  fixture.aliceId = rows[0].id;
  const module = await insertModule(db, fixture.aliceId);
  const upload = await request(app)
    .post(`/api/modules/${module.id}/manuals`)
    .set('Cookie', aliceCookie)
    // A name no header can carry: it must not break the download.
    .send({ name: 'notes ✓', filename: 'nötes ✓.pdf', data_base64: PDF_BYTES.toString('base64') });
  expect(upload.status).toBe(201);
  fixture.document = upload.body;
  fixture.makeLink = async (cookie = aliceCookie) =>
    request(app).post(`/api/manuals/${upload.body.hash}/link`).set('Cookie', cookie);
  return fixture;
}

describe('one-time document links', () => {
  it('opens the document once, with no session', async () => {
    const { app, db, makeLink } = await withDocument();
    const made = await makeLink();
    expect(made.status).toBe(201);
    expect(made.headers['cache-control']).toBe('no-store');
    expect(made.body.path).toMatch(/^\/api\/manuals\/once\/[0-9a-f]{64}$/);
    const life = new Date(made.body.expires_at).getTime() - Date.now();
    expect(life).toBeGreaterThan(9 * 60 * 1000);
    expect(life).toBeLessThanOrEqual(10 * 60 * 1000);

    // The table never holds the token itself.
    const token = made.body.path.split('/').pop();
    const [row] = await db.models.DocumentLink.findAll();
    expect(row.token_hash).not.toBe(token);

    // A HEAD (a link checker) does not spend it.
    expect((await request(app).head(made.body.path)).status).toBe(200);

    const opened = await request(app).get(made.body.path);
    expect(opened.status).toBe(200);
    expect(opened.headers['content-type']).toBe('application/pdf');
    expect(opened.headers['cache-control']).toBe('no-store');
    expect(Buffer.compare(opened.body, PDF_BYTES)).toBe(0);

    expect((await request(app).get(made.body.path)).status).toBe(404);
  });

  it('serves exactly one of several requests racing on a link', async () => {
    const { app, makeLink } = await withDocument();
    const { path } = (await makeLink()).body;
    const answers = await Promise.all([1, 2, 3, 4].map(() => request(app).get(path)));
    expect(answers.map((r) => r.status).sort()).toEqual([200, 404, 404, 404]);
  });

  it('gives a different link every time', async () => {
    const { makeLink } = await withDocument();
    expect((await makeLink()).body.path).not.toBe((await makeLink()).body.path);
  });

  it('stops working after ten minutes, and expired links are swept', async () => {
    const { app, db, aliceId, document } = await withDocument();
    const start = Date.now();
    const args = { manualId: document.id, userId: aliceId };
    const { token } = await createDocumentLink(db, { ...args, now: start });
    const minute = 60 * 1000;
    expect(await findDocumentLink(db, token, { now: start + 9 * minute })).not.toBe(null);
    expect(await findDocumentLink(db, token, { now: start + 10 * minute })).toBe(null);

    const old = await createDocumentLink(db, { ...args, now: start - 11 * minute });
    expect((await request(app).get(`/api/manuals/once/${old.token}`)).status).toBe(404);
    await createDocumentLink(db, args);
    expect(await db.models.DocumentLink.count()).toBe(2);
  });

  it('is only made by someone who may read the document', async () => {
    const { app, adminCookie, document, makeLink } = await withDocument();
    expect((await makeLink(adminCookie)).status).toBe(404);
    expect((await request(app).post(`/api/manuals/${document.hash}/link`)).status).toBe(401);
  });

  it('closes when its maker can no longer read the document', async () => {
    const { app, db, aliceId, aliceCookie, adminCookie, document, makeLink } = await withDocument();
    const share = (body) =>
      request(app).put(`/api/shares/document/${document.id}`).set('Cookie', aliceCookie).send(body);
    expect((await share({ everyone: true })).status).toBe(200);
    const theirs = (await makeLink(adminCookie)).body.path;
    await share({ everyone: false, user_ids: [] });
    expect((await request(app).get(theirs)).status).toBe(404);

    const own = (await makeLink()).body.path;
    await db.models.User.update({ locked_at: new Date() }, { where: { id: aliceId } });
    expect((await request(app).get(own)).status).toBe(404);
  });

  it('is not spent when the file is missing', async () => {
    const { app, db, manualsDir, document, makeLink } = await withDocument();
    const { path } = (await makeLink()).body;
    fs.rmSync(`${manualsDir}/${document.hash}.pdf`);
    expect((await request(app).get(path)).status).toBe(404);
    expect(await db.models.DocumentLink.count()).toBe(1);
  });

  it('answers 404 to anything that is not a token', async () => {
    const { app } = await withDocument();
    expect((await request(app).get('/api/manuals/once/nope')).status).toBe(404);
    expect((await request(app).get(`/api/manuals/once/${'0'.repeat(64)}`)).status).toBe(404);
  });
});
