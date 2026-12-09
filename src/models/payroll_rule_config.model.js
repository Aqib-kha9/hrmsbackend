const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/database');

const PayrollRuleConfig = sequelize.define('PayrollRuleConfig', {
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
  },
  version: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 1,
  },
  name: {
    type: DataTypes.STRING(150),
    allowNull: false,
    defaultValue: 'Master Enterprise Statutory Policy',
  },
  status: {
    type: DataTypes.ENUM('draft', 'pending_approval', 'active', 'rejected', 'archived'),
    allowNull: false,
    defaultValue: 'active',
  },
  effective_from: {
    type: DataTypes.DATEONLY,
    allowNull: false,
  },

  // ── Core Wage & HRA Rules ──
  basic_pct: {
    type: DataTypes.DECIMAL(5, 4),
    allowNull: false,
    defaultValue: 0.5000,
    comment: 'Standard Basic Salary % of Total CTC (Wage Code minimum 50%)',
  },
  hra_metro_pct: {
    type: DataTypes.DECIMAL(5, 4),
    allowNull: false,
    defaultValue: 0.5000,
    comment: 'Metro city HRA % of Basic Salary',
  },
  hra_non_metro_pct: {
    type: DataTypes.DECIMAL(5, 4),
    allowNull: false,
    defaultValue: 0.4000,
    comment: 'Non-Metro city HRA % of Basic Salary',
  },
  enforce_min_wage_floor: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: true,
  },
  default_work_days: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 26,
  },

  // ── Provident Fund (PF) Rules ──
  pf_enabled_default: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: true,
  },
  pf_employee_rate: {
    type: DataTypes.DECIMAL(5, 4),
    allowNull: false,
    defaultValue: 0.1200,
  },
  pf_employer_rate: {
    type: DataTypes.DECIMAL(5, 4),
    allowNull: false,
    defaultValue: 0.1300,
    comment: '12% EPF + 1% Admin/EDLI',
  },
  pf_wage_ceiling: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: false,
    defaultValue: 15000.00,
  },
  pf_enforce_ceiling_default: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: true,
  },

  // ── ESIC Rules ──
  esic_enabled_default: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: true,
  },
  esic_employee_rate: {
    type: DataTypes.DECIMAL(5, 4),
    allowNull: false,
    defaultValue: 0.0075,
  },
  esic_employer_rate: {
    type: DataTypes.DECIMAL(5, 4),
    allowNull: false,
    defaultValue: 0.0325,
  },
  esic_wage_ceiling: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: false,
    defaultValue: 21000.00,
  },
  esic_calc_base_default: {
    type: DataTypes.ENUM('Basic', 'Gross'),
    allowNull: false,
    defaultValue: 'Gross',
  },

  // ── Gratuity & Bonus Rules ──
  gratuity_enabled_default: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: true,
  },
  gratuity_rate: {
    type: DataTypes.DECIMAL(5, 4),
    allowNull: false,
    defaultValue: 0.0481,
  },
  bonus_enabled_default: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: true,
  },
  bonus_rate: {
    type: DataTypes.DECIMAL(5, 4),
    allowNull: false,
    defaultValue: 0.0833,
  },
  bonus_wage_ceiling: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: false,
    defaultValue: 21000.00,
  },

  // ── Professional Tax (PT) Default ──
  pt_enabled_default: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: true,
  },

  // ── Conditional CTC Bracket Rules ──
  ctc_brackets: {
    type: DataTypes.JSON,
    allowNull: true,
    comment: 'Conditional rules evaluated by Monthly CTC / Gross range',
  },

  // ── Governance & Approval Audit ──
  change_reason: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  impact_summary: {
    type: DataTypes.JSON,
    allowNull: true,
    comment: 'Pre-computed impact snapshot across active synced employees',
  },
  created_by: {
    type: DataTypes.INTEGER,
    allowNull: true,
    references: { model: 'employees', key: 'id' },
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
  approval_remarks: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  rejected_by: {
    type: DataTypes.INTEGER,
    allowNull: true,
    references: { model: 'employees', key: 'id' },
  },
  rejection_reason: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
}, {
  tableName: 'payroll_rule_configs',
  indexes: [
    { fields: ['status'] },
    { fields: ['version'] },
    { fields: ['effective_from'] },
  ],
});

module.exports = PayrollRuleConfig;
