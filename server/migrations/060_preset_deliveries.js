// A kept preset on its way to a linked RobotoService.
//
// Migration 059 keeps the presets a user's computer built. This is the other
// direction: the user picks presets here and a linked computer, and
// RobotoService puts them into the RobotoRack library there, where every
// RobotoRack module in VCV Rack lists them. It is how a preset built on one
// computer reaches another, and how one deleted over there comes back.
//
// A DELIVERY is one preset for one computer. As with everything else about
// that program, nothing here connects to it: the row waits until the program
// asks for its work, fetches the file and says what became of it. It hangs
// off the preset (deleting the preset withdraws it) and off the credential it
// was sent to (pruned with it).

export const description = 'kept presets on their way to a linked RobotoService';

export async function up({ sql }) {
  await sql`
CREATE TABLE roboto_preset_deliveries (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_token_id INTEGER NOT NULL REFERENCES device_tokens(id) ON DELETE CASCADE,
  preset_id INTEGER NOT NULL REFERENCES module_presets(id) ON DELETE CASCADE,
  -- What the program names the delivery by.
  delivery_id TEXT NOT NULL UNIQUE,
  -- waiting -> delivered | failed | cancelled | expired.
  status TEXT NOT NULL DEFAULT 'waiting',
  error TEXT,
  -- The name it has in the library over there: a taken name gets a number.
  result_name TEXT,
  delivered_at TIMESTAMPTZ,
  -- A delivery nobody fetched by then is dropped.
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX roboto_preset_deliveries_user_idx ON roboto_preset_deliveries (user_id);
CREATE INDEX roboto_preset_deliveries_device_idx ON roboto_preset_deliveries (device_token_id);
CREATE INDEX roboto_preset_deliveries_preset_idx ON roboto_preset_deliveries (preset_id);
`;
}

export async function down({ dropTable }) {
  await dropTable('roboto_preset_deliveries');
}
