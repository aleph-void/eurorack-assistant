// How much HP a rack — and a system, which is its racks added up — has, and
// how much of it is spoken for. Two different questions hide in "used":
//
//   capacity_hp   the rows' rails added up (the Organize rack page's rows)
//   placed_hp     the HP of the module copies standing in those rows
//   free_hp       capacity less placed: what is left on the rails (negative
//                 when a row is over-full, which a supplied panel can make)
//   inventory_hp  the HP of every copy the rack holds, placed or not
//   unplaced_hp   inventory less placed: copies still waiting for a row
//   unknown_hp    copies with no HP stated, which none of the sums can count
//
// A rack nobody has organized has no rows, so its capacity is 0 and only the
// inventory says how big it is.

const hpOf = (value) => {
  const hp = Number(value);
  return Number.isFinite(hp) && hp > 0 ? hp : 0;
};

// Sums are of REAL columns, so 0.1 + 0.2 must not reach the page as
// 0.30000000000000004.
const tidy = (n) => Math.round(n * 100) / 100;

export const emptyHp = () => ({
  capacity_hp: 0,
  placed_hp: 0,
  free_hp: 0,
  inventory_hp: 0,
  unplaced_hp: 0,
  unknown_hp: 0,
});

// `rows`: [{ hp, modules: [{ hp }] }] — the rack's rows with the copies in
// them. `inventory`: [{ hp, quantity }] — one entry per module of the rack.
export function hpSummary(rows = [], inventory = []) {
  const capacity = rows.reduce((sum, row) => sum + hpOf(row.hp), 0);
  const placed = rows.reduce(
    (sum, row) => sum + (row.modules || []).reduce((s, module) => s + hpOf(module.hp), 0),
    0
  );
  let stock = 0;
  let unknown = 0;
  for (const item of inventory) {
    const quantity = Math.max(0, Number(item.quantity) || 0);
    const hp = hpOf(item.hp);
    if (hp) stock += hp * quantity;
    else unknown += quantity;
  }
  return {
    capacity_hp: tidy(capacity),
    placed_hp: tidy(placed),
    free_hp: tidy(capacity - placed),
    inventory_hp: tidy(stock),
    unplaced_hp: tidy(Math.max(0, stock - placed)),
    unknown_hp: unknown,
  };
}

// A system's HP: its racks' summaries added up.
export function combineHp(summaries) {
  const total = emptyHp();
  for (const hp of summaries) {
    if (!hp) continue;
    for (const key of Object.keys(total)) total[key] += hp[key] ?? 0;
  }
  for (const key of Object.keys(total)) total[key] = tidy(total[key]);
  return total;
}

// Summaries for a set of racks, off four flat queries rather than a rack's
// whole detail each — the rack and system LISTS want this and nothing else.
export async function rackHpTotals(db, rackIds) {
  const { RackRow, RackRowModule, RackModule, Module } = db.models;
  const ids = [...new Set(rackIds.map(Number).filter(Number.isInteger))];
  if (ids.length === 0) return new Map();
  const [rows, mappings] = await Promise.all([
    RackRow.findAll({ where: { rack_id: ids }, attributes: ['id', 'rack_id', 'hp'] }),
    RackModule.findAll({
      where: { rack_id: ids },
      attributes: ['rack_id', 'module_id', 'quantity'],
    }),
  ]);
  const moduleIds = [...new Set(mappings.map((m) => m.module_id))];
  const [placements, modules] = await Promise.all([
    rows.length
      ? RackRowModule.findAll({
          where: { row_id: rows.map((row) => row.id) },
          attributes: ['row_id', 'module_id'],
        })
      : [],
    moduleIds.length ? Module.findAll({ where: { id: moduleIds }, attributes: ['id', 'hp'] }) : [],
  ]);
  const hpById = new Map(modules.map((module) => [module.id, module.hp]));
  return new Map(
    ids.map((id) => {
      const rackRows = rows
        .filter((row) => row.rack_id === id)
        .map((row) => ({
          hp: row.hp,
          modules: placements
            .filter((p) => p.row_id === row.id)
            .map((p) => ({ hp: hpById.get(p.module_id) })),
        }));
      const inventory = mappings
        .filter((m) => m.rack_id === id && hpById.has(m.module_id))
        .map((m) => ({ hp: hpById.get(m.module_id), quantity: m.quantity }));
      return [id, hpSummary(rackRows, inventory)];
    })
  );
}
