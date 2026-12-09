const Joi = require('joi');

const loginSchema = Joi.object({
  email: Joi.string().email().required().messages({
    'string.email': 'Please provide a valid email address',
    'any.required': 'Email is required',
  }),
  password: Joi.string().min(6).required().messages({
    'string.min': 'Password must be at least 6 characters',
    'any.required': 'Password is required',
  }),
});

const registerSchema = Joi.object({
  // ── Core identity (required except emp_code which backend auto-generates if omitted) ──
  emp_code: Joi.string().max(20).optional().allow('', null),
  name: Joi.string().max(100).required(),
  email: Joi.string().email().max(150).required(),
  phone: Joi.string().max(20).optional().allow(null, ''),
  password: Joi.string().min(6).required(),
  designation: Joi.string().max(80).optional().allow(null, ''),
  department: Joi.string().max(80).optional().allow(null, ''),
  role: Joi.string().max(50).default('employee'),
  date_of_joining: Joi.date().optional().allow(null, ''),
  date_of_birth: Joi.date().optional().allow(null, ''),
  gender: Joi.string().valid('male', 'female', 'other').optional().allow(null, ''),
  marital_status: Joi.string().valid('married', 'unmarried', 'other').optional().allow(null, ''),
  father_or_husband_name: Joi.string().max(150).optional().allow(null, ''),
  blood_group: Joi.string().max(10).optional().allow(null, ''),
  hr_manager: Joi.string().max(100).optional().allow(null, ''),
  address: Joi.string().optional().allow(null, ''),
  office_id: Joi.number().integer().optional().allow(null, ''),
  company_id: Joi.number().integer().optional().allow(null, ''),

  // ── Shift & Weekly-off configuration ──
  shift_start_time: Joi.string()
    .pattern(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/)
    .optional().allow(null, '')
    .messages({
      'string.pattern.base': 'Shift start time must be in HH:MM or HH:MM:SS format',
    }),
  shift_end_time: Joi.string()
    .pattern(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/)
    .optional().allow(null, '')
    .messages({
      'string.pattern.base': 'Shift end time must be in HH:MM or HH:MM:SS format',
    }),
  is_rotational_shift: Joi.boolean().optional(),
  rotational_weekly_off: Joi.boolean().optional(),
  weekly_off_type: Joi.string().valid('fixed', 'rotational').optional().allow(null, ''),
  weekly_off_days: Joi.array().items(Joi.alternatives().try(Joi.string(), Joi.number())).optional().allow(null),
  half_day_late_minutes: Joi.number().integer().min(1).max(480).default(60).optional().allow(null, ''),

  // ── Salary configuration (defers omitted values to Active Global PayrollRuleConfig) ──
  structure_mode: Joi.string().valid('standard', 'manual').optional().allow(null, ''),
  sync_with_global_rules: Joi.boolean().optional().allow(null),
  calculation_basis: Joi.string().valid('CTC', 'Gross', 'Net Take Home').optional().allow(null, ''),
  state: Joi.string().max(100).optional().allow(null, ''),
  wages_category: Joi.string().max(50).optional().allow(null, ''),
  minimum_wage: Joi.number().min(0).optional().allow(null, ''),
  is_metro: Joi.boolean().optional().allow(null),
  basic_pct: Joi.number().min(0).max(1).optional().allow(null, ''),
  hra_pct: Joi.number().min(0).max(1).optional().allow(null, ''),
  fixed_gross: Joi.number().min(0).optional().allow(null, ''),
  basic_salary: Joi.number().min(0).optional().allow(null, ''),
  hra: Joi.number().min(0).optional().allow(null, ''),
  other_allowance: Joi.number().min(0).optional().allow(null, ''),
  hra_applicable: Joi.boolean().optional().allow(null),
  pf_applicable: Joi.boolean().optional().allow(null),
  pf_ceiling: Joi.boolean().optional().allow(null),
  pf_wage_limit: Joi.number().min(0).optional().allow(null, ''),
  // PF & ESIC contribution modes + rates (Phase 8)
  pf_contribution_mode: Joi.string().valid('none', 'employee_only', 'employer_only', 'shared').default('shared'),
  pf_employee_rate: Joi.number().min(0).max(1).optional().allow(null, ''),
  pf_employer_rate: Joi.number().min(0).max(1).optional().allow(null, ''),
  esic_applicable: Joi.boolean().optional().allow(null),
  esic_calc_base: Joi.string().valid('Basic', 'Gross').optional().allow(null, ''),
  esic_wage_limit: Joi.number().min(0).optional().allow(null, ''),
  esic_contribution_mode: Joi.string().valid('none', 'employee_only', 'employer_only', 'shared').default('shared'),
  esic_employee_rate: Joi.number().min(0).max(1).optional().allow(null, ''),
  esic_employer_rate: Joi.number().min(0).max(1).optional().allow(null, ''),
  gratuity_applicable: Joi.boolean().optional().allow(null),
  gratuity_pct: Joi.number().min(0).max(1).optional().allow(null, ''),
  bonus_applicable: Joi.boolean().optional().allow(null),
  bonus_pct: Joi.number().min(0).max(1).optional().allow(null, ''),
  pt_applicable: Joi.boolean().optional().allow(null),
  tds_monthly: Joi.number().min(0).optional().allow(null, ''),
  lwf_monthly: Joi.number().min(0).optional().allow(null, ''),
  loan_emi_monthly: Joi.number().min(0).optional().allow(null, ''),
  other_deductions_monthly: Joi.number().min(0).optional().allow(null, ''),
  current_take_home: Joi.number().min(0).optional().allow(null, ''),
  effective_work_days: Joi.number().integer().min(1).max(31).optional().allow(null, ''),
  document_urls: Joi.array().items(Joi.any()).optional().allow(null),

  // ── Bank details ──
  payment_mode: Joi.string().max(50).optional().allow(null, ''),
  bank_name: Joi.string().max(100).optional().allow(null, ''),
  bank_account_number: Joi.string().max(30).optional().allow(null, ''),
  ifsc_code: Joi.string().max(50).optional().allow(null, ''),

  // ── Statutory identifiers ──
  pan_number: Joi.string().max(10).optional().allow(null, ''),
  aadhaar_number: Joi.string().max(20).optional().allow(null, ''),
  pf_number: Joi.string().max(30).optional().allow(null, ''),
  pf_employment_date: Joi.date().optional().allow(null, ''),
  esic_number: Joi.string().max(50).optional().allow(null, ''),
  lic_details: Joi.string().max(200).optional().allow(null, ''),
  uan: Joi.string()
    .pattern(/^\d{12}$/)
    .optional()
    .allow(null, '')
    .messages({
      'string.pattern.base': 'UAN must be exactly 12 digits (e.g. 101234567890)',
    }),

  // ── Location / Company ──
  location: Joi.string().max(150).optional().allow(null, ''),
  company_name: Joi.string().max(200).optional().allow(null, ''),

  // ── Emergency contact ──
  emergency_contact_name: Joi.string().max(100).optional().allow(null, ''),
  emergency_contact_phone: Joi.string().max(20).optional().allow(null, ''),
  emergency_contact_relation: Joi.string().max(50).optional().allow(null, ''),

  // ── Salary structure extras (flat allowances) ──
  special_allowance: Joi.number().min(0).optional().allow(null, ''),
  conveyance: Joi.number().min(0).optional().allow(null, ''),
  medical_allowance: Joi.number().min(0).optional().allow(null, ''),
  performance_allowance: Joi.number().min(0).optional().allow(null, ''),
  annual_ctc: Joi.number().min(0).optional().allow(null, ''),

  // ── Offer letter toggle ──
  send_offer_letter: Joi.boolean().default(false),
});

