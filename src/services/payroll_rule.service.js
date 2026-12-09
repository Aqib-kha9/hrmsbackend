const {
  PayrollRuleConfig,
  SalaryStructure,
  SalaryRevision,
  Employee,
  Office,
  MinimumWage,
  sequelize,
} = require('../models');
const { Op } = require('sequelize');
const { AppError } = require('../middleware/error.middleware');
const {
  calculateSalaryStructure,
  computeSalaryFromCTC,
  isMetroLocation,
  resolveStateAliases,
} = require('../utils/salaryCalculatorEngine');
const { SALARY_REVISION_TYPES } = require('../utils/constants');
const { getPTSlabs } = require('../utils/payrollHelper');
const logger = require('../utils/logger');

function round2(val) {
  if (val === null || val === undefined || isNaN(val)) return 0;
  return Math.round((Number(val) + Number.EPSILON) * 100) / 100;
}

const DEFAULT_CTC_BRACKETS = [
  {
    id: 'esic_statutory_band',
    name: 'ESIC Statutory Band (Monthly Gross <= ₹21,000)',
    metric: 'monthly_gross',
    min_amount: 0,
    max_amount: 21000,
    overrides: {
      esic_applicable: true,
      pf_enforce_ceiling: true,
    },
  },
  {
    id: 'standard_band',
    name: 'Standard Exempt ESIC Band (Gross ₹21,001 – ₹1,00,000)',
    metric: 'monthly_gross',
    min_amount: 21000.01,
    max_amount: 100000,
    overrides: {
      esic_applicable: false,
      pf_enforce_ceiling: true,
    },
  },
  {
    id: 'executive_band',
    name: 'Executive CTC Band (Monthly Gross > ₹1,00,000)',
    metric: 'monthly_gross',
    min_amount: 100000.01,
    max_amount: null,
    overrides: {
      esic_applicable: false,
      pf_enforce_ceiling: true,
      bonus_applicable: true,
    },
  },
];

const DEFAULT_RULE_CONFIG = {
  version: 1,
  name: 'Master Enterprise Statutory Policy v1',
  status: 'active',
  effective_from: new Date().toISOString().split('T')[0],
  basic_pct: 0.50,
  hra_metro_pct: 0.50,
  hra_non_metro_pct: 0.40,
  enforce_min_wage_floor: true,
  default_work_days: 26,
  pf_enabled_default: true,
  pf_employee_rate: 0.12,
  pf_employer_rate: 0.13,
  pf_wage_ceiling: 15000,
  pf_enforce_ceiling_default: true,
  esic_enabled_default: true,
  esic_employee_rate: 0.0075,
  esic_employer_rate: 0.0325,
  esic_wage_ceiling: 21000,
  esic_calc_base_default: 'Gross',
  gratuity_enabled_default: true,
  gratuity_rate: 0.0481,
  bonus_enabled_default: true,
  bonus_rate: 0.0833,
  bonus_wage_ceiling: 21000,
  pt_enabled_default: true,
  ctc_brackets: DEFAULT_CTC_BRACKETS,
  change_reason: 'Initial baseline enterprise statutory policy seed',
};

class PayrollRuleService {
  /**
   * Ensure at least one active PayrollRuleConfig exists in DB.
   */
  async seedDefaultRuleConfig() {
    try {
      const existing = await PayrollRuleConfig.findOne({ where: { status: 'active' } });
      if (!existing) {
        await PayrollRuleConfig.create(DEFAULT_RULE_CONFIG);
        logger.info('✅ Default Master Enterprise Statutory Policy (v1) seeded');
      }
    } catch (err) {
      logger.warn('PayrollRuleConfig auto-seed warning:', err.message);
    }
  }

