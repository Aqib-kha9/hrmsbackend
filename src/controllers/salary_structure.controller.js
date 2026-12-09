const {
  Employee,
  Office,
  Company,
  SalaryStructure,
  MinimumWage,
  ProfessionalTaxSlab,
  sequelize,
} = require('../models');
const {
  calculateSalaryStructure,
  calculateProfessionalTax,
  validateSalaryCompliance,
  isMetroLocation,
  round2,
} = require('../utils/salaryCalculatorEngine');
const logger = require('../utils/logger');
const XLSX = require('xlsx');

class SalaryStructureController {
  _pickActiveStructure(emp) {
    const list = Array.isArray(emp?.salaryStructures) ? [...emp.salaryStructures] : [];
    if (list.length === 0) return null;
    list.sort((a, b) => {
      const aTime = a.effective_from ? new Date(a.effective_from).getTime() : 0;
      const bTime = b.effective_from ? new Date(b.effective_from).getTime() : 0;
      if (bTime !== aTime) return bTime - aTime;
      return (b.id || 0) - (a.id || 0);
    });
    return list.find((s) => s.effective_to == null) || list[0];
  }
  /**
   * POST /api/v1/payroll/calculate-ctc
   * Stateless simulator endpoint
   */
  async calculateCTC(req, res, next) {
    try {
      const payrollRuleService = require('../services/payroll_rule.service');
      const result = await payrollRuleService.calculateWithGlobalRules(req.body || {});
      return res.status(200).json({
        success: true,
        data: result,
      });
    } catch (err) {
      logger.error('Error calculating CTC structure:', err);
      next(err);
    }
  }

  /**
   * GET /api/v1/payroll/minimum-wages
   */
  async getMinimumWages(req, res, next) {
    try {
      const records = await MinimumWage.findAll({
        where: { is_active: true },
        order: [['state', 'ASC'], ['monthly_wage', 'ASC']],
      });

      const states = [...new Set(records.map((r) => r.state))];
      const categories = [...new Set(records.map((r) => r.wages_category))];

      return res.status(200).json({
        success: true,
        data: {
          records,
          states,
          categories,
        },
      });
    } catch (err) {
      logger.error('Error fetching minimum wages:', err);
      next(err);
    }
  }

  /**
   * POST /api/v1/payroll/minimum-wages
   * Upsert minimum wage
   */
  async updateMinimumWage(req, res, next) {
    try {
      const { state, wages_category, monthly_wage, remark, effective_from } = req.body;
      if (!state || !wages_category || monthly_wage === undefined) {
        return res.status(400).json({ success: false, message: 'State, category, and monthly wage are required' });
      }

      const [record, created] = await MinimumWage.findOrCreate({
        where: { state, wages_category },
        defaults: {
          monthly_wage,
          remark,
          effective_from,
          is_active: true,
        },
      });

      if (!created) {
        await record.update({
          monthly_wage,
          remark: remark || record.remark,
          effective_from: effective_from || record.effective_from,
        });
      }

      return res.status(200).json({
        success: true,
        message: created ? 'Minimum wage created' : 'Minimum wage updated',
        data: record,
      });
    } catch (err) {
      logger.error('Error updating minimum wage:', err);
      next(err);
    }
  }

  /**
   * GET /api/v1/payroll/pt-slabs
   */
  async getPTSlabs(req, res, next) {
    try {
      const records = await ProfessionalTaxSlab.findAll({
        order: [['state', 'ASC'], ['gender', 'ASC'], ['salary_from', 'ASC']],
      });

      return res.status(200).json({
        success: true,
        data: records,
      });
    } catch (err) {
      logger.error('Error fetching PT slabs:', err);
      next(err);
    }
  }

  /**
   * POST /api/v1/payroll/pt-slabs
   */
  async upsertPTSlab(req, res, next) {
    try {
      const { id, state, state_short, gender = 'All', salary_from = 0, salary_to = null, monthly_tax = 0, yearly_tax = 0, is_applicable = true } = req.body;
      if (!state || !state_short) {
        return res.status(400).json({ success: false, message: 'State name and state short code are required' });
      }
      let record;
      if (id) {
        record = await ProfessionalTaxSlab.findByPk(id);
        if (!record) return res.status(404).json({ success: false, message: 'PT slab not found' });
        await record.update({ state, state_short: state_short.toUpperCase(), gender, salary_from, salary_to: salary_to === '' ? null : salary_to, monthly_tax, yearly_tax, is_applicable });
      } else {
        record = await ProfessionalTaxSlab.create({ state, state_short: state_short.toUpperCase(), gender, salary_from, salary_to: salary_to === '' ? null : salary_to, monthly_tax, yearly_tax, is_applicable });
      }
      return res.status(200).json({ success: true, message: id ? 'PT slab updated' : 'PT slab created', data: record });
    } catch (err) {
      logger.error('Error upserting PT slab:', err);
      next(err);
    }
  }

  /**
   * DELETE /api/v1/payroll/pt-slabs/:id
   */
  async deletePTSlab(req, res, next) {
    try {
      const slab = await ProfessionalTaxSlab.findByPk(req.params.id);
      if (!slab) return res.status(404).json({ success: false, message: 'PT slab not found' });
      await slab.destroy();
      return res.status(200).json({ success: true, message: 'PT slab deleted' });
    } catch (err) {
      logger.error('Error deleting PT slab:', err);
      next(err);
    }
  }

