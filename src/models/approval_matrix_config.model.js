const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/database');

const ApprovalMatrixConfig = sequelize.define('ApprovalMatrixConfig', {
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
  },
  module: {
    type: DataTypes.ENUM('leave', 'expense'),
    allowNull: false,
  },
  name: {
    type: DataTypes.STRING(120),
    allowNull: false,
  },
  department: {
    type: DataTypes.STRING(80),
    allowNull: true,
    comment: 'NULL or ALL applies to all departments',
  },
  min_amount: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: true,
  },
  max_amount: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: true,
  },
  min_days: {
    type: DataTypes.DECIMAL(5, 1),
    allowNull: true,
  },
  max_days: {
    type: DataTypes.DECIMAL(5, 1),
    allowNull: true,
  },
  steps: {
    type: DataTypes.JSON,
    allowNull: false,
    comment: 'Ordered levels [{ level, label, approver_type, role_name, employee_id }]',
  },
  priority: {
    type: DataTypes.INTEGER,
    defaultValue: 10,
  },
  is_active: {
    type: DataTypes.BOOLEAN,
    defaultValue: true,
  },
}, {
  tableName: 'approval_matrix_configs',
  timestamps: true,
  indexes: [
    { fields: ['module'] },
    { fields: ['is_active'] },
  ],
});

module.exports = ApprovalMatrixConfig;