  /**
   * Format DB row / object into normalized numeric configuration object.
   */
  normalizeRuleConfig(row) {
    const raw = row && typeof row.toJSON === 'function' ? row.toJSON() : (row || DEFAULT_RULE_CONFIG);
    return {
      ...DEFAULT_RULE_CONFIG,
      ...raw,
      version: Number(raw.version || 1),
      basic_pct: Number(raw.basic_pct ?? DEFAULT_RULE_CONFIG.basic_pct),
      hra_metro_pct: Number(raw.hra_metro_pct ?? DEFAULT_RULE_CONFIG.hra_metro_pct),
      hra_non_metro_pct: Number(raw.hra_non_metro_pct ?? DEFAULT_RULE_CONFIG.hra_non_metro_pct),
      enforce_min_wage_floor: raw.enforce_min_wage_floor !== false,
      default_work_days: Number(raw.default_work_days ?? 26),
      pf_enabled_default: raw.pf_enabled_default !== false,
      pf_employee_rate: Number(raw.pf_employee_rate ?? DEFAULT_RULE_CONFIG.pf_employee_rate),
      pf_employer_rate: Number(raw.pf_employer_rate ?? DEFAULT_RULE_CONFIG.pf_employer_rate),
      pf_wage_ceiling: Number(raw.pf_wage_ceiling ?? DEFAULT_RULE_CONFIG.pf_wage_ceiling),
      pf_enforce_ceiling_default: raw.pf_enforce_ceiling_default !== false,
      esic_enabled_default: raw.esic_enabled_default !== false,
      esic_employee_rate: Number(raw.esic_employee_rate ?? DEFAULT_RULE_CONFIG.esic_employee_rate),
      esic_employer_rate: Number(raw.esic_employer_rate ?? DEFAULT_RULE_CONFIG.esic_employer_rate),
      esic_wage_ceiling: Number(raw.esic_wage_ceiling ?? DEFAULT_RULE_CONFIG.esic_wage_ceiling),
      esic_calc_base_default: raw.esic_calc_base_default || 'Gross',
      gratuity_enabled_default: raw.gratuity_enabled_default !== false,
      gratuity_rate: Number(raw.gratuity_rate ?? DEFAULT_RULE_CONFIG.gratuity_rate),
      bonus_enabled_default: raw.bonus_enabled_default !== false,
      bonus_rate: Number(raw.bonus_rate ?? DEFAULT_RULE_CONFIG.bonus_rate),
      bonus_wage_ceiling: Number(raw.bonus_wage_ceiling ?? DEFAULT_RULE_CONFIG.bonus_wage_ceiling),
      pt_enabled_default: raw.pt_enabled_default !== false,
      ctc_brackets: Array.isArray(raw.ctc_brackets) ? raw.ctc_brackets : DEFAULT_CTC_BRACKETS,
    };
  }

  /**
   * Fetch current active rule configuration (Single Source of Truth).
   */
  async getActiveRuleConfig() {
    try {
      await this.seedDefaultRuleConfig();
      const active = await PayrollRuleConfig.findOne({
        where: { status: 'active' },
        order: [['version', 'DESC'], ['id', 'DESC']],
        include: [
          { model: Employee, as: 'creator', attributes: ['id', 'name', 'emp_code'], required: false },
          { model: Employee, as: 'approver', attributes: ['id', 'name', 'emp_code'], required: false },
        ],
      });
      return this.normalizeRuleConfig(active);
    } catch {
      return this.normalizeRuleConfig(DEFAULT_RULE_CONFIG);
    }
  }

  /**
   * Evaluate conditional CTC / Gross bracket overrides for a compensation figure.
   */
  evaluateBrackets(ruleConfig, { monthlyCTC = 0, monthlyGross = 0 } = {}) {
    const brackets = Array.isArray(ruleConfig?.ctc_brackets) ? ruleConfig.ctc_brackets : [];
    for (const bracket of brackets) {
      const metricVal = bracket.metric === 'monthly_gross' ? Number(monthlyGross || 0) : Number(monthlyCTC || 0);
      const min = Number(bracket.min_amount ?? 0);
      const max = bracket.max_amount === null || bracket.max_amount === undefined || bracket.max_amount === ''
        ? Infinity
        : Number(bracket.max_amount);
      if (metricVal >= min && metricVal <= max) {
        return { matchedBracket: bracket, overrides: bracket.overrides || {} };
      }
    }
    return { matchedBracket: null, overrides: {} };
  }