  /**
   * GET /api/v1/payroll/salary-structures
   * Company-wide employee salary structures (matching 83-column roster)
   */
  async getSalaryStructures(req, res, next) {
    try {
      const { search, company_id, office_id, state } = req.query;

      const employeeWhere = { status: 'active' };
      if (company_id) employeeWhere.company_id = company_id;
      if (office_id) employeeWhere.office_id = office_id;

      const employees = await Employee.findAll({
        where: employeeWhere,
        include: [
          { model: Office, as: 'office' },
          { model: Company, as: 'company' },
          {
            model: SalaryStructure,
            as: 'salaryStructures',
            where: { effective_to: null },
            required: false,
          },
        ],
        order: [['name', 'ASC']],
      });

      const payrollRuleService = require('../services/payroll_rule.service');
      const [ptSlabs, minWages, activeRule] = await Promise.all([
        ProfessionalTaxSlab.findAll({ raw: true }),
        MinimumWage.findAll({ raw: true }),
        payrollRuleService.getActiveRuleConfig(),
      ]);

      const roster = employees.map((emp) => {
        const struct = this._pickActiveStructure(emp);
        const empState = struct?.state || emp.office?.state || 'MP';
        const empCat = struct?.wages_category || 'Skilled';

        // Find applicable minimum wage
        const matchedMW = minWages.find(
          (m) => m.state.toUpperCase() === empState.toUpperCase() && m.wages_category.toUpperCase() === empCat.toUpperCase()
        );
        const minWageMonthly = matchedMW ? Number(matchedMW.monthly_wage) : Number(struct?.minimum_wage || 0);

        // Derive live calculation synced with Global Rule Hub
        const resolvedIsMetro = Boolean(struct?.is_metro ?? emp.office?.is_metro ?? isMetroLocation(emp.office?.city || emp.office?.name));
        const resolvedHraPct = struct?.hra_applicable === false ? 0 : (struct?.hra_pct != null ? Number(struct.hra_pct) : (resolvedIsMetro ? activeRule.hra_metro_pct : activeRule.hra_non_metro_pct));
        const pfCeilingFlag = struct?.pf_ceiling ?? emp.pf_ceiling ?? activeRule.pf_enforce_ceiling_default;
        const resolvedPfLimit = pfCeilingFlag ? Number(struct?.pf_wage_limit || activeRule.pf_wage_ceiling || 15000) : 0;
        const ctcAnnual = Number(struct?.annual_ctc || 0);
        const calc = calculateSalaryStructure({
          basis: struct?.calculation_basis || 'CTC',
          amount: ctcAnnual > 0 ? ctcAnnual : Number(struct?.fixed_gross || 0) * 12,
          isMonthly: false,
          state: empState,
          wagesCategory: empCat,
          minimumWage: activeRule.enforce_min_wage_floor ? minWageMonthly : 0,
          basicPct: Number(struct?.basic_pct || activeRule.basic_pct || 0.50),
          isMetro: resolvedIsMetro,
          hraApplicable: struct?.hra_applicable !== false,
          hraPct: resolvedHraPct,
          pfApplicable: Boolean(struct?.pf_applicable),
          pfWageLimit: resolvedPfLimit,
          employerPfPct: Number(struct?.pf_employer_rate ?? activeRule.pf_employer_rate ?? 0.13),
          employeePfPct: Number(struct?.pf_employee_rate ?? activeRule.pf_employee_rate ?? 0.12),
          esicApplicable: Boolean(struct?.esic_applicable),
          esicCalcBase: struct?.esic_calc_base || activeRule.esic_calc_base_default || 'Gross',
          esicWageLimit: Number(struct?.esic_wage_limit || activeRule.esic_wage_ceiling || 21000),
          employerEsicPct: Number(struct?.esic_employer_rate ?? activeRule.esic_employer_rate ?? 0.0325),
          employeeEsicPct: Number(struct?.esic_employee_rate ?? activeRule.esic_employee_rate ?? 0.0075),
          gratuityApplicable: Boolean(struct?.gratuity_applicable ?? activeRule.gratuity_enabled_default),
          gratuityPct: Number(struct?.gratuity_pct ?? activeRule.gratuity_rate ?? 0.0481),
          bonusApplicable: Boolean(struct?.bonus_applicable),
          bonusPct: Number(struct?.bonus_pct ?? activeRule.bonus_rate ?? 0.0833),
          ptApplicable: Boolean(struct?.pt_applicable ?? activeRule.pt_enabled_default),
          gender: emp.gender || 'All',
          tdsMonthly: Number(struct?.tds_monthly || 0),
          lwfMonthly: Number(struct?.lwf_monthly || 0),
          loanEmiMonthly: Number(struct?.loan_emi_monthly || 0),
          otherDeductionsMonthly: Number(struct?.other_deductions_monthly || 0),
          currentTakeHome: Number(struct?.current_take_home || 0),
          customPtSlabs: ptSlabs,
        });

        const isManual = struct?.structure_mode === 'manual';
        const storedBasic = isManual && Number(struct?.basic_salary) > 0 ? Number(struct.basic_salary) : calc.monthly.basic;
        const storedHra = isManual && struct?.hra != null ? Number(struct.hra) : calc.monthly.hra;
        const storedSpecial = isManual && struct?.special_allowance != null ? Number(struct.special_allowance) : calc.monthly.specialAllowance;
        const storedGross = isManual && Number(struct?.fixed_gross) > 0 ? Number(struct.fixed_gross) : calc.monthly.gross;

        return {
          employeeId: emp.id,
          empCode: emp.emp_code,
          name: emp.name,
          designation: emp.designation,
          companyName: emp.company?.name || 'BP Marketing',
          companyId: emp.company_id,
          officeName: emp.office?.name || 'Indore HQ',
          officeId: emp.office_id,
          state: empState,
          isMetro: resolvedIsMetro,
          hraPct: resolvedHraPct,
          hraApplicable: struct?.hra_applicable !== false,
          structureMode: struct?.structure_mode || 'standard',
          syncWithGlobalRules: struct?.sync_with_global_rules !== false && struct?.structure_mode !== 'manual',
          ruleConfigVersion: Number(struct?.rule_config_version || 1),
          wagesCategory: empCat,
          minimumWageMonthly: minWageMonthly,
          structureId: struct?.id || null,
          calculationBasis: struct?.calculation_basis || 'CTC',
          annualCTC: calc.annual.ctc,
          monthlyCTC: calc.monthly.ctc,
          annualGross: round2(storedGross * 12),
          monthlyGross: storedGross,
          annualBasic: round2(storedBasic * 12),
          monthlyBasic: storedBasic,
          annualHra: round2(storedHra * 12),
          monthlyHra: storedHra,
          annualSpecialAllowance: round2(storedSpecial * 12),
          monthlySpecialAllowance: storedSpecial,
          employerPfAnnual: calc.annual.employerPf,
          employerEsicAnnual: calc.annual.employerEsic,
          gratuityAnnual: calc.annual.gratuity,
          statutoryBonusAnnual: calc.annual.statutoryBonus,
          exgratiaBonusAnnual: calc.annual.exgratiaBonus,
          employeePfAnnual: calc.annual.employeePf,
          employeeEsicAnnual: calc.annual.employeeEsic,
          ptAnnual: calc.annual.pt,
          ptMonthly: calc.monthly.pt,
          ptApplicable: struct?.pt_applicable !== false,
          totalDeductionsAnnual: calc.annual.totalDeductions,
          netTakeHomeAnnual: calc.annual.netTakeHome,
          netTakeHomeMonthly: calc.monthly.netTakeHome,
          currentTakeHomeMonthly: Number(struct?.current_take_home || 0),
          differenceInTakeHome: calc.meta.differenceInTakeHome,
          basicCalculatedOn: isManual ? 'Manual Override' : calc.meta.basicCalculatedOn,
          isSpecialAllowanceNegative: calc.meta.isSpecialAllowanceNegative,
          pfApplicable: Boolean(struct?.pf_applicable),
          esicApplicable: Boolean(struct?.esic_applicable),
          bonusApplicable: Boolean(struct?.bonus_applicable),
          compliance: calc.meta.compliance,
        };
      });

      // Filter by search query if passed
      let filteredRoster = roster;
      if (search && search.trim()) {
        const q = search.trim().toLowerCase();
        filteredRoster = roster.filter(
          (r) =>
            r.name.toLowerCase().includes(q) ||
            r.empCode.toLowerCase().includes(q) ||
            r.designation.toLowerCase().includes(q) ||
            r.officeName.toLowerCase().includes(q)
        );
      }
      if (state) {
        filteredRoster = filteredRoster.filter((r) => r.state.toUpperCase() === state.toUpperCase());
      }

      return res.status(200).json({
        success: true,
        data: filteredRoster,
        total: filteredRoster.length,
      });
    } catch (err) {
      logger.error('Error fetching employee salary structures roster:', err);
      next(err);
    }
  }

  /**
   * PUT /api/v1/payroll/salary-structures/:employeeId
   * Submit or update an employee's salary structure (routes existing employees through Management Approval)
   */
  async updateEmployeeSalaryStructure(req, res, next) {
    try {
      const { employeeId } = req.params;
      const actorId = req.employee?.id || req.user?.id;
      const emp = await Employee.findByPk(employeeId);
      if (!emp) {
        return res.status(404).json({ success: false, message: 'Employee not found' });
      }

      const existing = await SalaryStructure.findOne({
        where: { employee_id: employeeId, effective_to: null },
      });

      const salaryChangeService = require('../services/salary_change.service');
      const { isSuperAdmin } = require('../middleware/rbac.middleware');
      const isMgmt = isSuperAdmin(req.employee) ||
        (req.employee?.permissions || []).includes('payroll:approve_salary_change');

      // Existing salary structure modifications MUST go through Management Approval with mandatory reason
      if (existing || Number(emp.fixed_gross || 0) > 0) {
        const result = await salaryChangeService.submitChangeRequest(employeeId, req.body, actorId, {
          isManagementApprover: isMgmt,
        });
        return res.status(result.pending_approval ? 202 : 200).json({
          success: true,
          pending_approval: result.pending_approval,
          message: result.pending_approval
            ? 'Salary change submitted for Management approval'
            : 'Salary structure updated with Management approval & reason logged',
          data: result,
        });
      }

      // First-time initial setup
      const t = await sequelize.transaction();
      try {
        const computed = await salaryChangeService.computeProposedStructure(emp, req.body, t);
        const resultRecord = await SalaryStructure.create({
          employee_id: employeeId,
          ...computed.payload,
          effective_from: req.body.effective_from || new Date().toISOString().split('T')[0],
          change_reason: req.body.reason || req.body.change_reason || 'Initial salary setup',
          created_by: actorId,
          updated_by: actorId,
        }, { transaction: t });

        await emp.update({
          fixed_gross: computed.payload.fixed_gross,
          basic_salary: computed.payload.basic_salary,
          annual_ctc: computed.payload.annual_ctc,
          pf_applicable: computed.payload.pf_applicable,
          esic_applicable: computed.payload.esic_applicable,
          hra_applicable: computed.payload.hra_applicable,
        }, { transaction: t });

        await t.commit();
        return res.status(200).json({
          success: true,
          pending_approval: false,
          message: 'Initial salary structure configured successfully',
          data: {
            structure: resultRecord,
            breakdown: computed.breakdown,
            compliance: computed.compliance,
          },
        });
      } catch (innerErr) {
        await t.rollback();
        throw innerErr;
      }
    } catch (err) {
      logger.error('Error updating employee salary structure:', err);
      next(err);
    }
  }

  async getSalaryChangeRequests(req, res, next) {
    try {
      const salaryChangeService = require('../services/salary_change.service');
      const { status, employee_id } = req.query;
      const list = await salaryChangeService.listChangeRequests({ status, employee_id });
      return res.status(200).json({ success: true, data: list });
    } catch (err) {
      logger.error('Error fetching salary change requests:', err);
      next(err);
    }
  }

  async submitSalaryChangeRequest(req, res, next) {
    try {
      const salaryChangeService = require('../services/salary_change.service');
      const { employeeId } = req.params;
      const actorId = req.employee?.id || req.user?.id;
      const { isSuperAdmin } = require('../middleware/rbac.middleware');
      const isMgmt = isSuperAdmin(req.employee) ||
        (req.employee?.permissions || []).includes('payroll:approve_salary_change');
      const result = await salaryChangeService.submitChangeRequest(employeeId, req.body, actorId, {
        isManagementApprover: isMgmt,
      });
      return res.status(result.pending_approval ? 202 : 200).json({
        success: true,
        pending_approval: result.pending_approval,
        message: result.pending_approval
          ? 'Salary change request submitted for Management approval'
          : 'Salary change approved and applied by Management',
        data: result,
      });
    } catch (err) {
      logger.error('Error submitting salary change request:', err);
      next(err);
    }
  }

  async approveSalaryChangeRequest(req, res, next) {
    try {
      const salaryChangeService = require('../services/salary_change.service');
      const { id } = req.params;
      const actorId = req.employee?.id || req.user?.id;
      const result = await salaryChangeService.approveChangeRequest(
        id,
        actorId,
        req.body?.management_remarks || req.body?.remarks || '',
        {
          role: req.employee?.role,
          roleName: req.employee?.roleDetails?.name,
        }
      );
      return res.status(200).json({
        success: true,
        message: 'Salary change approved and applied to active employee structure',
        data: result,
      });
    } catch (err) {
      logger.error('Error approving salary change request:', err);
      next(err);
    }
  }

