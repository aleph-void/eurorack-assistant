// Racks confirmed for building by a linked RobotoService (migration 058).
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

  return { RobotoBatch, RobotoCommand };
}
