// The presets a linked RobotoService built for a module, kept here.
//
// RobotoService (migration 058) turns the modules of a rack into software
// modules for VCV Rack. What it makes is a PRESET: one file, the text Rack's
// "Import preset" reads. Until now the only copy was on the computer that
// built it. A user can now ask that computer for the presets it built for one
// module, and they are kept here: listed on the module's page, downloaded from
// any browser, and deleted when they are not wanted.
//
// A REQUEST is that question on its way. There is no line to the user's
// computer to ask it on — the program only ever asks — so the row waits until
// the program fetches it with its other work, sends the presets one by one and
// says that it is done. It hangs off the credential it was asked of, like a
// batch, and is pruned with it.
//
// A PRESET is private to the user, like a note or a firmware entry: the module
// record is shared, what your computer built from it is yours. The file is
// text of a few hundred kilobytes, so it is kept in the row rather than in a
// data directory of its own; the list never reads that column. The same file
// arriving twice — a request made again, an answer that got lost and was sent
// again — is one row: (user, module, sha256) is unique.

export const description = 'presets a linked RobotoService built for a module, and the requests for them';

export async function up({ sql }) {
  await sql`
CREATE TABLE roboto_preset_requests (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- The linked computer that was asked, and the only one that may answer.
  device_token_id INTEGER NOT NULL REFERENCES device_tokens(id) ON DELETE CASCADE,
  module_id INTEGER NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
  -- As they were when it was asked, for the list to show.
  module_manufacturer TEXT NOT NULL,
  module_name TEXT NOT NULL,
  -- What the program names the request by.
  request_id TEXT NOT NULL UNIQUE,
  -- waiting -> done | failed | cancelled | expired.
  status TEXT NOT NULL DEFAULT 'waiting',
  error TEXT,
  -- Presets taken in for this request, counting ones already kept.
  received INTEGER NOT NULL DEFAULT 0,
  -- JSON: [{ name, message }] — presets the program could not hand over.
  skipped TEXT,
  answered_at TIMESTAMPTZ,
  -- A request nobody fetched by then is dropped.
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX roboto_preset_requests_user_idx ON roboto_preset_requests (user_id, module_id);
CREATE INDEX roboto_preset_requests_device_idx ON roboto_preset_requests (device_token_id);

CREATE TABLE module_presets (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  module_id INTEGER NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  -- The file as it was exported: what "Import preset" reads.
  content TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  -- The computer it came from, by the name it had then. The link itself may
  -- be long gone.
  device_name TEXT,
  -- The request that last brought it in (soft: requests are pruned). It is
  -- how a request counts what it got without counting a repeat twice.
  request_id INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX module_presets_file_idx ON module_presets (user_id, module_id, sha256);
CREATE INDEX module_presets_module_idx ON module_presets (module_id);
`;
}

export async function down({ dropTable }) {
  await dropTable('module_presets', 'roboto_preset_requests');
}
