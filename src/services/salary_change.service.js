const {
  Employee,
  Office,
  SalaryStructure,
  SalaryRevision,
  SalaryChangeRequest,
  MinimumWage,
  ProfessionalTaxSlab,
  Role,
  sequelize,
} = require('../models');
const { AppError } = require('../middleware/error.middleware');
const { Op } = require('sequelize');
const logger = require('../utils/logger');
const { SALARY_REVISION_TYPES } = require('../utils/constants');
const payrollRuleService = require('./payroll_rule.service');
const {
  calculateSalaryStructure,
  calculateProfessionalTax,
  validateSalaryCompliance,
  isMetroLocation,
  round2,
} = require('../utils/salaryCalculatorEngine');
const notificationService = require('./notification.service');

class SalaryChangeService {
  async _getActiveStructure(employeeId, transaction = null) {
    return (
      (await SalaryStructure.findOne({
        where: { employee_id: employeeId, effective_to: null },
        order: [['effective_from', 'DESC'], ['id', 'DESC']],
        transaction,
      })) ||
      (await SalaryStructure.findOne({
        where: { employee_id: employeeId },
        order: [['effective_from', 'DESC'], ['id', 'DESC']],
        transaction,
      }))
    );
  }

  _buildSnapshot(emp, activeStruct) {
    const gross = Number(activeStruct?.fixed_gross ?? emp.fixed_gross ?? 0);
    const basic = Number(activeStruct?.basic_salary ?? emp.basic_salary ?? Math.round(gross * 0.5));
    const hra = Number(activeStruct?.hra ?? Math.round(basic * ((activeStruct?.is_metro ?? false) ? 0.5 : 0.4)));
    return {
      structure_id: activeStruct?.id || null,
      structure_mode: activeStruct?.structure_mode || 'standard',
      calculation_basis: activeStruct?.calculation_basis || 'CTC',
      state: activeStruct?.state || emp.office?.state || 'MP',
      wages_category: activeStruct?.wages_category || 'Skilled',
      minimum_wage: Number(activeStruct?.minimum_wage || 0),
      is_metro: Boolean(activeStruct?.is_metro ?? emp.office?.is_metro ?? false),
      hra_pct: Number(activeStruct?.hra_pct ?? 0.4),
      hra_applicable: activeStruct ? activeStruct.hra_applicable !== false : emp.hra_applicable !== false,
      annual_ctc: Number(activeStruct?.annual_ctc ?? emp.annual_ctc ?? gross * 12),
      fixed_gross: gross,
      basic_salary: basic,
      hra,
      special_allowance: Number(activeStruct?.special_allowance || 0),
      conveyance: Number(activeStruct?.conveyance || 0),
      medical_allowance: Number(activeStruct?.medical_allowance || 0),
      other_allowance: Number(activeStruct?.other_allowance || 0),
      performance_allowance: Number(activeStruct?.performance_allowance ?? emp.performance_allowance ?? 0),
      pf_applicable: activeStruct ? Boolean(activeStruct.pf_applicable) : Boolean(emp.pf_applicable),
      pf_ceiling: activeStruct ? Boolean(activeStruct.pf_ceiling) : Boolean(emp.pf_ceiling),
      pf_wage_limit: Number(activeStruct?.pf_wage_limit ?? 15000),
      esic_applicable: activeStruct ? Boolean(activeStruct.esic_applicable) : Boolean(emp.esic_applicable),
      esic_wage_limit: Number(activeStruct?.esic_wage_limit ?? 21000),
      pt_applicable: activeStruct ? activeStruct.pt_applicable !== false : emp.pt_applicable !== false,
      pt_amount: Number(activeStruct?.pt_amount || 0),
      net_take_home: Number(activeStruct?.net_take_home || 0),
    };
  }