  /**
   * Single Calculation Authority combining active PayrollRuleConfig + Minimum Wage DB + PT DB Slabs + CTC Brackets.
   */
  async calculateWithGlobalRules(inputParams = {}, overrideRuleConfig = null, preloadedContext = {}) {
    const rule = this.normalizeRuleConfig(overrideRuleConfig || (await this.getActiveRuleConfig()));
    const ptSlabs = preloadedContext.ptSlabs || (await getPTSlabs());

    const basis = inputParams.basis || 'CTC';
    const amount = Number(inputParams.amount) || 0;
    const isMonthly = inputParams.isMonthly !== undefined ? Boolean(inputParams.isMonthly) : basis !== 'CTC';
    const approxMonthly = isMonthly ? amount : amount / 12;

    // Resolve minimum wage floor if state/category provided and minimumWage not explicitly passed
    let minimumWage = inputParams.minimumWage !== undefined ? Number(inputParams.minimumWage) : 0;
    const state = inputParams.state || 'MP';
    const wagesCategory = inputParams.wagesCategory || 'Skilled';
    if (!minimumWage && rule.enforce_min_wage_floor && preloadedContext.minWages) {
      const aliases = resolveStateAliases(state);
      const foundMw = preloadedContext.minWages.find(
        (m) => aliases.includes(String(m.state || '').toUpperCase().trim()) && m.wages_category === wagesCategory
      );
      if (foundMw) minimumWage = Number(foundMw.monthly_wage || 0);
    } else if (!minimumWage && rule.enforce_min_wage_floor && preloadedContext.skipDbLookup !== true) {
      try {
        const mwRows = await MinimumWage.findAll({ raw: true });
        const aliases = resolveStateAliases(state);
        const foundMw = mwRows.find(
          (m) => aliases.includes(String(m.state || '').toUpperCase().trim()) && m.wages_category === wagesCategory
        );
        if (foundMw) minimumWage = Number(foundMw.monthly_wage || 0);
      } catch {
        // Fallback 0 if table unavailable
      }
    }

    const isMetro = inputParams.isMetro !== undefined
      ? Boolean(inputParams.isMetro)
      : isMetroLocation(inputParams.location || state);
    const hraApplicable = inputParams.hraApplicable !== undefined ? Boolean(inputParams.hraApplicable) : true;
    const hraPct = !hraApplicable
      ? 0
      : (inputParams.hraPct !== undefined
          ? Number(inputParams.hraPct)
          : (isMetro ? rule.hra_metro_pct : rule.hra_non_metro_pct));

    // When evaluating conditional brackets on CTC basis, run an initial Gross estimate first
    // so monthly_gross bracket comparisons reflect Gross (not inflated total CTC).
    let bracketMetrics = { monthlyCTC: approxMonthly, monthlyGross: approxMonthly };
    if (inputParams.applyBrackets === true && basis === 'CTC' && amount > 0) {
      const ctcAnnualInput = isMonthly ? amount * 12 : amount;
      const prePass = computeSalaryFromCTC(ctcAnnualInput, {
        minimumWage: rule.enforce_min_wage_floor ? minimumWage : 0,
        basicPct: inputParams.basicPct !== undefined ? Number(inputParams.basicPct) : rule.basic_pct,
        isMetro,
        hraApplicable,
        hraPct,
        pfApplicable: inputParams.pfApplicable !== undefined ? Boolean(inputParams.pfApplicable) : rule.pf_enabled_default,
        pfWageLimit: rule.pf_enforce_ceiling_default ? rule.pf_wage_ceiling : 0,
        employerPfPct: rule.pf_employer_rate,
        employeePfPct: rule.pf_employee_rate,
        esicApplicable: false,
        gratuityApplicable: rule.gratuity_enabled_default,
        gratuityPct: rule.gratuity_rate,
        bonusApplicable: rule.bonus_enabled_default,
        bonusPct: rule.bonus_rate,
      });
      bracketMetrics = {
        monthlyCTC: approxMonthly,
        monthlyGross: prePass?.monthly?.gross ?? approxMonthly,
      };
    }

    // Evaluate conditional CTC bracket rules when auto-evaluating
    const bracketCheck = inputParams.applyBrackets === true
      ? this.evaluateBrackets(rule, bracketMetrics)
      : { matchedBracket: null, overrides: {} };
    const brOv = bracketCheck.overrides || {};

    const pfApplicable = inputParams.pfApplicable !== undefined
      ? Boolean(inputParams.pfApplicable)
      : (brOv.pf_applicable !== undefined ? Boolean(brOv.pf_applicable) : rule.pf_enabled_default);

    const pfEnforceCeiling = inputParams.pfCeiling !== undefined
      ? Boolean(inputParams.pfCeiling)
      : (brOv.pf_enforce_ceiling !== undefined ? Boolean(brOv.pf_enforce_ceiling) : rule.pf_enforce_ceiling_default);

    const pfWageLimit = inputParams.pfWageLimit !== undefined
      ? Number(inputParams.pfWageLimit)
      : (pfEnforceCeiling ? rule.pf_wage_ceiling : 0);

    const esicApplicable = inputParams.esicApplicable !== undefined
      ? Boolean(inputParams.esicApplicable)
      : (brOv.esic_applicable !== undefined ? Boolean(brOv.esic_applicable) : rule.esic_enabled_default);

    const gratuityApplicable = inputParams.gratuityApplicable !== undefined
      ? Boolean(inputParams.gratuityApplicable)
      : rule.gratuity_enabled_default;

    const bonusApplicable = inputParams.bonusApplicable !== undefined
      ? Boolean(inputParams.bonusApplicable)
      : (brOv.bonus_applicable !== undefined ? Boolean(brOv.bonus_applicable) : rule.bonus_enabled_default);

    const ptApplicable = inputParams.ptApplicable !== undefined
      ? (inputParams.ptApplicable !== false && inputParams.ptApplicable !== 'No')
      : rule.pt_enabled_default;

    const result = calculateSalaryStructure({
      ...inputParams,
      basis,
      amount,
      isMonthly,
      state,
      wagesCategory,
      minimumWage: rule.enforce_min_wage_floor ? minimumWage : 0,
      basicPct: inputParams.basicPct !== undefined ? Number(inputParams.basicPct) : rule.basic_pct,
      isMetro,
      hraApplicable,
      hraPct,
      pfApplicable,
      pfWageLimit,
      employerPfPct: inputParams.employerPfPct !== undefined ? Number(inputParams.employerPfPct) : rule.pf_employer_rate,
      employeePfPct: inputParams.employeePfPct !== undefined ? Number(inputParams.employeePfPct) : rule.pf_employee_rate,
      esicApplicable,
      esicCalcBase: inputParams.esicCalcBase || rule.esic_calc_base_default || 'Gross',
      esicWageLimit: inputParams.esicWageLimit !== undefined ? Number(inputParams.esicWageLimit) : rule.esic_wage_ceiling,
      employerEsicPct: inputParams.employerEsicPct !== undefined ? Number(inputParams.employerEsicPct) : rule.esic_employer_rate,
      employeeEsicPct: inputParams.employeeEsicPct !== undefined ? Number(inputParams.employeeEsicPct) : rule.esic_employee_rate,
      gratuityApplicable,
      gratuityPct: inputParams.gratuityPct !== undefined ? Number(inputParams.gratuityPct) : rule.gratuity_rate,
      bonusApplicable,
      bonusPct: inputParams.bonusPct !== undefined ? Number(inputParams.bonusPct) : rule.bonus_rate,
      bonusWageLimit: rule.bonus_wage_ceiling,
      hraMetroPct: rule.hra_metro_pct,
      hraNonMetroPct: rule.hra_non_metro_pct,
      ptApplicable,
      customPtSlabs: ptSlabs,
    });

    return {
      ...result,
      ruleMeta: {
        version: rule.version,
        name: rule.name,
        matchedBracket: bracketCheck.matchedBracket,
        activeConfig: rule,
      },
    };
  }