  async rejectSalaryChangeRequest(req, res, next) {
    try {
      const salaryChangeService = require('../services/salary_change.service');
      const { id } = req.params;
      const actorId = req.employee?.id || req.user?.id;
      const result = await salaryChangeService.rejectChangeRequest(
        id,
        actorId,
        req.body?.rejection_reason || req.body?.reason || ''
      );
      return res.status(200).json({
        success: true,
        message: 'Salary change request rejected',
        data: result,
      });
    } catch (err) {
      logger.error('Error rejecting salary change request:', err);
      next(err);
    }
  }

  /**
   * POST /api/v1/payroll/salary-structures/import-client-excel
   * Upload & ingest Final_CTC_Structure_Calculator_Exgretia_Horizontal-1=.xlsx
   */
  async importClientExcel(req, res, next) {
    const t = await sequelize.transaction();
    try {
      if (!req.file && !req.body.filePath) {
        await t.rollback();
        return res.status(400).json({ success: false, message: 'Excel file is required' });
      }

      let workbook;
      if (req.file && req.file.buffer) {
        workbook = XLSX.read(req.file.buffer, { type: 'buffer' });
      } else {
        const filePath = req.file ? req.file.path : req.body.filePath;
        workbook = XLSX.readFile(filePath);
      }
      const sheetName = workbook.SheetNames[0]; // First sheet is CTC_Calculator
      const sheet = workbook.Sheets[sheetName];

      const rows = XLSX.utils.sheet_to_json(sheet, { header: 'A', range: 3 }); // Row 4 onwards
      const bcrypt = require('bcryptjs');
      const defaultPassword = await bcrypt.hash('Password@123', 10);

      // Default role & active global payroll rules
      const { Role } = require('../models');
      const payrollRuleService = require('../services/payroll_rule.service');
      const { isMetroLocation } = require('../utils/statutory.util');
      const employeeRole = await Role.findOne({ where: { name: 'EMPLOYEE' }, transaction: t });
      const activeRule = await payrollRuleService.getActiveRuleConfig().catch(() => null);
      const rBasicPct = Number(activeRule?.basic_pct ?? 0.50);
      const rHraMetro = Number(activeRule?.hra_metro_pct ?? 0.50);
      const rHraNonMetro = Number(activeRule?.hra_non_metro_pct ?? 0.40);
      const rPfEe = Number(activeRule?.pf_employee_rate ?? 0.12);
      const rPfEr = Number(activeRule?.pf_employer_rate ?? 0.13);
      const rPfCap = Number(activeRule?.pf_wage_ceiling ?? 15000);
      const rEsicEe = Number(activeRule?.esic_employee_rate ?? 0.0075);
      const rEsicEr = Number(activeRule?.esic_employer_rate ?? 0.0325);
      const rEsicCap = Number(activeRule?.esic_wage_ceiling ?? 21000);
      const rGratRate = Number(activeRule?.gratuity_rate ?? 0.0481);
      const rBonusRate = Number(activeRule?.bonus_rate ?? 0.0833);
      const rRuleVersion = Number(activeRule?.version ?? 1);

      let importedCount = 0;
      let matchedCount = 0;
      let createdCount = 0;

      for (const row of rows) {
        const empCodeRaw = row['B'] ? String(row['B']).trim() : '';
        const empName = row['C'] ? String(row['C']).trim() : '';
        if (!empName) continue;

        const designation = row['D'] ? String(row['D']).trim() : 'Executive';
        const locationName = row['E'] ? String(row['E']).trim() : 'Indore';
        const companyName = row['F'] ? String(row['F']).trim() : 'BP Marketing';
        const state = row['G'] ? String(row['G']).trim() : 'MP';
        const wagesCategory = row['H'] ? String(row['H']).trim() : 'Skilled';
        const minWage = Number(row['I']) || 0;
        const basis = row['J'] ? String(row['J']).trim() : 'CTC';
        const annualCTC = Number(row['AG']) || Number(row['K']) || 0;
        const monthlyGross = Number(row['BH']) || Number(row['L']) || 0;
        const monthlyBasic = Number(row['BI']) || 0;
        const monthlyHra = Number(row['BJ']) || 0;
        const monthlySpecial = Number(row['BL']) || 0;
        const pfApplicable = String(row['Q']).trim().toLowerCase() === 'yes';
        const esicApplicable = String(row['V']).trim().toLowerCase() === 'yes';
        const defaultEsicBase = activeRule?.esic_calc_base_default || activeRule?.esic_calc_base || 'Gross';
        const rawEsicBase = String(row['W'] || '').trim().toLowerCase();
        const esicBase = rawEsicBase === 'gross' ? 'Gross' : (rawEsicBase === 'basic' ? 'Basic' : defaultEsicBase);
        const bonusApplicable = String(row['T']).trim().toLowerCase() === 'yes';
        const ptMonthly = Number(row['BP']) || Number(row['AA']) || 0;
        const netTakeHome = Number(row['BV']) || Number(row['BA']) / 12 || 0;
        const currentTakeHome = Number(row['CD']) || 0;
        const rowIsMetro = isMetroLocation(`${locationName} ${state}`);

        // 1. Find or create Company
        let [company] = await Company.findOrCreate({
          where: { name: companyName },
          defaults: {
            name: companyName,
            code: companyName.split(' ').map((w) => w[0]).join('').toUpperCase() || 'BPM',
            city: locationName,
            state: state === 'MP' ? 'Madhya Pradesh' : state,
            is_active: true,
          },
          transaction: t,
        });

        // 2. Find or create Office
        let office = await Office.findOne({
          where: { company_id: company.id, city: locationName },
          transaction: t,
        });

        if (!office) {
          const codeSuffix = Math.random().toString(36).substring(2, 6).toUpperCase();
          const cleanLoc = locationName.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toUpperCase();
          office = await Office.create(
            {
              company_id: company.id,
              name: `${companyName} — ${locationName}`,
              code: `LOC-${company.id}-${cleanLoc}-${codeSuffix}`,
              city: locationName,
              state: state === 'MP' ? 'Madhya Pradesh' : state,
              is_metro: rowIsMetro,
              latitude: 22.7196,
              longitude: 75.8577,
              radius_meters: 500,
            },
            { transaction: t }
          );
        }

        // 3. Find or create Employee
        const empCode = empCodeRaw || `BPM${String(1000 + matchedCount + createdCount).padStart(4, '0')}`;
        let employee = await Employee.findOne({
          where: { emp_code: empCode },
          transaction: t,
        });

        if (!employee && empName) {
          employee = await Employee.findOne({
            where: { name: empName },
            transaction: t,
          });
        }

        if (!employee) {
          const cleanEmailSlug = empName.toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '');
          const cleanEmpCode = empCode.toLowerCase().replace(/[^a-z0-9]/g, '');
          const email = `${cleanEmailSlug}.${cleanEmpCode}@bpmarketing.com`;

          employee = await Employee.create(
            {
              emp_code: empCode,
              name: empName,
              email,
              password: defaultPassword,
              designation,
              department: 'Operations',
              role_id: employeeRole?.id || null,
              role: 'employee',
              status: 'active',
              company_id: company.id,
              company_name: company.name,
              office_id: office.id,
              location: locationName,
              fixed_gross: monthlyGross,
              basic_salary: monthlyBasic,
              annual_ctc: annualCTC,
              pf_applicable: pfApplicable,
              pf_ceiling: Number(row['R']) > 0 ? true : (activeRule?.pf_enforce_ceiling_default !== false),
              pf_employee_rate: Number(row['P']) || rPfEe,
              pf_employer_rate: Number(row['O']) || rPfEr,
              esic_applicable: esicApplicable,
              esic_employee_rate: Number(row['Y']) || rEsicEe,
              esic_employer_rate: Number(row['X']) || rEsicEr,
              hra_applicable: true,
              pt_applicable: true,
            },
            { transaction: t }
          );
          createdCount++;
        } else {
          matchedCount++;
          await employee.update(
            {
              designation: designation || employee.designation,
              company_id: company.id,
              company_name: company.name,
              office_id: office.id,
              location: locationName,
              fixed_gross: monthlyGross || employee.fixed_gross,
              basic_salary: monthlyBasic || employee.basic_salary,
              annual_ctc: annualCTC || employee.annual_ctc,
              pf_applicable: pfApplicable,
              esic_applicable: esicApplicable,
            },
            { transaction: t }
          );
        }

        // 4. Upsert active SalaryStructure
        const existing = await SalaryStructure.findOne({
          where: { employee_id: employee.id, effective_to: null },
          transaction: t,
        });

        const structData = {
          employee_id: employee.id,
          calculation_basis: basis,
          state,
          is_metro: office?.is_metro ?? rowIsMetro,
          wages_category: wagesCategory,
          minimum_wage: minWage,
          basic_pct: Number(row['M']) || rBasicPct,
          hra_pct: Number(row['N']) || (rowIsMetro ? rHraMetro : rHraNonMetro),
          annual_ctc: annualCTC,
          fixed_gross: monthlyGross,
          basic_salary: monthlyBasic,
          hra: monthlyHra,
          special_allowance: monthlySpecial,
          pf_applicable: pfApplicable,
          pf_wage_limit: Number(row['R']) || rPfCap,
          pf_ceiling: Number(row['R']) > 0 ? true : (activeRule?.pf_enforce_ceiling_default !== false),
          pf_employee_rate: Number(row['P']) || rPfEe,
          pf_employer_rate: Number(row['O']) || rPfEr,
          gratuity_pct: Number(row['S']) || rGratRate,
          bonus_applicable: bonusApplicable,
          bonus_pct: Number(row['U']) || rBonusRate,
          esic_applicable: esicApplicable,
          esic_calc_base: esicBase,
          esic_wage_limit: Number(row['Z']) || rEsicCap,
          esic_employee_rate: Number(row['Y']) || rEsicEe,
          esic_employer_rate: Number(row['X']) || rEsicEr,
          sync_with_global_rules: true,
          rule_config_version: rRuleVersion,
          gratuity_applicable: true,
          gratuity_amount: Number(row['AJ']) || 0,
          bonus_applicable: bonusApplicable,
          statutory_bonus: Number(row['AK']) || 0,
          exgratia_bonus: Number(row['AL']) || 0,
          pt_applicable: ptMonthly > 0,
          pt_amount: ptMonthly,
          net_take_home: netTakeHome,
          current_take_home: currentTakeHome,
          effective_from: new Date().toISOString().split('T')[0],
        };

        if (existing) {
          await existing.update(structData, { transaction: t });
        } else {
          await SalaryStructure.create(structData, { transaction: t });
        }
        importedCount++;
      }

      await t.commit();

      return res.status(200).json({
        success: true,
        message: `Successfully processed ${rows.length} rows. Created ${createdCount} employees, updated ${matchedCount} existing, and synced ${importedCount} salary structures.`,
        data: {
          totalRows: rows.length,
          createdEmployees: createdCount,
          matchedEmployees: matchedCount,
          updatedStructures: importedCount,
        },
      });
    } catch (err) {
      await t.rollback();
      logger.error('Error importing client excel:', err);
      next(err);
    }
  }

  /**
   * POST /api/v1/payroll/pt-slabs
   */
  async upsertPTSlab(req, res, next) {
    try {
      const { id, state, state_short, gender = 'All', salary_from = 0, salary_to = null, monthly_tax = 0, yearly_tax = 0, is_applicable = true } = req.body;
      if (!state || !state_short) {
        return res.status(400).json({ success: false, message: 'State name and state short code are required' });
      }
      let record;
      if (id) {
        record = await ProfessionalTaxSlab.findByPk(id);
        if (!record) return res.status(404).json({ success: false, message: 'PT slab not found' });
        await record.update({ state, state_short: state_short.toUpperCase(), gender, salary_from, salary_to: salary_to === '' ? null : salary_to, monthly_tax, yearly_tax, is_applicable });
      } else {
        record = await ProfessionalTaxSlab.create({ state, state_short: state_short.toUpperCase(), gender, salary_from, salary_to: salary_to === '' ? null : salary_to, monthly_tax, yearly_tax, is_applicable });
      }
      return res.status(200).json({ success: true, message: id ? 'PT slab updated' : 'PT slab created', data: record });
    } catch (err) {
      logger.error('Error upserting PT slab:', err);
      next(err);
    }
  }

  /**
   * DELETE /api/v1/payroll/pt-slabs/:id
   */
  async deletePTSlab(req, res, next) {
    try {
      const slab = await ProfessionalTaxSlab.findByPk(req.params.id);
      if (!slab) return res.status(404).json({ success: false, message: 'PT slab not found' });
      await slab.destroy();
      return res.status(200).json({ success: true, message: 'PT slab deleted' });
    } catch (err) {
      logger.error('Error deleting PT slab:', err);
      next(err);
    }
  }

  /**
   * GET /api/v1/payroll/salary-structures/export-excel
   * Download company-wide 83-column spreadsheet matching client format with full live Excel formulas
   */
  async exportSalaryStructuresExcel(req, res, next) {
    try {
      const employees = await Employee.findAll({
        where: { status: 'active' },
        include: [
          { model: Office, as: 'office' },
          { model: Company, as: 'company' },
          {
            model: SalaryStructure,
            as: 'salaryStructures',
            where: { effective_to: null },
            required: false,
          },
        ],
        order: [['name', 'ASC']],
      });

      const payrollRuleService = require('../services/payroll_rule.service');
      const [ptSlabs, minWages, activeRule] = await Promise.all([
        ProfessionalTaxSlab.findAll({ raw: true }),
        MinimumWage.findAll({ raw: true }),
        payrollRuleService.getActiveRuleConfig(),
      ]);

      const templatePath = path.join(__dirname, '../../templates/Final_CTC_Structure_Calculator_Exgretia_Horizontal-1=.xlsx');
      let wb;
      if (fs.existsSync(templatePath)) {
        wb = XLSX.readFile(templatePath, { cellFormula: true, cellStyles: true });
      } else {
        wb = XLSX.utils.book_new();
      }

      // Sanitize Defined Names (eliminates "Removed Records: Named range from /xl/workbook.xml")
      wb.Workbook = wb.Workbook || {};
      wb.Workbook.Names = [
        {
          Name: 'CategoryList',
          Ref: "OFFSET('Minimum Wages'!$I$2,0,0,MAX(1,COUNTIF('Minimum Wages'!$I$2:$I$300,\"*\")),1)",
        },
        {
          Name: 'StateList',
          Ref: "OFFSET('Minimum Wages'!$G$2,0,0,MAX(1,COUNTIF('Minimum Wages'!$G$2:$G$300,\"*\")),1)",
        },
        {
          Name: 'PT_State_List',
          Ref: 'PT!$T$3:$T$34',
        },
      ];

      // Clean PT sheet (eliminates "Removed Records: Formula from /xl/worksheets/sheet5.xml")
      const ptWs = wb.Sheets['PT'];
      if (ptWs) {
        ptWs['I4'] = { t: 'n', v: 125, f: 'ROUND(H4/12,0)' };
        ptWs['I5'] = { t: 'n', v: 167, f: 'ROUND(H5/12,0)' };
        ptWs['I6'] = { t: 'n', v: 208, f: 'ROUND(H6/12,0)' };
        ptWs['I8'] = { t: 'n', v: 175, f: 'ROUND(H8/12,0)' };
        ptWs['I9'] = { t: 'n', v: 208, f: 'ROUND(H9/12,0)' };
        ptWs['I11'] = { t: 'n', v: 208, f: 'ROUND(H11/12,0)' };

        for (let rowIdx = 1; rowIdx <= 45; rowIdx++) {
          ['L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S'].forEach((col) => {
            delete ptWs[`${col}${rowIdx}`];
          });
        }

        for (const cell in ptWs) {
          if (cell.startsWith('!')) continue;
          const c = ptWs[cell];
          if (c && c.f && (c.f.includes('[') || c.f.includes('_xlws') || c.f.includes('Table') || c.f.includes('#REF') || c.f.includes('#NAME'))) {
            delete ptWs[cell];
          }
        }
      }

      // 1. Build Monthly_Payroll_Ledger Sheet with Live Excel Formulas
      const wsLedger = {};
      const ledgerHeaders = [
        'Sr No', 'Employee Code', 'Employee Name', 'Department', 'Designation', 'Company', 'Location', 'State',
        'Bank Name', 'Account Number', 'IFSC Code', 'Days in Month', 'Absent Days', 'Payable Days',
        'Fixed Gross', 'Fixed Basic', 'Fixed HRA', 'Fixed Other Allowances',
        'Earned Basic', 'Earned HRA', 'Earned Other Allowances', 'Arrears', 'Bonus', 'Incentive', 'Gross Earnings',
        'PF Applicable', 'Employee PF', 'ESIC Applicable', 'Employee ESIC', 'Professional Tax (PT)',
        'Loan EMI', 'Other Deductions', 'Total Deductions', 'Net Salary',
        'Employer PF', 'Employer ESIC', 'Gratuity', 'Total Employer Cost', 'Total Monthly CTC', 'Annual CTC', 'Status',
        'Payment Mode', 'PAN Number', 'UAN Number'
      ];

      ledgerHeaders.forEach((h, colIdx) => {
        const cellRef = XLSX.utils.encode_cell({ r: 0, c: colIdx });
        wsLedger[cellRef] = { t: 's', v: h };
      });

      // Build Dedicated Bank_Disbursement Sheet
      const wsBank = {};
      const bankHeaders = [
        'Sr No', 'Employee Code', 'Beneficiary Name', 'Company', 'Branch / Location',
        'Bank Name', 'Account Number', 'IFSC Code', 'Payment Mode', 'Net Salary Payable (₹)',
        'PAN Number', 'Narration / Remarks'
      ];
      bankHeaders.forEach((h, colIdx) => {
        const cellRef = XLSX.utils.encode_cell({ r: 0, c: colIdx });
        wsBank[cellRef] = { t: 's', v: h };
      });

      employees.forEach((emp, index) => {
        const r = index + 2;
        const struct = this._pickActiveStructure(emp);
        const empState = struct?.state || emp.office?.state || 'MP';
        const isMetro = Boolean(struct?.is_metro ?? emp.office?.is_metro ?? isMetroLocation(emp.office?.city || emp.office?.name));
        const hraApp = struct?.hra_applicable !== false;
        const rBasicPct = Number(struct?.basic_pct ?? activeRule.basic_pct ?? 0.50);
        const rHraPct = !hraApp ? 0 : (struct?.hra_pct != null ? Number(struct.hra_pct) : (isMetro ? activeRule.hra_metro_pct : activeRule.hra_non_metro_pct));
        const fixedGross = Number(struct?.fixed_gross || emp.fixed_gross || 0);
        const fixedBasic = Number(struct?.basic_salary) > 0 ? Number(struct.basic_salary) : Math.round(fixedGross * rBasicPct);
        const fixedHra = !hraApp ? 0 : (struct?.hra != null ? Number(struct.hra) : Math.round(fixedBasic * rHraPct));
        const fixedOther = Math.max(0, fixedGross - fixedBasic - fixedHra);
        const daysInMonth = Number(struct?.effective_work_days || activeRule.default_work_days || 30);
        const absentDays = 0;
        const payableDays = daysInMonth - absentDays;

        const pfApplicable = struct ? Boolean(struct.pf_applicable) : Boolean(emp.pf_applicable);
        const pfCeiling = struct ? Boolean(struct.pf_ceiling) : Boolean(emp.pf_ceiling);
        const rPfCap = Number(struct?.pf_wage_limit || activeRule.pf_wage_ceiling || 15000);
        const rPfEe = Number(struct?.pf_employee_rate ?? activeRule.pf_employee_rate ?? 0.12);
        const rPfEr = Number(struct?.pf_employer_rate ?? activeRule.pf_employer_rate ?? 0.13);
        const esicApplicable = struct ? Boolean(struct.esic_applicable) : Boolean(emp.esic_applicable);
        const rEsicCap = Number(struct?.esic_wage_limit || activeRule.esic_wage_ceiling || 21000);
        const rEsicEe = Number(struct?.esic_employee_rate ?? activeRule.esic_employee_rate ?? 0.0075);
        const rEsicEr = Number(struct?.esic_employer_rate ?? activeRule.esic_employer_rate ?? 0.0325);
        const rGrat = Number(struct?.gratuity_pct ?? activeRule.gratuity_rate ?? 0.0481);

        const basic = Math.round((fixedBasic / daysInMonth) * payableDays);
        const hra = Math.round((fixedHra / daysInMonth) * payableDays);
        const other = Math.round((fixedOther / daysInMonth) * payableDays);
        const grossEarnings = basic + hra + other;

        const pf = pfApplicable ? Math.round((pfCeiling ? Math.min(basic, rPfCap) : basic) * rPfEe) : 0;
        const esi = esicApplicable && grossEarnings <= rEsicCap ? Math.ceil(grossEarnings * rEsicEe) : 0;
        let pt = 0;
        if (struct ? struct.pt_applicable !== false : emp.pt_applicable !== false) {
          pt = Math.round(calculateProfessionalTax(grossEarnings, empState, emp.gender || 'All', ptSlabs));
        }

        const totalDeductions = pf + esi + pt;
        const net = grossEarnings - totalDeductions;
        const pfEmployer = pfApplicable ? Math.round((pfCeiling ? Math.min(basic, rPfCap) : basic) * rPfEr) : 0;
        const esiEmployer = esicApplicable && grossEarnings <= rEsicCap ? Math.ceil(grossEarnings * rEsicEr) : 0;
        const gratuity = Math.round(basic * rGrat);
        const totalEmployerCost = pfEmployer + esiEmployer + gratuity;
        const monthlyCtc = grossEarnings + totalEmployerCost;
        const annualCtc = monthlyCtc * 12;

        wsLedger[`A${r}`] = { t: 'n', v: index + 1 };
        wsLedger[`B${r}`] = { t: 's', v: emp.emp_code || '' };
        wsLedger[`C${r}`] = { t: 's', v: emp.name || '' };
        wsLedger[`D${r}`] = { t: 's', v: emp.department || 'Operations' };
        wsLedger[`E${r}`] = { t: 's', v: emp.designation || 'Staff' };
        wsLedger[`F${r}`] = { t: 's', v: emp.company?.name || 'BP Marketing' };
        wsLedger[`G${r}`] = { t: 's', v: emp.office?.city || emp.office?.name || 'Indore' };
        wsLedger[`H${r}`] = { t: 's', v: empState };
        const bankName = emp.bank_name || emp.bankName || '—';
        const bankAccount = emp.bank_account_number || emp.bank_account_no || emp.accountNumber || '—';
        const ifsc = emp.ifsc_code || emp.bank_ifsc || emp.ifscCode || '—';
        const paymentMode = emp.payment_mode || 'Bank Transfer';
        const panNumber = emp.pan_number || '—';
        const uanNumber = emp.uan || '—';

        wsLedger[`I${r}`] = { t: 's', v: String(bankName) };
        wsLedger[`J${r}`] = { t: 's', v: String(bankAccount) };
        wsLedger[`K${r}`] = { t: 's', v: String(ifsc) };
        wsLedger[`L${r}`] = { t: 'n', v: daysInMonth };
        wsLedger[`M${r}`] = { t: 'n', v: absentDays };
        wsLedger[`N${r}`] = { t: 'n', f: `L${r}-M${r}`, v: payableDays };
        wsLedger[`O${r}`] = { t: 'n', v: fixedGross };
        wsLedger[`P${r}`] = { t: 'n', f: `ROUND(O${r}*${rBasicPct},0)`, v: fixedBasic };
        wsLedger[`Q${r}`] = { t: 'n', f: `ROUND(P${r}*${rHraPct},0)`, v: fixedHra };
        wsLedger[`R${r}`] = { t: 'n', f: `MAX(0,O${r}-P${r}-Q${r})`, v: fixedOther };
        wsLedger[`S${r}`] = { t: 'n', f: `ROUND((P${r}/L${r})*N${r},0)`, v: basic };
        wsLedger[`T${r}`] = { t: 'n', f: `ROUND((Q${r}/L${r})*N${r},0)`, v: hra };
        wsLedger[`U${r}`] = { t: 'n', f: `ROUND((R${r}/L${r})*N${r},0)`, v: other };
        wsLedger[`V${r}`] = { t: 'n', v: 0 };
        wsLedger[`W${r}`] = { t: 'n', v: 0 };
        wsLedger[`X${r}`] = { t: 'n', v: 0 };
        wsLedger[`Y${r}`] = { t: 'n', f: `SUM(S${r}:X${r})`, v: grossEarnings };
        wsLedger[`Z${r}`] = { t: 's', v: pfApplicable ? 'Yes' : 'No' };
        wsLedger[`AA${r}`] = { t: 'n', f: `IF(Z${r}="Yes",ROUND(${pfCeiling ? `MIN(S${r},${rPfCap})` : `S${r}`}*${rPfEe},0),0)`, v: pf };
        wsLedger[`AB${r}`] = { t: 's', v: esicApplicable ? 'Yes' : 'No' };
        wsLedger[`AC${r}`] = { t: 'n', f: `IF(AB${r}="Yes",IF(Y${r}<=${rEsicCap},ROUND(Y${r}*${rEsicEe},0),0),0)`, v: esi };
        wsLedger[`AD${r}`] = { t: 'n', v: pt };
        wsLedger[`AE${r}`] = { t: 'n', v: 0 };
        wsLedger[`AF${r}`] = { t: 'n', v: 0 };
        wsLedger[`AG${r}`] = { t: 'n', f: `SUM(AA${r},AC${r},AD${r},AE${r},AF${r})`, v: totalDeductions };
        wsLedger[`AH${r}`] = { t: 'n', f: `Y${r}-AG${r}`, v: net };
        wsLedger[`AI${r}`] = { t: 'n', f: `IF(Z${r}="Yes",ROUND(${pfCeiling ? `MIN(S${r},${rPfCap})` : `S${r}`}*${rPfEr},0),0)`, v: pfEmployer };
        wsLedger[`AJ${r}`] = { t: 'n', f: `IF(AB${r}="Yes",IF(Y${r}<=${rEsicCap},ROUND(Y${r}*${rEsicEr},0),0),0)`, v: esiEmployer };
        wsLedger[`AK${r}`] = { t: 'n', f: `ROUND(S${r}*${rGrat},0)`, v: gratuity };
        wsLedger[`AL${r}`] = { t: 'n', f: `SUM(AI${r}:AK${r})`, v: totalEmployerCost };
        wsLedger[`AM${r}`] = { t: 'n', f: `Y${r}+AL${r}`, v: monthlyCtc };
        wsLedger[`AN${r}`] = { t: 'n', f: `AM${r}*12`, v: annualCtc };
        wsLedger[`AO${r}`] = { t: 's', v: 'Verified' };
        wsLedger[`AP${r}`] = { t: 's', v: String(paymentMode) };
        wsLedger[`AQ${r}`] = { t: 's', v: String(panNumber) };
        wsLedger[`AR${r}`] = { t: 's', v: String(uanNumber) };

        // Populate Bank_Disbursement row
        wsBank[`A${r}`] = { t: 'n', v: index + 1 };
        wsBank[`B${r}`] = { t: 's', v: String(emp.emp_code || '') };
        wsBank[`C${r}`] = { t: 's', v: String(emp.name || '') };
        wsBank[`D${r}`] = { t: 's', v: String(emp.company?.name || 'BP Marketing') };
        wsBank[`E${r}`] = { t: 's', v: String(emp.office?.city || emp.office?.name || 'Indore') };
        wsBank[`F${r}`] = { t: 's', v: String(bankName) };
        wsBank[`G${r}`] = { t: 's', v: String(bankAccount) };
        wsBank[`H${r}`] = { t: 's', v: String(ifsc) };
        wsBank[`I${r}`] = { t: 's', v: String(paymentMode) };
        wsBank[`J${r}`] = { t: 'n', f: `'Monthly_Payroll_Ledger'!AH${r}`, v: net };
        wsBank[`K${r}`] = { t: 's', v: String(panNumber) };
        wsBank[`L${r}`] = { t: 's', v: 'Salary Disbursement' };
      });

      const lastRow = employees.length + 1;
      const totRow = lastRow + 1;

      // Summary Row for Ledger
      wsLedger[`A${totRow}`] = { t: 's', v: 'TOTAL' };
      ['O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'AA', 'AC', 'AD', 'AE', 'AF', 'AG', 'AH', 'AI', 'AJ', 'AK', 'AL', 'AM', 'AN'].forEach(col => {
        wsLedger[`${col}${totRow}`] = { t: 'n', f: `SUM(${col}2:${col}${lastRow})` };
      });
      wsLedger['!ref'] = `A1:AR${totRow}`;

      // Summary Row & Column Widths for Bank_Disbursement
      wsBank[`A${totRow}`] = { t: 's', v: 'TOTAL' };
      wsBank[`J${totRow}`] = { t: 'n', f: `SUM(J2:J${lastRow})` };
      wsBank['!ref'] = `A1:L${totRow}`;
      wsBank['!cols'] = [
        { wch: 8 }, { wch: 15 }, { wch: 25 }, { wch: 22 }, { wch: 20 },
        { wch: 22 }, { wch: 22 }, { wch: 15 }, { wch: 16 }, { wch: 22 },
        { wch: 15 }, { wch: 30 }
      ];

      // 2. Populate Sheet 2: CTC_Calculator
      if (wb.Sheets['CTC_Calculator']) {
        const calcWs = wb.Sheets['CTC_Calculator'];
        const calcActiveRule = await require('../services/payroll_rule.service').getActiveRuleConfig().catch(() => null);
        const { isMetroLocation: isMetroExport } = require('../utils/statutory.util');
        employees.forEach((emp, idx) => {
          const r = idx + 4;
          const struct = this._pickActiveStructure(emp);
          const fixedGross = Number(struct?.fixed_gross || emp.fixed_gross || 0);
          const annualAmount = fixedGross * 12;
          const rowIsMetro = Boolean(struct?.is_metro ?? emp.office?.is_metro ?? isMetroExport(emp.office?.city || emp.office?.state || emp.location || ''));
          const expBasicPct = Number(struct?.basic_pct ?? calcActiveRule?.basic_pct ?? 0.50);
          const expHraPct = Number(struct?.hra_pct ?? (rowIsMetro ? (calcActiveRule?.hra_metro_pct ?? 0.50) : (calcActiveRule?.hra_non_metro_pct ?? 0.40)));
          const expPfEr = Number(struct?.pf_employer_rate ?? calcActiveRule?.pf_employer_rate ?? 0.13);
          const expPfEe = Number(struct?.pf_employee_rate ?? calcActiveRule?.pf_employee_rate ?? 0.12);
          const expPfCap = Number(struct?.pf_wage_limit ?? calcActiveRule?.pf_wage_ceiling ?? 15000);
          const expGrat = Number(struct?.gratuity_pct ?? calcActiveRule?.gratuity_rate ?? 0.0481);
          const expBonusApp = (struct ? struct.bonus_applicable !== false : (calcActiveRule?.bonus_enabled_default !== false)) ? 'Yes' : 'No';
          const expBonusPct = Number(struct?.bonus_pct ?? calcActiveRule?.bonus_rate ?? 0.0833);
          const expEsicBase = String(struct?.esic_calc_base || calcActiveRule?.esic_calc_base_default || calcActiveRule?.esic_calc_base || 'Gross');
          const expEsicEr = Number(struct?.esic_employer_rate ?? calcActiveRule?.esic_employer_rate ?? 0.0325);
          const expEsicEe = Number(struct?.esic_employee_rate ?? calcActiveRule?.esic_employee_rate ?? 0.0075);
          const expEsicCap = Number(struct?.esic_wage_limit ?? calcActiveRule?.esic_wage_ceiling ?? 21000);

          calcWs[`A${r}`] = { t: 'n', v: idx + 1 };
          calcWs[`B${r}`] = { t: 's', v: String(emp.emp_code || '') };
          calcWs[`C${r}`] = { t: 's', v: String(emp.name || '') };
          calcWs[`D${r}`] = { t: 's', v: String(emp.designation || 'Staff') };
          calcWs[`E${r}`] = { t: 's', v: String(emp.office?.city || emp.office?.name || 'Indore') };
          calcWs[`F${r}`] = { t: 's', v: String(emp.company?.name || 'BP Marketing') };
          calcWs[`G${r}`] = { t: 's', v: String(struct?.state || emp.office?.state || 'MP') };
          calcWs[`H${r}`] = { t: 's', v: String(struct?.wages_category || 'Skilled') };
          calcWs[`I${r}`] = { t: 'n', f: `IF(OR($G${r}="",$H${r}=""),0,SUMPRODUCT(MAX(('Minimum Wages'!$A$2:$A$300=$G${r})*('Minimum Wages'!$B$2:$B$300=$H${r})*'Minimum Wages'!$C$2:$C$300)))` };
          calcWs[`J${r}`] = { t: 's', v: 'CTC' };
          calcWs[`K${r}`] = { t: 'n', v: annualAmount };
          calcWs[`L${r}`] = { t: 'n', f: `IF($K${r}="","",$K${r}/12)` };
          calcWs[`M${r}`] = { t: 'n', v: expBasicPct };
          calcWs[`N${r}`] = { t: 'n', v: expHraPct };
          calcWs[`O${r}`] = { t: 'n', v: expPfEr };
          calcWs[`P${r}`] = { t: 'n', v: expPfEe };
          calcWs[`Q${r}`] = { t: 's', v: (struct ? struct.pf_applicable : emp.pf_applicable) ? 'Yes' : 'No' };
          calcWs[`R${r}`] = { t: 'n', v: expPfCap };
          calcWs[`S${r}`] = { t: 'n', v: expGrat };
          calcWs[`T${r}`] = { t: 's', v: expBonusApp };
          calcWs[`U${r}`] = { t: 'n', v: expBonusPct };
          calcWs[`V${r}`] = { t: 's', v: (struct ? struct.esic_applicable : emp.esic_applicable) ? 'Yes' : 'No' };
          calcWs[`W${r}`] = { t: 's', v: expEsicBase };
          calcWs[`X${r}`] = { t: 'n', v: expEsicEr };
          calcWs[`Y${r}`] = { t: 'n', v: expEsicEe };
          calcWs[`Z${r}`] = { t: 'n', v: expEsicCap };
          calcWs[`AA${r}`] = { t: 'n', f: `CC${r}` };
          calcWs[`AB${r}`] = { t: 'n', v: 0 };
          calcWs[`AC${r}`] = { t: 'n', v: 0 };
          calcWs[`AD${r}`] = { t: 'n', v: 0 };
          calcWs[`AE${r}`] = { t: 'n', v: 0 };
          calcWs[`AF${r}`] = { t: 'n', v: 0 };
          calcWs[`AG${r}`] = { t: 'n', f: `IF(OR($J${r}="",$K${r}=""),"",IF($J${r}="CTC",$K${r},IF($J${r}="Gross",Solver!$AH${r},IF($J${r}="Net Take Home",Solver!$BH${r},""))))` };
          calcWs[`AH${r}`] = { t: 'n', f: `IF(OR($J${r}="",$K${r}=""),"",Solver!$F${r}*$O${r})` };
          calcWs[`AI${r}`] = { t: 'n', f: `IF(OR($J${r}="",$K${r}=""),"",Solver!$G${r}*$X${r})` };
          calcWs[`AJ${r}`] = { t: 'n', f: `IF(OR($J${r}="",$K${r}=""),"",$AN${r}*$S${r})` };
          calcWs[`AK${r}`] = { t: 'n', f: `IF(OR($J${r}="",$K${r}=""),"",IF($AN${r}/12>$Z${r},0,MAX(7000,$I${r})*12*Solver!$C${r}))` };
          calcWs[`AL${r}`] = { t: 'n', f: `IF(OR($J${r}="",$K${r}=""),"",IF($AN${r}/12>$Z${r},$AN${r}*Solver!$C${r},0))` };
          calcWs[`AM${r}`] = { t: 'n', f: `IF(OR($J${r}="",$K${r}=""),"",$AG${r}-$AH${r}-$AI${r}-$AJ${r}-$AK${r}-$AL${r})` };
          calcWs[`AN${r}`] = { t: 'n', f: `IF(OR($J${r}="",$K${r}=""),"",MAX($AG${r}*$M${r},$I${r}*12))` };
          calcWs[`AO${r}`] = { t: 'n', f: `IF(OR($J${r}="",$K${r}=""),"",MAX(0,MIN($AN${r}*$N${r},ROUND($AM${r}-$AN${r},2))))` };
          calcWs[`AP${r}`] = { t: 'n', f: `IF(OR($J${r}="",$K${r}=""),"",MAX(0,MIN($AF${r},ROUND($AM${r}-$AN${r}-$AO${r},2))))` };
          calcWs[`AQ${r}`] = { t: 'n', f: `IF(OR($J${r}="",$K${r}=""),"",ROUND($AM${r}-$AN${r}-$AO${r}-$AP${r},2))` };
          calcWs[`AR${r}`] = { t: 'n', f: `IF(OR($J${r}="",$K${r}=""),"",$AM${r})` };
          calcWs[`AS${r}`] = { t: 'n', f: `IF(OR($J${r}="",$K${r}=""),"",Solver!$F${r}*$P${r})` };
          calcWs[`AT${r}`] = { t: 'n', f: `IF(OR($J${r}="",$K${r}=""),"",Solver!$G${r}*$Y${r})` };
          calcWs[`AU${r}`] = { t: 'n', f: `IF(OR($J${r}="",$K${r}=""),"",$AA${r}*12)` };
          calcWs[`AV${r}`] = { t: 'n', f: `IF(OR($J${r}="",$K${r}=""),"",$AB${r}*12)` };
          calcWs[`AW${r}`] = { t: 'n', f: `IF(OR($J${r}="",$K${r}=""),"",$AC${r}*12)` };
          calcWs[`AX${r}`] = { t: 'n', f: `IF(OR($J${r}="",$K${r}=""),"",$AD${r}*12)` };
          calcWs[`AY${r}`] = { t: 'n', f: `IF(OR($J${r}="",$K${r}=""),"",$AE${r}*12)` };
          calcWs[`AZ${r}`] = { t: 'n', f: `IF(OR($J${r}="",$K${r}=""),"",SUM($AS${r}:$AY${r}))` };
          calcWs[`BA${r}`] = { t: 'n', f: `IF(OR($J${r}="",$K${r}=""),"",$AR${r}-$AZ${r})` };
          calcWs[`BB${r}`] = { t: 'n', f: `IF(AG${r}="","",AG${r}/12)` };
          calcWs[`BC${r}`] = { t: 'n', f: `IF(AH${r}="","",AH${r}/12)` };
          calcWs[`BD${r}`] = { t: 'n', f: `IF(AI${r}="","",AI${r}/12)` };
          calcWs[`BE${r}`] = { t: 'n', f: `IF(AJ${r}="","",AJ${r}/12)` };
          calcWs[`BF${r}`] = { t: 'n', f: `IF(AK${r}="","",AK${r}/12)` };
          calcWs[`BG${r}`] = { t: 'n', f: `IF(AL${r}="","",AL${r}/12)` };
          calcWs[`BH${r}`] = { t: 'n', f: `IF(AM${r}="","",AM${r}/12)` };
          calcWs[`BI${r}`] = { t: 'n', f: `IF(AN${r}="","",AN${r}/12)` };
          calcWs[`BJ${r}`] = { t: 'n', f: `IF(AO${r}="","",AO${r}/12)` };
          calcWs[`BK${r}`] = { t: 'n', f: `IF(AP${r}="","",AP${r}/12)` };
          calcWs[`BL${r}`] = { t: 'n', f: `IF(AQ${r}="","",AQ${r}/12)` };
          calcWs[`BM${r}`] = { t: 'n', f: `IF(AR${r}="","",AR${r}/12)` };
          calcWs[`BN${r}`] = { t: 'n', f: `IF(AS${r}="","",AS${r}/12)` };
          calcWs[`BO${r}`] = { t: 'n', f: `IF(AT${r}="","",AT${r}/12)` };
          calcWs[`BP${r}`] = { t: 'n', f: `IF(AU${r}="","",AU${r}/12)` };
          calcWs[`BQ${r}`] = { t: 'n', f: `IF(AV${r}="","",AV${r}/12)` };
          calcWs[`BR${r}`] = { t: 'n', f: `IF(AW${r}="","",AW${r}/12)` };
          calcWs[`BS${r}`] = { t: 'n', f: `IF(AX${r}="","",AX${r}/12)` };
          calcWs[`BT${r}`] = { t: 'n', f: `IF(AY${r}="","",AY${r}/12)` };
          calcWs[`BU${r}`] = { t: 'n', f: `IF(AZ${r}="","",AZ${r}/12)` };
          calcWs[`BV${r}`] = { t: 'n', f: `IF(BA${r}="","",BA${r}/12)` };
          calcWs[`BW${r}`] = { t: 's', f: `IF(OR($J${r}="",$K${r}=""),"",IF($I${r}*12>$AG${r}*$M${r},"Minimum Wage","% of CTC"))` };
          calcWs[`BX${r}`] = { t: 's', f: `IF(OR($J${r}="",$K${r}=""),"",IF(Solver!$H${r}<>"OK","NOT CONVERGED",IF(AND(ABS($AM${r}+$AH${r}+$AI${r}+$AJ${r}+$AK${r}+$AL${r}-$AG${r})<0.01,OR($J${r}="CTC",AND($J${r}="Gross",ABS($AM${r}-$K${r})<1),AND($J${r}="Net Take Home",ABS($BA${r}-$K${r})<1))),"OK","CHECK")))` };
          calcWs[`BZ${r}`] = { t: 's', v: (struct?.state || emp.office?.state) === 'MP' ? 'Madhya Pradesh' : (struct?.state || emp.office?.state || 'Madhya Pradesh') };
          calcWs[`CA${r}`] = { t: 's', v: emp.gender || 'All' };
          calcWs[`CB${r}`] = { t: 's', f: `IF($BZ${r}="","",IFERROR(INDEX(PT!$D$3:$D$42,MATCH($BZ${r},PT!$B$3:$B$42,0)),IFERROR(INDEX(PT!$D$3:$D$42,MATCH($BZ${r},PT!$C$3:$C$42,0)),"No")))` };
          calcWs[`CC${r}`] = { t: 'n', f: `IFERROR(IF($BH${r}="","",IF(OR($BZ${r}="",$CA${r}="",$CB${r}=""),0,IFERROR(INDEX(PT!$I$3:$I$42,MATCH(1,INDEX((PT!$X$3:$X$42=$BZ${r})*(PT!$Y$3:$Y$42=$CB${r})*((PT!$E$3:$E$42=$CA${r})+(PT!$E$3:$E$42="All")>0)*(PT!$F$3:$F$42<=$BH${r})*(((ISNUMBER(PT!$G$3:$G$42))*(PT!$G$3:$G$42>=$BH${r}))+(PT!$G$3:$G$42="& Above")>0),0),0)),0))),0)` };
          calcWs[`CD${r}`] = { t: 'n', v: fixedGross };
          delete calcWs[`CD${r}`].f;
          calcWs[`CE${r}`] = { t: 'n', f: `BV${r}-CD${r}` };
        });

        // Clean empty rows in CTC_Calculator beyond actual employees
        const maxCalcRow = employees.length + 3;
        for (const cell in calcWs) {
          if (cell.startsWith('!')) continue;
          const match = cell.match(/[0-9]+/);
          if (match && parseInt(match[0], 10) > maxCalcRow) {
            delete calcWs[cell];
          }
        }
        calcWs['!ref'] = `A1:CE${maxCalcRow}`;
      }

      // 3. Populate Sheet 3: Solver (Full 60-column Dynamic Calculations)
      if (wb.Sheets['Solver']) {
        const solverWs = wb.Sheets['Solver'];
        const grossCols = [
          'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z', 'AA', 'AB', 'AC', 'AD', 'AE', 'AF', 'AG', 'AH'
        ];
        const netCols = [
          'AI', 'AJ', 'AK', 'AL', 'AM', 'AN', 'AO', 'AP', 'AQ', 'AR', 'AS', 'AT', 'AU', 'AV', 'AW', 'AX', 'AY', 'AZ', 'BA', 'BB', 'BC', 'BD', 'BE', 'BF', 'BG', 'BH'
        ];

        employees.forEach((emp, idx) => {
          const r = idx + 4;
          solverWs[`A${r}`] = { t: 'n', f: `IF(CTC_Calculator!$A${r}="","",CTC_Calculator!$A${r})` };
          solverWs[`B${r}`] = { t: 's', f: `IF(CTC_Calculator!$B${r}="","",CTC_Calculator!$B${r})` };
          solverWs[`C${r}`] = { t: 'n', f: `IF(CTC_Calculator!$T${r}="Yes",CTC_Calculator!$U${r},0)` };
          solverWs[`D${r}`] = { t: 'n', f: `IF(CTC_Calculator!$Q${r}="Yes",IF(CTC_Calculator!$R${r}>0,CTC_Calculator!$R${r}*12,1000000000000000),0)` };
          solverWs[`E${r}`] = { t: 'n', f: `IF(CTC_Calculator!$V${r}="Yes",IF(CTC_Calculator!$Z${r}>0,CTC_Calculator!$Z${r}*12,1000000000000000),0)` };
          solverWs[`F${r}`] = { t: 'n', f: `IF(OR(CTC_Calculator!$J${r}="",CTC_Calculator!$K${r}=""),"",MIN(CTC_Calculator!$AN${r},$D${r}))` };
          solverWs[`G${r}`] = { t: 'n', f: `IF(OR(CTC_Calculator!$J${r}="",CTC_Calculator!$K${r}=""),"",IF(CTC_Calculator!$V${r}="No",0,IF(CTC_Calculator!$W${r}="Basic",MIN(CTC_Calculator!$AN${r},$E${r}),MIN((CTC_Calculator!$AG${r}-CTC_Calculator!$AH${r}-CTC_Calculator!$AJ${r}-CTC_Calculator!$AK${r}-CTC_Calculator!$AL${r})/(1+CTC_Calculator!$X${r}),$E${r}))))` };
          solverWs[`H${r}`] = { t: 's', f: `IF(OR(CTC_Calculator!$J${r}="",CTC_Calculator!$K${r}=""),"",IF(CTC_Calculator!$J${r}="CTC","OK",IF(CTC_Calculator!$J${r}="Gross",IF(ABS(AH${r}-AG${r})<0.01,"OK","NOT CONVERGED"),IF(ABS(BH${r}-BG${r})<0.01,"OK","NOT CONVERGED"))))` };

          // Gross basis iterations 0..25 (Cols I to AH)
          solverWs[`I${r}`] = { t: 'n', f: `IF(OR(CTC_Calculator!$A${r}="",CTC_Calculator!$K${r}=""),"",CTC_Calculator!$K${r})` };
          for (let c = 1; c < grossCols.length; c++) {
            const col = grossCols[c];
            const prevCol = grossCols[c - 1];
            solverWs[`${col}${r}`] = {
              t: 'n',
              f: `IF(OR(CTC_Calculator!$A${r}="",CTC_Calculator!$K${r}=""),"",CTC_Calculator!$K${r}+CTC_Calculator!$O${r}*MIN(MAX(CTC_Calculator!$M${r}*${prevCol}${r},CTC_Calculator!$I${r}*12),$D${r})+CTC_Calculator!$S${r}*MAX(CTC_Calculator!$M${r}*${prevCol}${r},CTC_Calculator!$I${r}*12)+IF(MAX(CTC_Calculator!$M${r}*${prevCol}${r},CTC_Calculator!$I${r}*12)/12>21000,0,MAX(7000,CTC_Calculator!$I${r})*12*$C${r})+IF(MAX(CTC_Calculator!$M${r}*${prevCol}${r},CTC_Calculator!$I${r}*12)/12>21000,MAX(CTC_Calculator!$M${r}*${prevCol}${r},CTC_Calculator!$I${r}*12)*$C${r},0)+CTC_Calculator!$X${r}*IF(CTC_Calculator!$V${r}="No",0,IF(CTC_Calculator!$W${r}="Basic",MIN(MAX(CTC_Calculator!$M${r}*${prevCol}${r},CTC_Calculator!$I${r}*12),$E${r}),MIN(CTC_Calculator!$K${r},$E${r}))))`
            };
          }

          // Net take home basis iterations 0..25 (Cols AI to BH)
          solverWs[`AI${r}`] = { t: 'n', f: `IF(OR(CTC_Calculator!$A${r}="",CTC_Calculator!$K${r}=""),"",CTC_Calculator!$K${r})` };
          for (let c = 1; c < netCols.length; c++) {
            const col = netCols[c];
            const prevCol = netCols[c - 1];
            solverWs[`${col}${r}`] = {
              t: 'n',
              f: `IF(OR(CTC_Calculator!$A${r}="",CTC_Calculator!$K${r}=""),"",CTC_Calculator!$K${r}+(CTC_Calculator!$AA${r}+CTC_Calculator!$AB${r}+CTC_Calculator!$AC${r}+CTC_Calculator!$AD${r}+CTC_Calculator!$AE${r})*12+(CTC_Calculator!$P${r}+CTC_Calculator!$O${r})*MIN(MAX(CTC_Calculator!$M${r}*${prevCol}${r},CTC_Calculator!$I${r}*12),$D${r})+CTC_Calculator!$S${r}*MAX(CTC_Calculator!$M${r}*${prevCol}${r},CTC_Calculator!$I${r}*12)+IF(MAX(CTC_Calculator!$M${r}*${prevCol}${r},CTC_Calculator!$I${r}*12)/12>21000,MAX(CTC_Calculator!$M${r}*${prevCol}${r},CTC_Calculator!$I${r}*12)*$C${r},0)+(CTC_Calculator!$Y${r}+CTC_Calculator!$X${r})*IF(CTC_Calculator!$V${r}="No",0,IF(CTC_Calculator!$W${r}="Basic",MIN(MAX(CTC_Calculator!$M${r}*${prevCol}${r},CTC_Calculator!$I${r}*12),$E${r}),MIN((${prevCol}${r}-CTC_Calculator!$O${r}*MIN(MAX(CTC_Calculator!$M${r}*${prevCol}${r},CTC_Calculator!$I${r}*12),$D${r})-CTC_Calculator!$S${r}*MAX(CTC_Calculator!$M${r}*${prevCol}${r},CTC_Calculator!$I${r}*12)-IF(MAX(CTC_Calculator!$M${r}*${prevCol}${r},CTC_Calculator!$I${r}*12)/12>21000,0,MAX(7000,CTC_Calculator!$I${r})*12*$C${r})-IF(MAX(CTC_Calculator!$M${r}*${prevCol}${r},CTC_Calculator!$I${r}*12)/12>21000,MAX(CTC_Calculator!$M${r}*${prevCol}${r},CTC_Calculator!$I${r}*12)*$C${r},0))/(1+CTC_Calculator!$X${r}),$E${r}))))`
            };
          }
        });

        // Clean empty rows in Solver beyond actual employees
        const maxCalcRow = employees.length + 3;
        for (const cell in solverWs) {
          if (cell.startsWith('!')) continue;
          const match = cell.match(/[0-9]+/);
          if (match && parseInt(match[0], 10) > maxCalcRow) {
            delete solverWs[cell];
          }
        }
        solverWs['!ref'] = `A1:BH${maxCalcRow}`;
      }

      // Reorder sheets with Monthly_Payroll_Ledger & Bank_Disbursement first
      wb.SheetNames = ['Monthly_Payroll_Ledger', 'Bank_Disbursement', 'CTC_Calculator', 'Solver', 'Minimum Wages', 'PT'];
      wb.Sheets['Monthly_Payroll_Ledger'] = wsLedger;
      wb.Sheets['Bank_Disbursement'] = wsBank;

      const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="Company_CTC_Structure_Master.xlsx"');
      return res.send(buffer);
    } catch (err) {
      logger.error('Error exporting salary structures excel:', err);
      next(err);
    }
  }

  // ── Global Single-Source Payroll Rule Engine Hub & Governance ──

  async getActiveGlobalRules(req, res, next) {
    try {
      const payrollRuleService = require('../services/payroll_rule.service');
      const config = await payrollRuleService.getActiveRuleConfig();
      return res.status(200).json({ success: true, data: config });
    } catch (err) {
      next(err);
    }
  }

  async getGlobalRuleProposals(req, res, next) {
    try {
      const payrollRuleService = require('../services/payroll_rule.service');
      const status = req.query.status || 'ALL';
      const rows = await payrollRuleService.listRuleVersions({ status });
      return res.status(200).json({ success: true, data: rows });
    } catch (err) {
      next(err);
    }
  }

  async simulateGlobalRuleImpact(req, res, next) {
    try {
      const payrollRuleService = require('../services/payroll_rule.service');
      const impact = await payrollRuleService.simulateRuleImpact(req.body || {});
      return res.status(200).json({ success: true, data: impact });
    } catch (err) {
      next(err);
    }
  }

  async submitGlobalRuleProposal(req, res, next) {
    try {
      const payrollRuleService = require('../services/payroll_rule.service');
      const perms = req.user?.permissions || [];
      const roleName = String(req.user?.roleDetails?.name || req.user?.role || '').toUpperCase();
      const canDirectApprove =
        roleName === 'SUPER_ADMIN' ||
        roleName === 'ADMIN' ||
        perms.includes('*') ||
        perms.includes('payroll:approve_salary_change') ||
        perms.includes('payroll:approve');

      const autoApprove = canDirectApprove && req.body?.applyImmediately === true;
      const result = await payrollRuleService.submitRuleProposal(req.body || {}, req.user, autoApprove);
      return res.status(result.pending_approval ? 202 : 200).json({
        success: true,
        ...result,
      });
    } catch (err) {
      next(err);
    }
  }

  async approveGlobalRuleProposal(req, res, next) {
    try {
      const payrollRuleService = require('../services/payroll_rule.service');
      const result = await payrollRuleService.approveAndApplyRuleProposal(
        req.params.id,
        req.user,
        req.body?.approval_remarks || req.body?.remarks || ''
      );
      return res.status(200).json({ success: true, ...result });
    } catch (err) {
      next(err);
    }
  }

  async rejectGlobalRuleProposal(req, res, next) {
    try {
      const payrollRuleService = require('../services/payroll_rule.service');
      const rejected = await payrollRuleService.rejectRuleProposal(
        req.params.id,
        req.user,
        req.body?.rejection_reason || req.body?.reason || ''
      );
      return res.status(200).json({
        success: true,
        data: rejected,
        message: 'Global payroll rule proposal rejected.',
      });
    } catch (err) {
      next(err);
    }
  }
}

module.exports = new SalaryStructureController();
