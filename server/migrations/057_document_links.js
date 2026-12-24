// A link to one document that works once, for ten minutes, with no session.
//
// A manual is read behind a login, which is right until it has to be opened
// somewhere that is not logged in: the phone on the bench, a friend's laptop,
// a tool that takes an address. The "Copy link" button beside a document asks
// for one of these: a random token whose HASH is stored here (never the token
// itself — the table is no use to anyone who reads it), the document it opens
// and who asked for it. Opening it deletes the row, which is what makes it
// work once; `expires_at` is what makes an unopened one stop working.
//
// Both references cascade: a document removed, or an account gone, takes the
// links it left lying around with it.

export const description = 'one-time links to a document, readable without a session';

export async function up({ sql }) {
  await sql`
CREATE TABLE document_links (
  id SERIAL PRIMARY KEY,
  manual_id INTEGER NOT NULL REFERENCES manuals(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX document_links_manual_idx ON document_links (manual_id);
CREATE INDEX document_links_user_idx ON document_links (user_id);
-- Expired rows are swept every time a link is made.
CREATE INDEX document_links_expires_idx ON document_links (expires_at);
`;
}

export async function down({ dropTable }) {
  await dropTable('document_links');
}
