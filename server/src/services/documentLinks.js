// One-time links to a document: made by a signed-in user, opened by anyone
// holding the address, once, within ten minutes (migration 057).
//
// The address IS the credential, so it is 256 random bits, stored only as a
// hash, and spent by DELETING its row: of two requests racing on one link,
// one deletes a row and is served, the other deletes none and is not.

import crypto from 'node:crypto';
import { Op } from 'sequelize';

export const DOCUMENT_LINK_TTL_MS = 10 * 60 * 1000;
const TOKEN_BYTES = 32;
const TOKEN_RE = /^[0-9a-f]{64}$/;

const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

// The caller has already established that the user may read the document.
// Returns the token itself, which exists nowhere else.
export async function createDocumentLink(db, { manualId, userId, now = Date.now() }) {
  const { DocumentLink } = db.models;
  await DocumentLink.destroy({ where: { expires_at: { [Op.lte]: new Date(now) } } });
  const token = crypto.randomBytes(TOKEN_BYTES).toString('hex');
  const expiresAt = new Date(now + DOCUMENT_LINK_TTL_MS);
  await DocumentLink.create({
    manual_id: manualId,
    user_id: userId,
    token_hash: hashToken(token),
    expires_at: expiresAt,
  });
  return { token, expires_at: expiresAt };
}

// The link behind a token while it is still good, NOT yet spent — or null,
// one answer for unknown, used and expired alike.
export async function findDocumentLink(db, token, { now = Date.now() } = {}) {
  if (!TOKEN_RE.test(String(token))) return null;
  const link = await db.models.DocumentLink.findOne({ where: { token_hash: hashToken(token) } });
  if (!link || new Date(link.expires_at).getTime() <= now) return null;
  return link;
}

// Spends a link. True for exactly one caller, however many ask at once.
export async function spendDocumentLink(db, link) {
  return (await db.models.DocumentLink.destroy({ where: { id: link.id } })) === 1;
}