  /**
   * Simulate the exact impact of a proposed Global Rule Configuration across all active employees.
   */
  async simulateRuleImpact(proposedPayload = {}) {
    const activeRule = await this.getActiveRuleConfig();
    const candidateRule = this.normalizeRuleConfig({ ...activeRule, ...proposedPayload });

    const [activeStructures, minWages, ptSlabs] = await Promise.all([
      SalaryStructure.findAll({
        where: { effective_to: null },
        include: [
          {
            model: Employee,
            as: 'employee',
            where: { is_active: true },
            include: [{ model: Office, as: 'office', attributes: ['id', 'name', 'state', 'city', 'is_metro'] }],
          },
        ],
      }),
      MinimumWage.findAll({ raw: true }),
      getPTSlabs(),
    ]);

    let syncedCount = 0;
    let customOverrideCount = 0;
    let totalMonthlyCtcBefore = 0;
    let totalMonthlyCtcAfter = 0;
    const diffs = [];
    const seenEmpIds = new Set();

    for (const s of activeStructures) {
      const emp = s.employee;
      if (!emp || seenEmpIds.has(emp.id)) continue;
      seenEmpIds.add(emp.id);

      const isSynced = s.sync_with_global_rules !== false && s.structure_mode !== 'manual';
      const oldMonthlyCtc = Number(s.annual_ctc || 0) > 0
        ? round2(Number(s.annual_ctc) / 12)
        : Number(s.fixed_gross || 0);

      if (!isSynced) {
        customOverrideCount += 1;
        continue;
      }

      syncedCount += 1;
      totalMonthlyCtcBefore += oldMonthlyCtc;

      const empState = s.state || emp.office?.state || 'MP';
      const isMetro = s.is_metro !== undefined ? Boolean(s.is_metro) : Boolean(emp.office?.is_metro ?? isMetroLocation(empState));
      const basis = s.calculation_basis || 'CTC';
      const amount = basis === 'CTC'
        ? (Number(s.annual_ctc || 0) > 0 ? Number(s.annual_ctc) : Number(s.fixed_gross || 0) * 12)
        : (basis === 'Net Take Home' ? Number(s.net_take_home || s.fixed_gross || 0) * 12 : Number(s.fixed_gross || 0) * 12);

      const fixedAllowancesAnnual =
        (Number(s.conveyance || 0) + Number(s.medical_allowance || 0) + Number(s.performance_allowance || 0)) * 12;

      const newCalc = await this.calculateWithGlobalRules(
        {
          basis,
          amount,
          isMonthly: false,
          state: empState,
          wagesCategory: s.wages_category || 'Skilled',
          isMetro,
          hraApplicable: s.hra_applicable !== false,
          otherFixedAllowances: fixedAllowancesAnnual,
          pfApplicable: Boolean(s.pf_applicable),
          esicApplicable: Boolean(s.esic_applicable),
          bonusApplicable: Boolean(s.bonus_applicable),
          gratuityApplicable: s.gratuity_applicable !== false,
          ptApplicable: s.pt_applicable !== false,
          gender: emp.gender || 'All',
        },
        candidateRule,
        { minWages, ptSlabs, skipDbLookup: true }
      );

      totalMonthlyCtcAfter += newCalc.monthly.ctc;
      diffs.push({
        employee_id: emp.id,
        emp_code: emp.emp_code,
        name: emp.name,
        old_monthly_ctc: round2(oldMonthlyCtc),
        new_monthly_ctc: round2(newCalc.monthly.ctc),
        old_basic: round2(Number(s.basic_salary || 0)),
        new_basic: round2(newCalc.monthly.basic),
        old_hra: round2(Number(s.hra || 0)),
        new_hra: round2(newCalc.monthly.hra),
        old_net: round2(Number(s.net_take_home || 0)),
        new_net: round2(newCalc.monthly.netTakeHome),
        delta_net: round2(newCalc.monthly.netTakeHome - Number(s.net_take_home || 0)),
      });
    }

    return {
      synced_employees: syncedCount,
      custom_override_employees: customOverrideCount,
      total_monthly_ctc_before: round2(totalMonthlyCtcBefore),
      total_monthly_ctc_after: round2(totalMonthlyCtcAfter),
      monthly_ctc_delta: round2(totalMonthlyCtcAfter - totalMonthlyCtcBefore),
      sample_diffs: diffs.slice(0, 25),
      proposed_config: candidateRule,
    };
  }

