// A rack turned into software modules by a program on the user's computer.
//
// RobotoService builds software versions of modules for VCV Rack. It runs on
// the user's own machine, links itself through the same device authorization
// grant as the oscilloscope (migration 013) and from then on only ever asks:
// it fetches the batches the user confirmed over outbound HTTPS and reports
// back how they are going, so nothing here ever connects to that machine and
// no port is opened on it. See docs/roboto-builds.md.
//
// A BATCH is one confirmation. Its manifest is a snapshot taken at that
// moment and never edited: what is built, and paid for, is what was approved,
// whatever happens to the rack afterwards. `rack_id` is a soft reference for
// the same reason — but handing the batch over still requires that the user
// owns that rack. It hangs off the credential it was confirmed for, so a
// computer that is unlinked takes its batches with it when the dead token is
// pruned.
//
// A COMMAND is what the user asks of a batch that has already been fetched —
// cancel the rest, build the failed ones again. There is no line to that
// computer to say it on, so it is kept until the program says it is done.

export const description = 'racks confirmed for building by a linked RobotoService';

export async function up({ sql }) {
  await sql`
INSERT INTO oauth_clients (client_id, name, scopes)
VALUES ('robotoservice', 'RobotoService (rack builds)', 'roboto-builds');

CREATE TABLE roboto_batches (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- The linked computer it is for, and the only one it is ever handed to.
  device_token_id INTEGER NOT NULL REFERENCES device_tokens(id) ON DELETE CASCADE,
  rack_id INTEGER NOT NULL,
  rack_name TEXT NOT NULL,
  -- Chosen by the browser per confirmation, so a double click or a request
  -- sent again after a lost answer cannot queue the same batch twice.
  submission_id TEXT NOT NULL UNIQUE,
  -- JSON, as it is handed over.
  manifest TEXT NOT NULL,
  -- waiting -> delivered, or waiting -> cancelled | expired | rejected.
  status TEXT NOT NULL DEFAULT 'waiting',
  error TEXT,
  -- JSON: the state, counts and items last reported. Reports can arrive out
  -- of order after an outage; the revision within an epoch says which is newer.
  progress TEXT,
  progress_epoch TEXT,
  progress_revision BIGINT NOT NULL DEFAULT 0,
  delivered_at TIMESTAMPTZ,
  -- A batch nobody fetched by then is not built any more.
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX roboto_batches_user_idx ON roboto_batches (user_id);
CREATE INDEX roboto_batches_device_idx ON roboto_batches (device_token_id);
CREATE INDEX roboto_batches_rack_idx ON roboto_batches (rack_id);

CREATE TABLE roboto_commands (
  id SERIAL PRIMARY KEY,
  batch_id INTEGER NOT NULL REFERENCES roboto_batches(id) ON DELETE CASCADE,
  -- What the program tells repeats of one command apart from a new one by.
  request_id TEXT NOT NULL UNIQUE,
  -- cancelBatch | retryItems
  operation TEXT NOT NULL,
  -- JSON array of item ids; NULL for the whole batch.
  item_ids TEXT,
  done_at TIMESTAMPTZ,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX roboto_commands_batch_idx ON roboto_commands (batch_id);
`;
}

export async function down({ sql, dropTable }) {
  await dropTable('roboto_commands', 'roboto_batches');
  // The credentials issued to the client are no use without it.
  await sql`
DELETE FROM device_tokens WHERE client_id = 'robotoservice';
DELETE FROM device_authorizations WHERE client_id = 'robotoservice';
DELETE FROM oauth_clients WHERE client_id = 'robotoservice';
`;
}