  async computeProposedStructure(emp, data = {}, transaction = null) {
    const activeRule = await payrollRuleService.getActiveRuleConfig();
    const structureMode = data.structure_mode === 'manual' ? 'manual' : 'standard';
    const syncWithGlobalRules = data.sync_with_global_rules !== undefined
      ? Boolean(data.sync_with_global_rules)
      : structureMode !== 'manual';
    const state = data.state || emp.office?.state || emp.office?.city || emp.location || 'MP';
    const wagesCategory = data.wages_category || data.wagesCategory || 'Skilled';
    const isMetro = data.is_metro !== undefined
      ? Boolean(data.is_metro)
      : (data.isMetro !== undefined
          ? Boolean(data.isMetro)
          : Boolean(emp.office?.is_metro ?? isMetroLocation(emp.office?.city || emp.office?.name || emp.location)));
    const hraApplicable = data.hra_applicable !== false && data.hraApplicable !== false;
    const hraPct = !hraApplicable ? 0 : (isMetro ? activeRule.hra_metro_pct : activeRule.hra_non_metro_pct);

    let minWage = Number(data.minimum_wage ?? data.minimumWage);
    if (isNaN(minWage) || minWage <= 0) {
      const mw = await MinimumWage.findOne({
        where: { state, wages_category: wagesCategory, is_active: true },
        transaction,
      });
      minWage = mw ? Number(mw.monthly_wage) : 0;
    }

    const ptSlabs = await ProfessionalTaxSlab.findAll({ raw: true, transaction });
    const pfApplicable = data.pf_applicable !== undefined ? Boolean(data.pf_applicable) : (data.pfApplicable !== undefined ? Boolean(data.pfApplicable) : activeRule.pf_enabled_default);
    const esicApplicable = data.esic_applicable !== undefined ? Boolean(data.esic_applicable) : (data.esicApplicable !== undefined ? Boolean(data.esicApplicable) : activeRule.esic_enabled_default);
    const ptApplicable = data.pt_applicable !== undefined ? data.pt_applicable !== false : (data.ptApplicable !== undefined ? data.ptApplicable !== false : activeRule.pt_enabled_default);
    const pfWageLimit = Number(data.pf_wage_limit ?? data.pfWageLimit ?? activeRule.pf_wage_ceiling ?? 15000);
    const esicWageLimit = Number(data.esic_wage_limit ?? data.esicWageLimit ?? activeRule.esic_wage_ceiling ?? 21000);
    const esicCalcBase = data.esic_calc_base || data.esicCalcBase || activeRule.esic_calc_base_default || 'Gross';
    const pfCeiling = data.pf_ceiling !== undefined ? Boolean(data.pf_ceiling) : activeRule.pf_enforce_ceiling_default;
    const pfContributionMode = data.pf_contribution_mode || 'shared';
    const esicContributionMode = data.esic_contribution_mode || 'shared';
    const pfEmployeeRate = Number(data.pf_employee_rate ?? activeRule.pf_employee_rate ?? 0.12);
    const pfEmployerRate = Number(data.pf_employer_rate ?? activeRule.pf_employer_rate ?? 0.13);
    const esicEmployeeRate = Number(data.esic_employee_rate ?? activeRule.esic_employee_rate ?? 0.0075);
    const esicEmployerRate = Number(data.esic_employer_rate ?? activeRule.esic_employer_rate ?? 0.0325);
    const bonusApplicable = data.bonus_applicable !== undefined ? Boolean(data.bonus_applicable) : (data.bonusApplicable !== undefined ? Boolean(data.bonusApplicable) : activeRule.bonus_enabled_default);
    const gratuityApplicable = data.gratuity_applicable !== undefined ? data.gratuity_applicable !== false : (data.gratuityApplicable !== undefined ? data.gratuityApplicable !== false : activeRule.gratuity_enabled_default);

    if (structureMode === 'standard') {
      const calculationBasis = data.calculation_basis || data.calculationBasis || (Number(data.fixed_gross) > 0 && !data.amount ? 'Gross' : 'CTC');
      const targetAmount = Number(data.amount ?? (calculationBasis === 'Gross' ? data.fixed_gross : (data.annual_ctc || data.fixed_gross * 12))) || 0;
      const isMonthly = data.isMonthly !== undefined
        ? Boolean(data.isMonthly)
        : (data.amount === undefined && Number(data.fixed_gross) > 0 && calculationBasis === 'Gross');

      const explicitOtherAnnual = data.other_fixed_allowances ?? data.otherFixedAllowances;
      const fixedAllowanceAnnual = explicitOtherAnnual !== undefined
        ? Number(explicitOtherAnnual)
        : (Number(data.conveyance || 0) + Number(data.medical_allowance || 0) + Number(data.performance_allowance || 0)) * 12;

      const resolvedPfCap = pfCeiling
        ? Number(data.pf_wage_limit ?? data.pfWageLimit ?? activeRule.pf_wage_ceiling ?? 15000)
        : (data.pf_wage_limit !== undefined || data.pfWageLimit !== undefined ? pfWageLimit : 0);

      const calc = await payrollRuleService.calculateWithGlobalRules(
        {
          basis: calculationBasis,
          amount: targetAmount,
          isMonthly,
          state,
          wagesCategory,
          minimumWage: activeRule.enforce_min_wage_floor ? minWage : 0,
          basicPct: Number(data.basic_pct ?? activeRule.basic_pct ?? 0.50),
          isMetro,
          hraApplicable,
          hraPct,
          otherFixedAllowances: fixedAllowanceAnnual,
          pfApplicable,
          pfCeiling,
          pfWageLimit: resolvedPfCap,
          employerPfPct: pfEmployerRate,
          employeePfPct: pfEmployeeRate,
          esicApplicable,
          esicCalcBase,
          esicWageLimit,
          employerEsicPct: esicEmployerRate,
          employeeEsicPct: esicEmployeeRate,
          gratuityApplicable,
          gratuityPct: Number(data.gratuity_pct ?? activeRule.gratuity_rate ?? 0.0481),
          bonusApplicable,
          bonusPct: Number(data.bonus_pct ?? activeRule.bonus_rate ?? 0.0833),
          ptApplicable,
          gender: emp.gender || 'All',
          tdsMonthly: Number(data.tds_monthly ?? 0),
          lwfMonthly: Number(data.lwf_monthly ?? 0),
          loanEmiMonthly: Number(data.loan_emi_monthly ?? 0),
          otherDeductionsMonthly: Number(data.other_deductions_monthly ?? 0),
          currentTakeHome: Number(data.current_take_home ?? 0),
          applyBrackets: data.apply_brackets !== undefined ? Boolean(data.apply_brackets) : syncWithGlobalRules,
        },
        activeRule,
        { ptSlabs, skipDbLookup: true }
      );

      return {
        payload: {
          structure_mode: 'standard',
          sync_with_global_rules: syncWithGlobalRules,
          rule_config_version: activeRule.version,
          calculation_basis: calculationBasis,
          state,
          wages_category: wagesCategory,
          minimum_wage: minWage,
          is_metro: isMetro,
          basic_pct: Number(data.basic_pct ?? activeRule.basic_pct ?? 0.50),
          hra_pct: hraPct,
          hra_applicable: hraApplicable,
          annual_ctc: calc.annual.ctc,
          fixed_gross: calc.monthly.gross,
          basic_salary: calc.monthly.basic,
          hra: calc.monthly.hra,
          special_allowance: calc.monthly.specialAllowance,
          other_allowance: calc.monthly.otherFixed,
          conveyance: Number(data.conveyance || 0),
          medical_allowance: Number(data.medical_allowance || 0),
          performance_allowance: Number(data.performance_allowance || 0),
          pf_applicable: calc.meta.pfApplicable,
          pf_ceiling: pfCeiling,
          pf_wage_limit: resolvedPfCap,
          pf_contribution_mode: pfContributionMode,
          pf_employee_rate: pfEmployeeRate,
          pf_employer_rate: pfEmployerRate,
          esic_applicable: calc.meta.esicApplicable,
          esic_calc_base: esicCalcBase,
          esic_wage_limit: esicWageLimit,
          esic_contribution_mode: esicContributionMode,
          esic_employee_rate: esicEmployeeRate,
          esic_employer_rate: esicEmployerRate,
          gratuity_applicable: calc.meta.gratuityApplicable,
          gratuity_pct: Number(data.gratuity_pct ?? activeRule.gratuity_rate ?? 0.0481),
          gratuity_amount: calc.annual.gratuity,
          bonus_applicable: calc.meta.bonusApplicable,
          bonus_pct: Number(data.bonus_pct ?? activeRule.bonus_rate ?? 0.0833),
          statutory_bonus: calc.annual.statutoryBonus,
          exgratia_bonus: calc.annual.exgratiaBonus,
          pt_applicable: calc.meta.ptApplicable,
          pt_amount: calc.monthly.pt,
          tds_monthly: Number(data.tds_monthly || 0),
          lwf_monthly: Number(data.lwf_monthly || 0),
          loan_emi_monthly: Number(data.loan_emi_monthly || 0),
          other_deductions_monthly: Number(data.other_deductions_monthly || 0),
          net_take_home: calc.monthly.netTakeHome,
          current_take_home: Number(data.current_take_home || 0),
          effective_work_days: Number(data.effective_work_days || activeRule.default_work_days || 26),
        },
        compliance: calc.meta.compliance,
        breakdown: calc,
      };
    }

    // Manual Mode: validate every statutory rule strictly against Active Global Rule Policy
    const manualBasicPct = Number(data.basic_pct ?? activeRule.basic_pct ?? 0.50);
    const manualGratRate = Number(data.gratuity_pct ?? activeRule.gratuity_rate ?? 0.0481);
    const manualBonusRate = Number(data.bonus_pct ?? activeRule.bonus_rate ?? 0.0833);
    const resolvedManualPfCap = pfCeiling
      ? Number(activeRule.pf_wage_ceiling ?? 15000)
      : (data.pf_wage_limit !== undefined || data.pfWageLimit !== undefined ? pfWageLimit : 0);

    const basic = round2(Number(data.basic_salary) || 0);
    const hra = hraApplicable ? round2(Number(data.hra ?? Math.round(basic * hraPct))) : 0;
    const conveyance = round2(Number(data.conveyance) || 0);
    const medical = round2(Number(data.medical_allowance) || 0);
    const special = round2(Number(data.special_allowance) || 0);
    const performance = round2(Number(data.performance_allowance) || 0);
    const other = round2(Number(data.other_allowance) || 0);
    const gross = Number(data.fixed_gross) > 0
      ? round2(Number(data.fixed_gross))
      : round2(basic + hra + conveyance + medical + special + performance + other);

    const balancedSpecial = data.special_allowance !== undefined
      ? special
      : Math.max(0, round2(gross - (basic + hra + conveyance + medical + performance + other)));

    const pfBase = resolvedManualPfCap > 0
      ? Math.min(basic, resolvedManualPfCap)
      : basic;
    const empPf = pfApplicable && ['shared', 'employee_only'].includes(pfContributionMode)
      ? round2(pfBase * pfEmployeeRate)
      : 0;
    const erPf = pfApplicable && ['shared', 'employer_only'].includes(pfContributionMode)
      ? round2(pfBase * pfEmployerRate)
      : 0;

    const esicBase = esicCalcBase.toLowerCase() === 'gross' ? gross : basic;
    const esicWithinCeiling = esicWageLimit <= 0 || gross <= esicWageLimit;
    const empEsic = esicApplicable && esicWithinCeiling && ['shared', 'employee_only'].includes(esicContributionMode)
      ? round2(esicBase * esicEmployeeRate)
      : 0;
    const erEsic = esicApplicable && esicWithinCeiling && ['shared', 'employer_only'].includes(esicContributionMode)
      ? round2(esicBase * esicEmployerRate)
      : 0;

    const gratuityAnnual = gratuityApplicable ? round2(basic * 12 * manualGratRate) : 0;
    const monthlyCtc = round2(gross + erPf + erEsic + (gratuityAnnual / 12));
    const annualCtc = Number(data.annual_ctc) > 0 ? round2(Number(data.annual_ctc)) : round2(monthlyCtc * 12);
    const ptMonthly = !ptApplicable
      ? 0
      : calculateProfessionalTax(gross, state, emp.gender || 'All', ptSlabs);

    const tdsMonthly = Number(data.tds_monthly || 0);
    const lwfMonthly = Number(data.lwf_monthly || 0);
    const loanEmiMonthly = Number(data.loan_emi_monthly || 0);
    const otherDedMonthly = Number(data.other_deductions_monthly || 0);
    const netTakeHome = round2(gross - empPf - empEsic - ptMonthly - tdsMonthly - lwfMonthly - loanEmiMonthly - otherDedMonthly);

    const compliance = validateSalaryCompliance({
      ctcMonthly: round2(annualCtc / 12),
      grossMonthly: gross,
      basicMonthly: basic,
      hraMonthly: hra,
      specialMonthly: round2(gross - (basic + hra + conveyance + medical + performance + other)),
      minimumWageMonthly: activeRule.enforce_min_wage_floor ? minWage : 0,
      isMetro,
      hraApplicable,
      pfApplicable,
      esicApplicable,
      esicWageLimit,
      state,
      ptApplicable,
      ptMonthly,
      basicPct: manualBasicPct,
      hraMetroPct: activeRule.hra_metro_pct,
      hraNonMetroPct: activeRule.hra_non_metro_pct,
    });

    if (!compliance.compliant) {
      throw new AppError(compliance.issues[0], 400);
    }

    return {
      payload: {
        structure_mode: 'manual',
        sync_with_global_rules: false,
        rule_config_version: activeRule.version,
        calculation_basis: 'CTC',
        state,
        wages_category: wagesCategory,
        minimum_wage: minWage,
        is_metro: isMetro,
        basic_pct: round2(annualCtc > 0 ? (basic * 12) / annualCtc : manualBasicPct),
        hra_pct: hraPct,
        hra_applicable: hraApplicable,
        annual_ctc: annualCtc,
        fixed_gross: gross,
        basic_salary: basic,
        hra,
        special_allowance: balancedSpecial,
        other_allowance: other,
        conveyance,
        medical_allowance: medical,
        performance_allowance: performance,
        pf_applicable: pfApplicable,
        pf_ceiling: pfCeiling,
        pf_wage_limit: resolvedManualPfCap,
        pf_contribution_mode: pfContributionMode,
        pf_employee_rate: pfEmployeeRate,
        pf_employer_rate: pfEmployerRate,
        esic_applicable: esicApplicable,
        esic_calc_base: esicCalcBase,
        esic_wage_limit: esicWageLimit,
        esic_contribution_mode: esicContributionMode,
        esic_employee_rate: esicEmployeeRate,
        esic_employer_rate: esicEmployerRate,
        gratuity_applicable: gratuityApplicable,
        gratuity_pct: manualGratRate,
        gratuity_amount: gratuityAnnual,
        bonus_applicable: bonusApplicable,
        bonus_pct: manualBonusRate,
        pt_applicable: ptApplicable,
        pt_amount: ptMonthly,
        tds_monthly: tdsMonthly,
        lwf_monthly: lwfMonthly,
        loan_emi_monthly: loanEmiMonthly,
        other_deductions_monthly: otherDedMonthly,
        net_take_home: netTakeHome,
        current_take_home: Number(data.current_take_home || 0),
        effective_work_days: Number(data.effective_work_days || activeRule.default_work_days || 26),
      },
      compliance,
      breakdown: null,
    };
  }

