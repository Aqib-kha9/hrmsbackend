const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/database');

const ApprovalActionLog = sequelize.define('ApprovalActionLog', {
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
  },
  module: {
    type: DataTypes.ENUM('leave', 'expense'),
    allowNull: false,
  },
  entity_id: {
    type: DataTypes.INTEGER,
    allowNull: false,
  },
  level: {
    type: DataTypes.INTEGER,
    allowNull: false,
  },
  level_label: {
    type: DataTypes.STRING(120),
    allowNull: true,
  },
  approver_id: {
    type: DataTypes.INTEGER,
    allowNull: false,
    references: { model: 'employees', key: 'id' },
  },
  action: {
    type: DataTypes.ENUM('approved', 'rejected'),
    allowNull: false,
  },
  remarks: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  acted_at: {
    type: DataTypes.DATE,
    allowNull: false,
    defaultValue: DataTypes.NOW,
  },
}, {
  tableName: 'approval_action_logs',
  timestamps: true,
  indexes: [
    { fields: ['module', 'entity_id'] },
    { fields: ['approver_id'] },
  ],
});

module.exports = ApprovalActionLog;