const salaryStructureSchema = Joi.object({
  structure_mode: Joi.string().valid('standard', 'manual').optional().allow(null, ''),
  sync_with_global_rules: Joi.boolean().optional().allow(null),
  calculation_basis: Joi.string().valid('CTC', 'Gross', 'Net Take Home').optional().allow(null, ''),
  amount: Joi.number().min(0).optional().allow(null, ''),
  isMonthly: Joi.boolean().optional().allow(null),
  state: Joi.string().max(100).optional().allow(null, ''),
  wages_category: Joi.string().max(50).optional().allow(null, ''),
  minimum_wage: Joi.number().min(0).optional().allow(null, ''),
  is_metro: Joi.boolean().optional().allow(null),
  basic_pct: Joi.number().min(0).max(1).optional().allow(null, ''),
  hra_pct: Joi.number().min(0).max(1).optional().allow(null, ''),
  fixed_gross: Joi.number().min(0).optional().allow(null, ''),
  basic_salary: Joi.number().min(0).optional().allow(null, ''),
  hra: Joi.number().min(0).optional().allow(null, ''),
  other_allowance: Joi.number().min(0).optional().allow(null, ''),
  hra_applicable: Joi.boolean().optional().allow(null),
  pf_applicable: Joi.boolean().optional().allow(null),
  pf_ceiling: Joi.boolean().optional().allow(null),
  pf_wage_limit: Joi.number().min(0).optional().allow(null, ''),
  pf_contribution_mode: Joi.string().valid('none', 'employee_only', 'employer_only', 'shared').optional().allow(null, ''),
  pf_employee_rate: Joi.number().min(0).max(1).optional().allow(null, ''),
  pf_employer_rate: Joi.number().min(0).max(1).optional().allow(null, ''),
  esic_applicable: Joi.boolean().optional().allow(null),
  esic_calc_base: Joi.string().valid('Basic', 'Gross').optional().allow(null, ''),
  esic_wage_limit: Joi.number().min(0).optional().allow(null, ''),
  esic_contribution_mode: Joi.string().valid('none', 'employee_only', 'employer_only', 'shared').optional().allow(null, ''),
  esic_employee_rate: Joi.number().min(0).max(1).optional().allow(null, ''),
  esic_employer_rate: Joi.number().min(0).max(1).optional().allow(null, ''),
  gratuity_applicable: Joi.boolean().optional().allow(null),
  gratuity_pct: Joi.number().min(0).max(1).optional().allow(null, ''),
  bonus_applicable: Joi.boolean().optional().allow(null),
  bonus_pct: Joi.number().min(0).max(1).optional().allow(null, ''),
  pt_applicable: Joi.boolean().optional().allow(null),
  tds_monthly: Joi.number().min(0).optional().allow(null, ''),
  lwf_monthly: Joi.number().min(0).optional().allow(null, ''),
  loan_emi_monthly: Joi.number().min(0).optional().allow(null, ''),
  other_deductions_monthly: Joi.number().min(0).optional().allow(null, ''),
  current_take_home: Joi.number().min(0).optional().allow(null, ''),
  effective_work_days: Joi.number().integer().min(1).max(31).optional().allow(null, ''),
  special_allowance: Joi.number().min(0).optional().allow(null, ''),
  conveyance: Joi.number().min(0).optional().allow(null, ''),
  medical_allowance: Joi.number().min(0).optional().allow(null, ''),
  performance_allowance: Joi.number().min(0).optional().allow(null, ''),
  annual_ctc: Joi.number().min(0).optional().allow(null, ''),
  effective_from: Joi.date().optional().allow(null, ''),
  change_type: Joi.string().max(50).optional().allow(null, ''),
  reason: Joi.string().max(500).optional().allow(null, ''),
  change_reason: Joi.string().max(500).optional().allow(null, ''),
  remarks: Joi.string().max(500).optional().allow(null, ''),
  apply_immediately: Joi.boolean().optional().allow(null),
  management_remarks: Joi.string().max(500).optional().allow(null, ''),
});

const changePasswordSchema = Joi.object({
  current_password: Joi.string().required(),
  new_password: Joi.string().min(6).required().messages({
    'string.min': 'New password must be at least 6 characters',
  }),
});

const refreshTokenSchema = Joi.object({
  refresh_token: Joi.string().required(),
});

const forgotPasswordSchema = Joi.object({
  email: Joi.string().email().required().messages({
    'string.email': 'Please provide a valid email address',
    'any.required': 'Email is required',
  }),
});

const resetPasswordSchema = Joi.object({
  token: Joi.string().required().messages({
    'any.required': 'Reset token is required',
  }),
  new_password: Joi.string().min(6).required().messages({
    'string.min': 'New password must be at least 6 characters',
    'any.required': 'New password is required',
  }),
});

module.exports = {
  loginSchema,
  registerSchema,
  salaryStructureSchema,
  changePasswordSchema,
  refreshTokenSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
};