  /**
   * Submit a Global Rule Config change proposal requiring Higher Authority Approval.
   */
  async submitRuleProposal(body = {}, requesterEmployee = {}, autoApprove = false) {
    const cleanReason = String(body.change_reason || body.reason || '').trim();
    if (!cleanReason) {
      throw new AppError('Mandatory Reason for Change is required to modify global payroll rules.', 400);
    }

    const activeRule = await this.getActiveRuleConfig();
    const maxVersion = (await PayrollRuleConfig.max('version')) || activeRule.version || 1;
    const impact = await this.simulateRuleImpact(body);

    const proposal = await PayrollRuleConfig.create({
      version: Number(maxVersion) + 1,
      name: body.name || `Master Enterprise Statutory Policy v${Number(maxVersion) + 1}`,
      status: 'pending_approval',
      effective_from: body.effective_from || new Date().toISOString().split('T')[0],
      basic_pct: impact.proposed_config.basic_pct,
      hra_metro_pct: impact.proposed_config.hra_metro_pct,
      hra_non_metro_pct: impact.proposed_config.hra_non_metro_pct,
      enforce_min_wage_floor: impact.proposed_config.enforce_min_wage_floor,
      default_work_days: impact.proposed_config.default_work_days,
      pf_enabled_default: impact.proposed_config.pf_enabled_default,
      pf_employee_rate: impact.proposed_config.pf_employee_rate,
      pf_employer_rate: impact.proposed_config.pf_employer_rate,
      pf_wage_ceiling: impact.proposed_config.pf_wage_ceiling,
      pf_enforce_ceiling_default: impact.proposed_config.pf_enforce_ceiling_default,
      esic_enabled_default: impact.proposed_config.esic_enabled_default,
      esic_employee_rate: impact.proposed_config.esic_employee_rate,
      esic_employer_rate: impact.proposed_config.esic_employer_rate,
      esic_wage_ceiling: impact.proposed_config.esic_wage_ceiling,
      esic_calc_base_default: impact.proposed_config.esic_calc_base_default,
      gratuity_enabled_default: impact.proposed_config.gratuity_enabled_default,
      gratuity_rate: impact.proposed_config.gratuity_rate,
      bonus_enabled_default: impact.proposed_config.bonus_enabled_default,
      bonus_rate: impact.proposed_config.bonus_rate,
      bonus_wage_ceiling: impact.proposed_config.bonus_wage_ceiling,
      pt_enabled_default: impact.proposed_config.pt_enabled_default,
      ctc_brackets: impact.proposed_config.ctc_brackets,
      change_reason: cleanReason,
      impact_summary: {
        synced_employees: impact.synced_employees,
        custom_override_employees: impact.custom_override_employees,
        total_monthly_ctc_before: impact.total_monthly_ctc_before,
        total_monthly_ctc_after: impact.total_monthly_ctc_after,
        monthly_ctc_delta: impact.monthly_ctc_delta,
        sample_diffs: impact.sample_diffs,
      },
      created_by: requesterEmployee?.id || null,
    });

    if (autoApprove) {
      return await this.approveAndApplyRuleProposal(
        proposal.id,
        requesterEmployee,
        'Auto-applied by Management with mandatory Reason for Change',
        true
      );
    }

    return {
      pending_approval: true,
      proposal,
      impact,
      message: `Global Payroll Rule v${proposal.version} submitted for Higher Authority approval (affects ${impact.synced_employees} standard rule-linked employees).`,
    };
  }

