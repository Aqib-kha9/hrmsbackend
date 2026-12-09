const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/database');

const SalaryChangeRequest = sequelize.define('SalaryChangeRequest', {
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
  },
  employee_id: {
    type: DataTypes.INTEGER,
    allowNull: false,
    references: { model: 'employees', key: 'id' },
  },
  current_structure_id: {
    type: DataTypes.INTEGER,
    allowNull: true,
  },
  change_type: {
    type: DataTypes.ENUM('ctc_revision', 'component_adjustment', 'statutory_update', 'promotion', 'correction'),
    defaultValue: 'ctc_revision',
    allowNull: false,
  },
  reason: {
    type: DataTypes.TEXT,
    allowNull: false,
    comment: 'Mandatory reason for salary/component modification',
  },
  effective_from: {
    type: DataTypes.DATEONLY,
    allowNull: false,
  },
  current_snapshot: {
    type: DataTypes.JSON,
    allowNull: true,
  },
  proposed_payload: {
    type: DataTypes.JSON,
    allowNull: false,
  },
  compliance_status: {
    type: DataTypes.JSON,
    allowNull: true,
  },
  status: {
    type: DataTypes.ENUM('pending_approval', 'approved', 'rejected', 'cancelled'),
    defaultValue: 'pending_approval',
    allowNull: false,
  },
  requested_by: {
    type: DataTypes.INTEGER,
    allowNull: false,
    references: { model: 'employees', key: 'id' },
  },
  requested_at: {
    type: DataTypes.DATE,
    allowNull: false,
    defaultValue: DataTypes.NOW,
  },
  approved_by: {
    type: DataTypes.INTEGER,
    allowNull: true,
    references: { model: 'employees', key: 'id' },
  },
  approved_at: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  management_remarks: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  rejection_reason: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
}, {
  tableName: 'salary_change_requests',
  timestamps: true,
  indexes: [
    { fields: ['employee_id'] },
    { fields: ['status'] },
    { fields: ['requested_by'] },
  ],
});

module.exports = SalaryChangeRequest;
