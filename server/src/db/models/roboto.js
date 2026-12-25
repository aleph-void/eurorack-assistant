// Racks confirmed for building by a linked RobotoService (migration 058), and
// the presets it built, asked for and kept here (migration 059) or sent back
// to it (migration 060).
//
// One of the domain groups composed by db/models.js, which is the only thing
// that calls this. `define` is that file's sequelize.define wrapper; the
// models are returned rather than exported, so every group is defined against
// one sequelize instance.

import { DataTypes } from 'sequelize';
import { id } from './columns.js';

export function defineRobotoModels(define) {
  // One confirmation: the manifest snapshot, whether it was fetched, and what
  // was last reported about it. rack_id is a soft reference.
  const RobotoBatch = define(
    'RobotoBatch',
    {
      id,
      user_id: { type: DataTypes.INTEGER, allowNull: false },
      device_token_id: { type: DataTypes.INTEGER, allowNull: false },
      rack_id: { type: DataTypes.INTEGER, allowNull: false },
      rack_name: { type: DataTypes.TEXT, allowNull: false },
      submission_id: { type: DataTypes.TEXT, allowNull: false, unique: true },
      manifest: { type: DataTypes.TEXT, allowNull: false },
      status: { type: DataTypes.TEXT, allowNull: false, defaultValue: 'waiting' },
      error: { type: DataTypes.TEXT },
      progress: { type: DataTypes.TEXT },
      progress_epoch: { type: DataTypes.TEXT },
      progress_revision: { type: DataTypes.BIGINT, allowNull: false, defaultValue: 0 },
      delivered_at: { type: DataTypes.DATE },
      expires_at: { type: DataTypes.DATE, allowNull: false },
    },
    { tableName: 'roboto_batches', createdAt: 'created_at', updatedAt: 'updated_at' }
  );

  // A cancel or retry on its way to the program that has the batch.
  const RobotoCommand = define(
    'RobotoCommand',
    {
      id,
      batch_id: { type: DataTypes.INTEGER, allowNull: false },
      request_id: { type: DataTypes.TEXT, allowNull: false, unique: true },
      operation: { type: DataTypes.TEXT, allowNull: false },
      item_ids: { type: DataTypes.TEXT },
      done_at: { type: DataTypes.DATE },
      error: { type: DataTypes.TEXT },
    },
    { tableName: 'roboto_commands', createdAt: 'created_at', updatedAt: false }
  );

  // The presets of one module asked of a linked computer (migration 059).
  const RobotoPresetRequest = define(
    'RobotoPresetRequest',
    {
      id,
      user_id: { type: DataTypes.INTEGER, allowNull: false },
      device_token_id: { type: DataTypes.INTEGER, allowNull: false },
      module_id: { type: DataTypes.INTEGER, allowNull: false },
      module_manufacturer: { type: DataTypes.TEXT, allowNull: false },
      module_name: { type: DataTypes.TEXT, allowNull: false },
      request_id: { type: DataTypes.TEXT, allowNull: false, unique: true },
      status: { type: DataTypes.TEXT, allowNull: false, defaultValue: 'waiting' },
      error: { type: DataTypes.TEXT },
      received: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      skipped: { type: DataTypes.TEXT },
      answered_at: { type: DataTypes.DATE },
      expires_at: { type: DataTypes.DATE, allowNull: false },
    },
    { tableName: 'roboto_preset_requests', createdAt: 'created_at', updatedAt: 'updated_at' }
  );

  // A preset kept here: the exported file, private to its user.
  const ModulePreset = define(
    'ModulePreset',
    {
      id,
      user_id: { type: DataTypes.INTEGER, allowNull: false },
      module_id: { type: DataTypes.INTEGER, allowNull: false },
      name: { type: DataTypes.TEXT, allowNull: false },
      content: { type: DataTypes.TEXT, allowNull: false },
      sha256: { type: DataTypes.TEXT, allowNull: false },
      bytes: { type: DataTypes.INTEGER, allowNull: false },
      device_name: { type: DataTypes.TEXT },
      request_id: { type: DataTypes.INTEGER },
    },
    { tableName: 'module_presets', createdAt: 'created_at', updatedAt: 'updated_at' }
  );

  // A kept preset on its way to a linked computer (migration 060).
  const RobotoPresetDelivery = define(
    'RobotoPresetDelivery',
    {
      id,
      user_id: { type: DataTypes.INTEGER, allowNull: false },
      device_token_id: { type: DataTypes.INTEGER, allowNull: false },
      preset_id: { type: DataTypes.INTEGER, allowNull: false },
      delivery_id: { type: DataTypes.TEXT, allowNull: false, unique: true },
      status: { type: DataTypes.TEXT, allowNull: false, defaultValue: 'waiting' },
      error: { type: DataTypes.TEXT },
      result_name: { type: DataTypes.TEXT },
      delivered_at: { type: DataTypes.DATE },
      expires_at: { type: DataTypes.DATE, allowNull: false },
    },
    { tableName: 'roboto_preset_deliveries', createdAt: 'created_at', updatedAt: 'updated_at' }
  );

  // A note on a kept preset (migration 061). The preset's, so its owner's.
  const PresetNote = define(
    'PresetNote',
    {
      id,
      preset_id: { type: DataTypes.INTEGER, allowNull: false },
      body: { type: DataTypes.TEXT, allowNull: false },
    },
    { tableName: 'preset_notes', createdAt: 'created_at', updatedAt: 'updated_at' }
  );

  return { RobotoBatch, RobotoCommand, RobotoPresetRequest, ModulePreset, RobotoPresetDelivery, PresetNote };
}
