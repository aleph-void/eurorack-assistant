// Notes on a kept preset.
//
// A preset is a file with a name, and the name is all that said what it was:
// which of the three attempts at the filter this one is, what was asked for
// when it was built, what is still wrong with it. A note is a line of that,
// and a preset takes as many as it needs, each with the day it was written.
//
// A note has no owner of its own: it is the preset's, and so belongs to
// whoever the preset belongs to, and goes where it goes — deleted with it,
// and handed over with it when a system is transferred.

export const description = 'notes on a kept RobotoRack preset';

export async function up({ sql }) {
  await sql`
CREATE TABLE preset_notes (
  id SERIAL PRIMARY KEY,
  preset_id INTEGER NOT NULL REFERENCES module_presets(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX preset_notes_preset_idx ON preset_notes (preset_id);
`;
}

export async function down({ dropTable }) {
  await dropTable('preset_notes');
}
