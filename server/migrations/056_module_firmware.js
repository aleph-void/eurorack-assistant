// The firmware a module is running, and the firmware it ran before.
//
// A digital module is two things: the hardware on the rails and the program
// on its chip, and the second changes under the first. A Plaits on 1.0 and
// one on 1.2 have different models behind the same knob; a Disting's
// algorithm list is whatever its last update put there. "Which version is
// this one on?" is the first thing a manual's errata, a forum thread or a
// question about odd behaviour turns on — and nothing here held it.
//
// It is a fact about the USER'S module, not the module record: a module row
// is shared by everyone who racked one, and two people with the same Plaits
// are rarely on the same update. So a firmware row is private per user, like
// a note or a link, and hangs off the module it was flashed onto.
//
// It is a HISTORY, not a column. Each update the user records is a row of
// its own — the version, the day it was installed (the user's to say, since
// an update done last spring is recorded today), and a note about what
// changed — and the module's CURRENT firmware is simply the newest of them.
// Nothing is overwritten when a new version goes on, so the page can show
// every version the module has been on and when; `created_at` is when the
// row was written here, which is the date the version was added.

export const description = 'firmware versions installed on a user\'s modules, with their history';

export async function up({ sql }) {
  await sql`
CREATE TABLE module_firmware (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  module_id INTEGER NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
  version TEXT NOT NULL,
  -- The day the version went onto the module. Defaults to the day it was
  -- recorded; the newest one is what the module is running now.
  installed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Read one user's history of one module, newest first; that is the only way
-- it is read.
CREATE INDEX module_firmware_module_user_idx ON module_firmware (module_id, user_id);
CREATE INDEX module_firmware_user_idx ON module_firmware (user_id);
`;
}

export async function down({ dropTable }) {
  await dropTable('module_firmware');
}