  async _notifyManagement(emp, reqRecord) {
    try {
      const mgmtUsers = await Employee.findAll({
        where: {
          status: 'active',
          role: { [Op.in]: ['super_admin', 'admin'] },
        },
        attributes: ['id'],
      });
      for (const m of mgmtUsers) {
        await notificationService.createNotification(
          m.id,
          'Salary Structure Approval Needed',
          `Salary change requested for ${emp.name} (${emp.emp_code}). Reason: ${reqRecord.reason}`,
          'warning',
          'payroll',
          '/payroll'
        );
      }
    } catch (e) {
      logger.warn(`Failed to notify management for salary change request ${reqRecord.id}: ${e.message}`);
    }
  }

  async _applyApprovedStructure(request, approverId, managementRemarks = '', t) {
    const emp = await Employee.findByPk(request.employee_id, { transaction: t });
    if (!emp) throw new AppError('Employee not found', 404);

    const p = request.proposed_payload || {};
    const effectiveFrom = request.effective_from || new Date().toISOString().split('T')[0];

    const current = await this._getActiveStructure(emp.id, t);
    if (current) {
      await current.update({ effective_to: effectiveFrom, updated_by: approverId }, { transaction: t });
    }

    const newStructure = await SalaryStructure.create({
      employee_id: emp.id,
      ...p,
      effective_from: effectiveFrom,
      effective_to: null,
      change_reason: request.reason,
      created_by: request.requested_by,
      updated_by: approverId,
    }, { transaction: t });

    const prevGross = current ? Number(current.fixed_gross) : Number(emp.fixed_gross || 0) || null;
    const prevBasic = current ? Number(current.basic_salary) : Number(emp.basic_salary || 0) || null;

    await SalaryRevision.create({
      employee_id: emp.id,
      previous_gross: prevGross,
      new_gross: Number(p.fixed_gross || 0),
      previous_basic: prevBasic,
      new_basic: Number(p.basic_salary || 0),
      revision_type: prevGross ? (request.change_type === 'promotion' ? SALARY_REVISION_TYPES.PROMOTION : request.change_type === 'correction' ? SALARY_REVISION_TYPES.CORRECTION : SALARY_REVISION_TYPES.APPRAISAL) : SALARY_REVISION_TYPES.INITIAL,
      effective_date: effectiveFrom,
      remarks: `${request.reason}${managementRemarks ? ` | Mgmt: ${managementRemarks}` : ''}`,
      approved_by: approverId,
    }, { transaction: t });

    await emp.update({
      fixed_gross: Number(p.fixed_gross || 0),
      basic_salary: Number(p.basic_salary || 0),
      performance_allowance: Number(p.performance_allowance || 0),
      annual_ctc: Number(p.annual_ctc || 0),
      hra_applicable: p.hra_applicable !== false,
      pf_applicable: Boolean(p.pf_applicable),
      pf_ceiling: Boolean(p.pf_ceiling),
      pf_contribution_mode: p.pf_contribution_mode || 'shared',
      esic_applicable: Boolean(p.esic_applicable),
      esic_contribution_mode: p.esic_contribution_mode || 'shared',
    }, { transaction: t });

    await request.update({
      status: 'approved',
      approved_by: approverId,
      approved_at: new Date(),
      management_remarks: managementRemarks || null,
    }, { transaction: t });

    return newStructure;
  }

