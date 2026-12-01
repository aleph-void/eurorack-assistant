// Serializer shapes for racks: the rack record itself and its physical row
// layout. Both the /api/racks routes and the /api/systems routes hand racks
// back, and a rack must look the same on either.

import { loadPanels } from './panelJson.js';
import { rackFootprint } from './racks.js';
import { emptyHp, hpSummary } from './rackHp.js';

export const rackJson = (rack, moduleCount, hp = emptyHp()) => ({
  id: rack.id,
  name: rack.name,
  module_count: moduleCount,
  // The rails' HP against what stands on them (services/rackHp.js).
  hp,
  // Which system the rack belongs to, and where it stands on that system's
  // floor plan. Null system_id is a rack on its own.
  system_id: rack.system_id ?? null,
  system_x: rack.system_x ?? 0,
  system_y: rack.system_y ?? 0,
  system_position: rack.system_position ?? 0,
  created_at: rack.created_at,
  updated_at: rack.updated_at,
});

// The rack's rows with the module copies placed in them. `mappings` are the
// rack's rack_modules rows with their Module included; `panels` the front
// panel pictures, already loaded, so a page of racks costs one lookup rather
// than one per rack.
export async function layoutJson(db, rack, mappings, panels = new Map()) {
  const { RackRow, RackRowModule } = db.models;
  const rows = await RackRow.findAll({
    where: { rack_id: rack.id },
    order: [
      ['position', 'ASC'],
      ['id', 'ASC'],
    ],
  });
  const placements = rows.length
    ? await RackRowModule.findAll({
        where: { row_id: rows.map((row) => row.id) },
        order: [
          ['position', 'ASC'],
          ['id', 'ASC'],
        ],
      })
    : [];
  const modules = new Map(
    mappings.filter((mapping) => mapping.Module).map((mapping) => [mapping.module_id, mapping.Module])
  );
  return rows.map((row) => ({
    id: row.id,
    unit: row.unit,
    hp: row.hp,
    position: row.position,
    modules: placements
      .filter((placement) => placement.row_id === row.id)
      .map((placement) => {
        const module = modules.get(placement.module_id);
        return module
          ? {
              id: placement.id,
              module_id: module.id,
              manufacturer: module.manufacturer,
              name: module.name,
              hp: module.hp,
              panel: panels.get(module.id) ?? null,
              position: placement.position,
            }
          : null;
      })
      .filter(Boolean),
  }));
}

// Where sound leaves a rack or a system: each marked MODULE, in the order
// they were marked, with the jacks of it that are in use — none at all is
// the module as a whole. A system's rows also name the rack the module stands
// in. A module or jack re-analyzed away is gone with it (the foreign keys
// cascade), so everything here exists.
async function outputsJson(db, Output, Jack, where) {
  const { Rack, Module, ModuleComponent } = db.models;
  const rows = await Output.findAll({
    where,
    include: [
      ...(Output.rawAttributes.system_id ? [{ model: Rack, attributes: ['id', 'name'] }] : []),
      { model: Module, attributes: ['id', 'manufacturer', 'name'] },
      {
        model: Jack,
        include: [{ model: ModuleComponent, attributes: ['id', 'name', 'type', 'port_kind'] }],
      },
    ],
    order: [
      ['position', 'ASC'],
      ['id', 'ASC'],
    ],
  });
  const jacksOf = (r) => r[`${Jack.name}s`] ?? [];
  return rows
    .filter((r) => r.Module)
    .map((r) => ({
      id: r.id,
      rack_id: r.rack_id,
      ...(r.Rack ? { rack_name: r.Rack.name } : {}),
      module_id: r.module_id,
      manufacturer: r.Module.manufacturer,
      module_name: r.Module.name,
      position: r.position,
      jacks: jacksOf(r)
        .filter((j) => j.ModuleComponent)
        .sort((a, b) => a.position - b.position || a.id - b.id)
        .map((j) => ({
          component_id: j.component_id,
          component_name: j.ModuleComponent.name,
          component_type: j.ModuleComponent.type,
          port_kind: j.ModuleComponent.port_kind ?? null,
        })),
    }));
}

export const rackOutputsJson = (db, rackId) =>
  outputsJson(db, db.models.RackOutput, db.models.RackOutputJack, { rack_id: rackId });

export const systemOutputsJson = (db, systemId) =>
  outputsJson(db, db.models.SystemOutput, db.models.SystemOutputJack, { system_id: systemId });

// One rack, whole: the record, its module inventory and its rows. Used by the
// rack detail route and by the system view, which draws every rack it holds.
export async function rackDetailJson(db, rack, { panels = null } = {}) {
  const { RackModule, Module } = db.models;
  const mappings = await RackModule.findAll({
    where: { rack_id: rack.id },
    include: Module,
    order: [
      [Module, 'manufacturer', 'ASC'],
      [Module, 'name', 'ASC'],
    ],
  });
  // The organizer and the floor plan draw a panel's markers and never say
  // what a marker does, so the prose stays in the database.
  const loaded =
    panels ??
    (await loadPanels(db, mappings.map((mapping) => mapping.module_id), { describe: false }));
  const rows = await layoutJson(db, rack, mappings, loaded);
  const hp = hpSummary(
    rows,
    mappings.filter((rm) => rm.Module).map((rm) => ({ hp: rm.Module.hp, quantity: rm.quantity }))
  );
  return {
    ...rackJson(rack, mappings.length, hp),
    // How much floor the rack takes on a system plan. Sent with the rack so
    // the plan places boxes from the same geometry the server validates
    // placements with, rather than deriving its own from the rows.
    ...rackFootprint(rows),
    modules: mappings
      .filter((rm) => rm.Module)
      .map((rm) => ({
        id: rm.Module.id,
        manufacturer: rm.Module.manufacturer,
        name: rm.Module.name,
        hp: rm.Module.hp,
        panel: loaded.get(rm.Module.id) ?? null,
        summary: rm.Module.summary,
        quantity: rm.quantity,
      })),
    rows,
    // Where sound leaves this rack (migration 047).
    outputs: await rackOutputsJson(db, rack.id),
  };
}