  /**
   * Approve a pending Global Rule Config proposal and atomically recalculate all rule-linked active SalaryStructures.
   * Custom/manual exceptions & historical disbursed payslips remain untouched.
   */
  async approveAndApplyRuleProposal(proposalId, approverEmployee = {}, remarks = '', bypassSelfCheck = false) {
    const t = await sequelize.transaction();
    try {
      const proposal = await PayrollRuleConfig.findByPk(proposalId, { transaction: t });
      if (!proposal) throw new AppError('Global payroll rule proposal not found', 404);
      if (proposal.status !== 'pending_approval') {
        throw new AppError(`Proposal is already ${proposal.status}`, 400);
      }
      const roleStr = String(approverEmployee?.role || '').toLowerCase();
      const detailRoleStr = String(approverEmployee?.roleDetails?.name || '').toUpperCase();
      const isSuperAdmin = roleStr === 'super_admin' || detailRoleStr === 'SUPER_ADMIN' || Boolean(approverEmployee?.is_superuser);
      if (!bypassSelfCheck && proposal.created_by && approverEmployee?.id && Number(proposal.created_by) === Number(approverEmployee.id) && !isSuperAdmin) {
        throw new AppError('Maker-Checker Policy: Another Management approver or Super Admin must approve this pending global rule proposal.', 403);
      }

      // 1. Archive existing active versions
      await PayrollRuleConfig.update(
        { status: 'archived' },
        { where: { status: 'active' }, transaction: t }
      );

      // 2. Activate new rule version
      await proposal.update(
        {
          status: 'active',
          approved_by: approverEmployee?.id || null,
          approved_at: new Date(),
          approval_remarks: String(remarks || '').trim() || 'Approved by Management',
        },
        { transaction: t }
      );

      const activeRule = this.normalizeRuleConfig(proposal);
      const effectiveDate = proposal.effective_from || new Date().toISOString().split('T')[0];

      // 3. Bulk recalculate ONLY rule-linked active SalaryStructures (preserving historical Payslips & Custom Manual overrides)
      const [syncedStructures, minWages, ptSlabs] = await Promise.all([
        SalaryStructure.findAll({
          where: {
            effective_to: null,
            structure_mode: 'standard',
            [Op.or]: [{ sync_with_global_rules: true }, { sync_with_global_rules: null }],
          },
          include: [
            {
              model: Employee,
              as: 'employee',
              where: { is_active: true },
              include: [{ model: Office, as: 'office', attributes: ['id', 'name', 'state', 'city', 'is_metro'] }],
            },
          ],
          transaction: t,
        }),
        MinimumWage.findAll({ raw: true, transaction: t }),
        getPTSlabs(),
      ]);

      let updatedCount = 0;
      const processedEmpIds = new Set();
      for (const s of syncedStructures) {
        const emp = s.employee;
        if (!emp) continue;

        // Close any stale duplicate active rows for the same employee cleanly
        await s.update({ effective_to: effectiveDate }, { transaction: t });
        if (processedEmpIds.has(emp.id)) continue;
        processedEmpIds.add(emp.id);

        const empState = s.state || emp.office?.state || 'MP';
        const isMetro = s.is_metro !== undefined ? Boolean(s.is_metro) : Boolean(emp.office?.is_metro ?? isMetroLocation(empState));
        const basis = s.calculation_basis || 'CTC';
        const amount = basis === 'CTC'
          ? (Number(s.annual_ctc || 0) > 0 ? Number(s.annual_ctc) : Number(s.fixed_gross || 0) * 12)
          : (basis === 'Net Take Home' ? Number(s.net_take_home || s.fixed_gross || 0) * 12 : Number(s.fixed_gross || 0) * 12);

        const fixedAllowancesAnnual =
          (Number(s.conveyance || 0) + Number(s.medical_allowance || 0) + Number(s.performance_allowance || 0)) * 12;

        const calc = await this.calculateWithGlobalRules(
          {
            basis,
            amount,
            isMonthly: false,
            state: empState,
            wagesCategory: s.wages_category || 'Skilled',
            isMetro,
            hraApplicable: s.hra_applicable !== false,
            otherFixedAllowances: fixedAllowancesAnnual,
            pfApplicable: Boolean(s.pf_applicable),
            esicApplicable: Boolean(s.esic_applicable),
            bonusApplicable: Boolean(s.bonus_applicable),
            gratuityApplicable: s.gratuity_applicable !== false,
            ptApplicable: s.pt_applicable !== false,
            gender: emp.gender || 'All',
          },
          activeRule,
          { minWages, ptSlabs, skipDbLookup: true }
        );

        await SalaryStructure.create(
          {
            employee_id: emp.id,
            calculation_basis: basis,
            structure_mode: 'standard',
            sync_with_global_rules: true,
            rule_config_version: activeRule.version,
            is_metro: isMetro,
            state: empState,
            wages_category: s.wages_category || 'Skilled',
            minimum_wage: calc.meta.minimumWageMonthly,
            basic_pct: activeRule.basic_pct,
            hra_pct: calc.meta.hraPct,
            fixed_gross: calc.monthly.gross,
            basic_salary: calc.monthly.basic,
            hra: calc.monthly.hra,
            special_allowance: calc.monthly.specialAllowance,
            other_allowance: calc.monthly.otherFixed,
            conveyance: Number(s.conveyance || 0),
            medical_allowance: Number(s.medical_allowance || 0),
            performance_allowance: Number(s.performance_allowance || 0),
            annual_ctc: calc.annual.ctc,
            hra_applicable: s.hra_applicable !== false,
            pf_applicable: calc.meta.pfApplicable,
            pf_ceiling: activeRule.pf_enforce_ceiling_default,
            pf_wage_limit: calc.meta.pfWageLimit,
            pf_contribution_mode: s.pf_contribution_mode || 'shared',
            pf_employee_rate: activeRule.pf_employee_rate,
            pf_employer_rate: activeRule.pf_employer_rate,
            esic_applicable: calc.meta.esicApplicable,
            esic_calc_base: activeRule.esic_calc_base_default,
            esic_wage_limit: activeRule.esic_wage_ceiling,
            esic_contribution_mode: s.esic_contribution_mode || 'shared',
            esic_employee_rate: activeRule.esic_employee_rate,
            esic_employer_rate: activeRule.esic_employer_rate,
            gratuity_applicable: calc.meta.gratuityApplicable,
            gratuity_pct: activeRule.gratuity_rate,
            gratuity_amount: calc.annual.gratuity,
            bonus_applicable: calc.meta.bonusApplicable,
            bonus_pct: activeRule.bonus_rate,
            statutory_bonus: calc.annual.statutoryBonus,
            exgratia_bonus: calc.annual.exgratiaBonus,
            pt_applicable: calc.meta.ptApplicable,
            pt_amount: calc.monthly.pt,
            tds_monthly: Number(s.tds_monthly || 0),
            lwf_monthly: Number(s.lwf_monthly || 0),
            loan_emi_monthly: Number(s.loan_emi_monthly || 0),
            other_deductions_monthly: Number(s.other_deductions_monthly || 0),
            net_take_home: calc.monthly.netTakeHome,
            current_take_home: Number(s.current_take_home || 0),
            effective_work_days: activeRule.default_work_days,
            effective_from: effectiveDate,
            effective_to: null,
            change_reason: `Global Rule v${activeRule.version}: ${proposal.change_reason}`,
          },
          { transaction: t }
        );

        await emp.update(
          {
            fixed_gross: calc.monthly.gross,
            basic_salary: calc.monthly.basic,
            annual_ctc: calc.annual.ctc,
            pf_applicable: calc.meta.pfApplicable,
            pf_ceiling: activeRule.pf_enforce_ceiling_default,
            esic_applicable: calc.meta.esicApplicable,
          },
          { transaction: t }
        );

        await SalaryRevision.create(
          {
            employee_id: emp.id,
            previous_gross: Number(s.fixed_gross || 0),
            new_gross: calc.monthly.gross,
            previous_basic: Number(s.basic_salary || 0),
            new_basic: calc.monthly.basic,
            revision_type: SALARY_REVISION_TYPES.CORRECTION || 'correction',
            effective_date: effectiveDate,
            remarks: `Global Policy v${activeRule.version} applied: ${proposal.change_reason}`,
            approved_by: approverEmployee?.id || null,
          },
          { transaction: t }
        );

        updatedCount += 1;
      }

      await t.commit();
      return {
        pending_approval: false,
        activated_rule: activeRule,
        recalculated_employees: updatedCount,
        message: `Global Payroll Rule v${activeRule.version} approved and applied to ${updatedCount} standard employees.`,
      };
    } catch (err) {
      await t.rollback();
      throw err;
    }
  }