  async submitChangeRequest(employeeId, data = {}, requesterId, options = {}) {
    const reason = String(data.reason || data.change_reason || data.remarks || '').trim();
    if (reason.length < 5) {
      throw new AppError('Mandatory reason for salary/component change (at least 5 characters) is required.', 400);
    }

    const emp = await Employee.findByPk(employeeId, {
      include: [{ model: Office, as: 'office' }],
    });
    if (!emp) throw new AppError('Employee not found', 404);

    const existingPending = await SalaryChangeRequest.findOne({
      where: { employee_id: employeeId, status: 'pending_approval' },
    });
    if (existingPending) {
      throw new AppError('A salary/component change request is already pending management approval for this employee.', 409);
    }

    const activeStruct = await this._getActiveStructure(employeeId);
    const currentSnapshot = this._buildSnapshot(emp, activeStruct);
    const computed = await this.computeProposedStructure(emp, data);
    const effectiveFrom = data.effective_from || new Date().toISOString().split('T')[0];
    const changeType = ['ctc_revision', 'component_adjustment', 'statutory_update', 'promotion', 'correction'].includes(data.change_type)
      ? data.change_type
      : (data.structure_mode === 'manual' ? 'component_adjustment' : 'ctc_revision');

    const canDirectApprove = Boolean(
      options.isManagementApprover &&
      data.apply_immediately !== false
    );

    let createdRequest;
    let appliedStructure = null;
    await sequelize.transaction(async (t) => {
      createdRequest = await SalaryChangeRequest.create({
        employee_id: employeeId,
        current_structure_id: activeStruct?.id || null,
        change_type: changeType,
        reason,
        effective_from: effectiveFrom,
        current_snapshot: currentSnapshot,
        proposed_payload: computed.payload,
        compliance_status: computed.compliance,
        status: 'pending_approval',
        requested_by: requesterId,
        requested_at: new Date(),
      }, { transaction: t });

      if (canDirectApprove) {
        appliedStructure = await this._applyApprovedStructure(
          createdRequest,
          requesterId,
          data.management_remarks || 'Management direct execution with recorded reason',
          t
        );
      }
    });

    if (!canDirectApprove) {
      await this._notifyManagement(emp, createdRequest);
    }

    return {
      pending_approval: !canDirectApprove,
      request: createdRequest,
      structure: appliedStructure,
      compliance: computed.compliance,
    };
  }