  async rejectRuleProposal(proposalId, rejecterEmployee = {}, rejectionReason = '') {
    const cleanReason = String(rejectionReason || '').trim();
    if (!cleanReason) {
      throw new AppError('Rejection reason is required.', 400);
    }
    const proposal = await PayrollRuleConfig.findByPk(proposalId);
    if (!proposal) throw new AppError('Global payroll rule proposal not found', 404);
    if (proposal.status !== 'pending_approval') {
      throw new AppError(`Proposal is already ${proposal.status}`, 400);
    }
    await proposal.update({
      status: 'rejected',
      rejected_by: rejecterEmployee?.id || null,
      rejection_reason: cleanReason,
    });
    return proposal;
  }

  async listRuleVersions({ status } = {}) {
    await this.seedDefaultRuleConfig();
    const where = {};
    if (status && status !== 'ALL') where.status = status;
    return await PayrollRuleConfig.findAll({
      where,
      include: [
        { model: Employee, as: 'creator', attributes: ['id', 'name', 'emp_code', 'role'], required: false },
        { model: Employee, as: 'approver', attributes: ['id', 'name', 'emp_code', 'role'], required: false },
        { model: Employee, as: 'rejecter', attributes: ['id', 'name', 'emp_code', 'role'], required: false },
      ],
      order: [['version', 'DESC'], ['id', 'DESC']],
    });
  }
}

module.exports = new PayrollRuleService();