  async approveChangeRequest(requestId, approverId, managementRemarks = '', approverRoleInfo = {}) {
    const request = await SalaryChangeRequest.findByPk(requestId);
    if (!request) throw new AppError('Salary change request not found', 404);
    if (request.status !== 'pending_approval') {
      throw new AppError(`Request is already ${request.status}`, 400);
    }

    const isSuperAdmin = String(approverRoleInfo.role || '').toLowerCase() === 'super_admin' ||
      String(approverRoleInfo.roleName || '').toUpperCase() === 'SUPER_ADMIN';

    if (Number(request.requested_by) === Number(approverId) && !isSuperAdmin) {
      throw new AppError('Only Super Admin or another Management approver can approve this salary change request.', 403);
    }

    let appliedStructure;
    await sequelize.transaction(async (t) => {
      appliedStructure = await this._applyApprovedStructure(request, approverId, managementRemarks, t);
    });

    try {
      await notificationService.createNotification(
        request.requested_by,
        'Salary Change Request Approved',
        `Your salary change request #${request.id} has been approved by Management.`,
        'success',
        'payroll',
        '/payroll'
      );
    } catch (_) {}

    return { request, structure: appliedStructure };
  }

  async rejectChangeRequest(requestId, rejecterId, rejectionReason = '') {
    const cleanReason = String(rejectionReason || '').trim();
    if (!cleanReason) {
      throw new AppError('Rejection reason is required.', 400);
    }
    const request = await SalaryChangeRequest.findByPk(requestId);
    if (!request) throw new AppError('Salary change request not found', 404);
    if (request.status !== 'pending_approval') {
      throw new AppError(`Request is already ${request.status}`, 400);
    }

    await request.update({
      status: 'rejected',
      approved_by: rejecterId,
      approved_at: new Date(),
      rejection_reason: cleanReason,
    });

    try {
      await notificationService.createNotification(
        request.requested_by,
        'Salary Change Request Rejected',
        `Salary change request #${request.id} was declined by Management. Reason: ${cleanReason}`,
        'error',
        'payroll',
        '/payroll'
      );
    } catch (_) {}

    return request;
  }

  async listChangeRequests({ status, employee_id } = {}) {
    const where = {};
    if (status && status !== 'ALL') where.status = status;
    if (employee_id) where.employee_id = Number(employee_id);

    return await SalaryChangeRequest.findAll({
      where,
      include: [
        { model: Employee, as: 'employee', attributes: ['id', 'emp_code', 'name', 'designation', 'department'] },
        { model: Employee, as: 'requester', attributes: ['id', 'emp_code', 'name', 'role'] },
        { model: Employee, as: 'approver', attributes: ['id', 'emp_code', 'name', 'role'] },
      ],
      order: [['created_at', 'DESC'], ['id', 'DESC']],
    });
  }
}

module.exports = new SalaryChangeService();
