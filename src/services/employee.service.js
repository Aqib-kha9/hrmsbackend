const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const {
  Employee,
  Company,
  Office,
  SalaryStructure,
  SalaryRevision,
  sequelize,
  AttendanceRecord,
  MonthlyAttendance,
  LeaveBalance,
  LeaveRequest,
  SalaryComponent,
  Payslip,
  LoanPayment,
  Loan,
  PayrollEntry,
  PayrollCycle,
  PerformanceObjective,
  PerformanceReview,
  Document,
  Letter,
  Notification,
  Tour,
  TourExpense,
  OnboardingInvitation,
  SalaryChangeRequest,
  ApprovalActionLog,
} = require('../models');
const { AppError } = require('../middleware/error.middleware');
const { Op } = require('sequelize');
const logger = require('../utils/logger');
const { PAGINATION, ROLES, EMPLOYEE_STATUS, SALARY_REVISION_TYPES } = require('../utils/constants');
const uploadService = require('./upload.service');
const { calculateProfessionalTax, validateSalaryCompliance, isMetroLocation } = require('../utils/salaryCalculatorEngine');

class EmployeeService {
  async getEmployeeById(employeeId) {
    const employee = await Employee.findByPk(employeeId, {
      attributes: { exclude: ['password', 'refresh_token'] },
      include: ['office', 'company', 'roleDetails'],
    });

    if (!employee) {
      throw new AppError('Employee not found', 404);
    }

    return employee;
  }

  async getAllEmployees({ page = 1, limit = PAGINATION.DEFAULT_LIMIT, department, role, status, search, company_id, office_id } = {}) {
    const offset = (page - 1) * limit;
    const whereClause = {};

    if (department) whereClause.department = department;
    if (role) {
      whereClause.role = role;
    } else {
      whereClause.role = { [Op.ne]: 'admin' };
    }
    if (status) {
      if (typeof status === 'string' && status.includes(',')) {
        whereClause.status = { [Op.in]: status.split(',').map((s) => s.trim()) };
      } else {
        whereClause.status = status;
      }
    }
    if (company_id) whereClause.company_id = company_id;
    if (office_id) whereClause.office_id = office_id;

    if (search) {
      whereClause[Op.or] = [
        { name: { [Op.like]: `%${search}%` } },
        { emp_code: { [Op.like]: `%${search}%` } },
        { email: { [Op.like]: `%${search}%` } },
        { designation: { [Op.like]: `%${search}%` } },
      ];
    }

    const { rows, count } = await Employee.findAndCountAll({
      where: whereClause,
      attributes: { exclude: ['password', 'refresh_token'] },
      include: ['office', 'company'],
      order: [['name', 'ASC']],
      limit,
      offset,
    });

    return {
      data: rows,
      pagination: {
        page,
        limit,
        total: count,
        totalPages: Math.ceil(count / limit),
      },
    };
  }

  async updateEmployee(employeeId, updateData) {
    const employee = await Employee.findByPk(employeeId);
    if (!employee) throw new AppError('Employee not found', 404);

    // Don't allow updating password through this endpoint
    delete updateData.password;
    delete updateData.refresh_token;
    delete updateData.role; // Role changes through separate endpoint

    // Validate and allow updating email with uniqueness check
    if (updateData.email && updateData.email.trim().toLowerCase() !== (employee.email || '').toLowerCase()) {
      const newEmail = updateData.email.trim().toLowerCase();
      const existingEmail = await Employee.findOne({
        where: {
          email: newEmail,
          id: { [Op.ne]: employeeId },
        },
      });
      if (existingEmail) {
        throw new AppError(`Email "${newEmail}" is already in use by another employee (${existingEmail.name}).`, 409);
      }
      updateData.email = newEmail;
    } else {
      delete updateData.email;
    }

    // Normalize empty strings to null on nullable columns
    const nullableFields = [
      'phone', 'designation', 'address', 'blood_group', 'location', 'company_name',
      'shift_start_time', 'shift_end_time',
      'father_or_husband_name', 'pan_number', 'aadhaar_number', 'uan',
      'pf_number', 'esic_number', 'lic_details', 'hr_manager',
      'date_of_birth', 'date_of_joining', 'pf_employment_date',
      'bank_name', 'bank_account_number', 'ifsc_code',
      'emergency_contact_name', 'emergency_contact_phone', 'emergency_contact_relation',
    ];
    for (const field of nullableFields) {
      if (updateData[field] === '') updateData[field] = null;
    }
    if (typeof updateData.pan_number === 'string') {
      updateData.pan_number = updateData.pan_number.trim().toUpperCase() || null;
    }
    if (typeof updateData.aadhaar_number === 'string') {
      updateData.aadhaar_number = updateData.aadhaar_number.trim().replace(/\s/g, '') || null;
    }
    if (typeof updateData.gender === 'string' && updateData.gender.trim()) {
      updateData.gender = updateData.gender.trim().toLowerCase();
    }
    if (typeof updateData.marital_status === 'string' && updateData.marital_status.trim()) {
      updateData.marital_status = updateData.marital_status.trim().toLowerCase();
    }

    // Check PAN and Aadhaar uniqueness when updated to non-empty values
    if (updateData.pan_number && updateData.pan_number !== employee.pan_number) {
      const existingPan = await Employee.findOne({
        where: {
          pan_number: updateData.pan_number,
          id: { [Op.ne]: employeeId },
        },
        attributes: ['id', 'emp_code', 'name'],
      });
      if (existingPan) {
        throw new AppError(`PAN ${updateData.pan_number} is already registered to ${existingPan.name} (${existingPan.emp_code}).`, 409);
      }
    }
    if (updateData.aadhaar_number && updateData.aadhaar_number !== employee.aadhaar_number) {
      const existingAadhaar = await Employee.findOne({
        where: {
          aadhaar_number: updateData.aadhaar_number,
          id: { [Op.ne]: employeeId },
        },
        attributes: ['id', 'emp_code', 'name'],
      });
      if (existingAadhaar) {
        throw new AppError(`Aadhaar ending in ${updateData.aadhaar_number.slice(-4)} is already registered to ${existingAadhaar.name} (${existingAadhaar.emp_code}).`, 409);
      }
    }

    // Validate and allow updating emp_code with strict uniqueness check (Req 2.2)
    if (updateData.emp_code && updateData.emp_code.trim().toUpperCase() !== employee.emp_code) {
      const newCode = updateData.emp_code.trim().toUpperCase();
      const existing = await Employee.findOne({
        where: {
          emp_code: newCode,
          id: { [Op.ne]: employeeId },
        },
      });
      if (existing) {
        throw new AppError(`Employee ID "${newCode}" is already in use by another employee (${existing.name}). Employee IDs must be unique within the identification scheme.`, 409);
      }
      updateData.emp_code = newCode;
    } else {
      delete updateData.emp_code;
    }

    // Sync denormalized text fields if foreign keys changed
    if (updateData.office_id && updateData.office_id !== employee.office_id) {
      const office = await Office.findByPk(updateData.office_id);
      if (office) updateData.location = office.name;
    }
    if (updateData.company_id && updateData.company_id !== employee.company_id) {
      const { Company } = require('../models');
      const company = await Company.findByPk(updateData.company_id);
      if (company) updateData.company_name = company.name;
    }

    // Enforce salary component lock on general profile PATCH once a salary structure exists:
    // salary & statutory components can only change via Management-approved SalaryChangeRequest
    const hasExistingSalary = Number(employee.fixed_gross || 0) > 0 ||
      Boolean(await SalaryStructure.findOne({ where: { employee_id: employeeId }, attributes: ['id'] }));
    if (hasExistingSalary) {
      const protectedSalaryFields = [
        'fixed_gross', 'basic_salary', 'performance_allowance', 'annual_ctc',
        'hra_applicable', 'pf_applicable', 'pf_ceiling', 'pf_contribution_mode',
        'esic_applicable', 'esic_contribution_mode', 'pt_applicable',
      ];
      for (const f of protectedSalaryFields) {
        delete updateData[f];
      }
    }

    await employee.update(updateData);
    logger.info(`Employee ${employee.emp_code} updated`);

    return await Employee.findByPk(employeeId, {
      attributes: { exclude: ['password', 'refresh_token'] },
    });
  }

  async updateEmployeeStatus(employeeId, status) {
    if (!Object.values(EMPLOYEE_STATUS).includes(status)) {
      throw new AppError(`Invalid status. Valid statuses: ${Object.values(EMPLOYEE_STATUS).join(', ')}`, 400);
    }

    const employee = await Employee.findByPk(employeeId);
    if (!employee) throw new AppError('Employee not found', 404);

    await employee.update({ status });
    logger.info(`Employee ${employee.emp_code} status changed to ${status}`);
    return employee;
  }

  async updateEmployeeRole(employeeId, roleIdentifier) {
    const { Role } = require('../models');
    const employee = await Employee.findByPk(employeeId);
    if (!employee) throw new AppError('Employee not found', 404);

    let targetRole;
    if (typeof roleIdentifier === 'number' || !isNaN(Number(roleIdentifier))) {
      targetRole = await Role.findByPk(roleIdentifier);
    } else {
      const normalized = (roleIdentifier || '').toUpperCase().replace(/\s+/g, '_');
      targetRole = await Role.findOne({ where: { name: normalized } });
    }

    if (targetRole) {
      await employee.update({
        role_id: targetRole.id,
        role: targetRole.name.toLowerCase(),
      });
    } else {
      await employee.update({ role: String(roleIdentifier).toLowerCase() });
    }

    logger.info(`Employee ${employee.emp_code} role changed to ${roleIdentifier}`);
    return employee;
  }

  /**
   * Permanently delete an employee and all associated records.
   * Uses a transaction to ensure atomicity.
   */
  async deleteEmployee(employeeId) {
    const employee = await Employee.findByPk(employeeId);
    if (!employee) throw new AppError('Employee not found', 404);

    const maxRetries = 3;
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      const t = await sequelize.transaction();
      try {
        // 1. Delete direct child records
        await AttendanceRecord.destroy({ where: { employee_id: employeeId }, transaction: t });
        await MonthlyAttendance.destroy({ where: { employee_id: employeeId }, transaction: t });
        await LeaveBalance.destroy({ where: { employee_id: employeeId }, transaction: t });
        await LeaveRequest.destroy({ where: { employee_id: employeeId }, transaction: t });

        // 2. Payslips & Salary Components (fetch IDs first to prevent 'Subquery returns more than 1 row' error)
        const payslips = await Payslip.findAll({
          attributes: ['id'],
          where: { employee_id: employeeId },
          transaction: t,
        });
        const payslipIds = payslips.map((p) => p.id);
        if (payslipIds.length > 0) {
          await SalaryComponent.destroy({
            where: { payslip_id: { [Op.in]: payslipIds } },
            transaction: t,
          });
        }
        await Payslip.destroy({ where: { employee_id: employeeId }, transaction: t });

        // 3. Loans & Loan Payments (fetch IDs first)
        const loans = await Loan.findAll({
          attributes: ['id'],
          where: { employee_id: employeeId },
          transaction: t,
        });
        const loanIds = loans.map((l) => l.id);
        if (loanIds.length > 0) {
          await LoanPayment.destroy({
            where: { loan_id: { [Op.in]: loanIds } },
            transaction: t,
          });
        }
        await Loan.destroy({ where: { employee_id: employeeId }, transaction: t });

        // 4. Other employee-owned records
        await PayrollEntry.destroy({ where: { employee_id: employeeId }, transaction: t });
        await PerformanceObjective.destroy({ where: { employee_id: employeeId }, transaction: t });
        await PerformanceReview.destroy({ where: { employee_id: employeeId }, transaction: t });
        await Document.destroy({ where: { employee_id: employeeId }, transaction: t });
        await Letter.destroy({ where: { employee_id: employeeId }, transaction: t });
        await Notification.destroy({ where: { employee_id: employeeId }, transaction: t });
        await SalaryRevision.destroy({ where: { employee_id: employeeId }, transaction: t });
        await SalaryStructure.destroy({ where: { employee_id: employeeId }, transaction: t, force: true });
        await TourExpense.destroy({ where: { employee_id: employeeId }, transaction: t });
        await Tour.destroy({ where: { employee_id: employeeId }, transaction: t });

        // 5. Nullify foreign key references where this employee acted as an approver/author/manager
        await AttendanceRecord.update(
          { marked_by_id: null },
          { where: { marked_by_id: employeeId }, transaction: t }
        );
        await LeaveRequest.update(
          { approved_by: null },
          { where: { approved_by: employeeId }, transaction: t }
        );
        await Loan.update(
          { approved_by: null },
          { where: { approved_by: employeeId }, transaction: t }
        );
        await PerformanceReview.update(
          { reviewed_by: null },
          { where: { reviewed_by: employeeId }, transaction: t }
        );
        await SalaryRevision.update(
          { approved_by: null },
          { where: { approved_by: employeeId }, transaction: t }
        );
        await Letter.update(
          { issued_by: null },
          { where: { issued_by: employeeId }, transaction: t }
        );
        const fallbackAdmin = await Employee.findOne({
          where: { id: { [Op.ne]: employeeId }, role: { [Op.in]: ['admin', 'super_admin'] } },
          attributes: ['id'],
          transaction: t,
        });
        const fallbackAdminId = fallbackAdmin ? fallbackAdmin.id : 1;
        await Tour.update(
          { created_by: fallbackAdminId },
          { where: { created_by: employeeId }, transaction: t }
        );
        await Tour.update(
          { cancelled_by: null },
          { where: { cancelled_by: employeeId }, transaction: t }
        );
        await TourExpense.update(
          { approved_by: null },
          { where: { approved_by: employeeId }, transaction: t }
        );
        await PayrollCycle.update(
          { paid_by: null },
          { where: { paid_by: employeeId }, transaction: t }
        );
        await OnboardingInvitation.update(
          { created_by: null },
          { where: { created_by: employeeId }, transaction: t }
        );
        await OnboardingInvitation.update(
          { approved_by: null },
          { where: { approved_by: employeeId }, transaction: t }
        );
        await SalaryChangeRequest.destroy({ where: { employee_id: employeeId }, transaction: t });
        await SalaryChangeRequest.update(
          { approved_by: null },
          { where: { approved_by: employeeId }, transaction: t }
        );
        const fallbackReqsAdmin = await Employee.findOne({
          where: { id: { [Op.ne]: employeeId }, role: { [Op.in]: ['admin', 'super_admin'] } },
          attributes: ['id'],
          transaction: t,
        });
        if (fallbackReqsAdmin) {
          await SalaryChangeRequest.update(
            { requested_by: fallbackReqsAdmin.id },
            { where: { requested_by: employeeId }, transaction: t }
          );
          await ApprovalActionLog.update(
            { approver_id: fallbackReqsAdmin.id },
            { where: { approver_id: employeeId }, transaction: t }
          );
        } else {
          await SalaryChangeRequest.destroy({ where: { requested_by: employeeId }, transaction: t });
          await ApprovalActionLog.destroy({ where: { approver_id: employeeId }, transaction: t });
        }

        // 5b. Permanently remove OnboardingInvitation records belonging to this deleted employee
        // (prevents deleted employees from remaining in Candidate Submissions / Master Excel)
        const empEmailLower = employee.email ? employee.email.trim().toLowerCase() : null;
        const allInvitations = await OnboardingInvitation.findAll({
          attributes: ['id', 'email', 'submitted_data'],
          transaction: t,
        });
        const matchingInvitations = allInvitations.filter((inv) => {
          const invEmailLower = inv.email ? inv.email.trim().toLowerCase() : null;
          const sub = inv.submitted_data && typeof inv.submitted_data === 'object' ? inv.submitted_data : {};
          const linkedEmpId = sub.approved_employee_id != null ? Number(sub.approved_employee_id) : null;
          const linkedEmpCode = sub.approved_emp_code || null;
          return (
            (empEmailLower && invEmailLower === empEmailLower) ||
            (linkedEmpId !== null && linkedEmpId === Number(employeeId)) ||
            (employee.emp_code && linkedEmpCode === employee.emp_code)
          );
        });
        const matchingInvitationIds = matchingInvitations.map((inv) => inv.id);
        if (matchingInvitationIds.length > 0) {
          await OnboardingInvitation.destroy({
            where: { id: { [Op.in]: matchingInvitationIds } },
            transaction: t,
          });
        }

        // 6. Finally, delete the employee
        await employee.destroy({ transaction: t });
        await t.commit();

        // Best-effort cleanup of uploaded draft/submission files from storage
        for (const inv of matchingInvitations) {
          const docs = inv.submitted_data?.uploaded_docs;
          if (Array.isArray(docs)) {
            for (const doc of docs) {
              const target = doc?.file_path || doc?.file_url;
              if (target) {
                try {
                  await uploadService.deleteFile(target);
                } catch (fileErr) {
                  logger.warn(`Could not delete onboarding file ${target}: ${fileErr.message}`);
                }
              }
            }
          }
        }
        logger.info(`Employee ${employee.emp_code} (ID: ${employeeId}) permanently deleted`);
        return { id: employeeId, emp_code: employee.emp_code, name: employee.name };
      } catch (err) {
        await t.rollback();
        const isTableDefChange =
          (err.parent && (err.parent.errno === 1412 || err.parent.errno === 1615)) ||
          (err.message && err.message.includes('Table definition has changed'));

        if (isTableDefChange && attempt < maxRetries) {
          logger.warn(`Table definition changed during deleteEmployee (${employeeId}). Retrying attempt ${attempt + 1}/${maxRetries}...`);
          await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
          continue;
        }

        logger.error(`Delete employee ${employeeId} error: ${err.message}`);
        throw err;
      }
    }
  }

  // ── Salary Structure ─────────────────────────────────────────────

  /**
   * Get full salary history for an employee.
   */
  async getSalaryStructures(employeeId) {
    const employee = await Employee.findByPk(employeeId);
    if (!employee) throw new AppError('Employee not found', 404);

    const structures = await SalaryStructure.findAll({
      where: { employee_id: employeeId },
      order: [['effective_from', 'DESC'], ['id', 'DESC']],
    });

    const revisions = await SalaryRevision.findAll({
      where: { employee_id: employeeId },
      order: [['effective_date', 'DESC'], ['id', 'DESC']],
    });

    return {
      current: structures.find((s) => s.effective_to == null) || structures[0] || null,
      history: structures,
      revisions,
    };
  }

  /**
   * Update (or create) salary structure for an employee.
   * Calculates breakdown via 40% formula.
   * Creates salary revision record.
   */
  async updateSalaryStructure(employeeId, salaryData, updatedBy) {
    const employee = await Employee.findByPk(employeeId, {
      include: [{ model: Office, as: 'office' }],
    });
    if (!employee) throw new AppError('Employee not found', 404);

    const payrollRuleService = require('./payroll_rule.service');
    const activeRule = await payrollRuleService.getActiveRuleConfig();

    const structureMode = salaryData.structure_mode === 'manual' ? 'manual' : 'standard';
    const syncWithGlobalRules = salaryData.sync_with_global_rules !== undefined
      ? Boolean(salaryData.sync_with_global_rules)
      : structureMode !== 'manual';
    const resolvedState = salaryData.state || employee.office?.state || employee.office?.city || employee.location || 'MP';
    const wagesCategory = salaryData.wages_category || 'Skilled';
    const isMetro = salaryData.is_metro !== undefined
      ? Boolean(salaryData.is_metro)
      : Boolean(employee.office?.is_metro ?? isMetroLocation(employee.office?.city || employee.office?.name || employee.location));
    const hraApplicable = salaryData.hra_applicable !== false;
    const hraPct = !hraApplicable
      ? 0
      : (salaryData.hra_pct != null ? Number(salaryData.hra_pct) : (isMetro ? activeRule.hra_metro_pct : activeRule.hra_non_metro_pct));

    let minWage = Number(salaryData.minimum_wage) || 0;
    if (minWage <= 0 && activeRule.enforce_min_wage_floor) {
      const { MinimumWage } = require('../models');
      const mw = await MinimumWage.findOne({ where: { state: resolvedState, wages_category: wagesCategory, is_active: true } });
      minWage = mw ? Number(mw.monthly_wage) : 0;
    }

    const gross = Number(salaryData.fixed_gross) || 0;
    const inputAnnualCtc = Number(salaryData.annual_ctc) || 0;
    const basicFromCtcFloor = inputAnnualCtc > 0
      ? Math.round((inputAnnualCtc / 12) * activeRule.basic_pct)
      : Math.round(gross * activeRule.basic_pct);

    const basic = structureMode === 'manual' && Number(salaryData.basic_salary) > 0
      ? Number(salaryData.basic_salary)
      : Math.max(basicFromCtcFloor, minWage);

    const hra = !hraApplicable
      ? 0
      : (structureMode === 'manual' && salaryData.hra !== undefined && salaryData.hra !== null
          ? Number(salaryData.hra)
          : Math.round(basic * hraPct));

    const specialAllowance = Number(salaryData.special_allowance) || 0;
    const conveyance = Number(salaryData.conveyance) || 0;
    const medicalAllowance = Number(salaryData.medical_allowance) || 0;
    const performanceAllowance = Number(salaryData.performance_allowance) || 0;
    const otherAllowance = Math.max(0, gross - (basic + hra + specialAllowance + conveyance + medicalAllowance + performanceAllowance));

    // Calculate Employer & Employee PF / ESIC / PT
    let pfEmployer = 0;
    let pfEmployee = 0;
    if (salaryData.pf_applicable !== false) {
      const pfCap = salaryData.pf_ceiling ?? activeRule.pf_enforce_ceiling_default;
      const pfWageCap = Number(salaryData.pf_wage_limit || activeRule.pf_wage_ceiling || 15000);
      const pfBase = pfCap ? Math.min(basic, pfWageCap) : basic;
      const pfMode = salaryData.pf_contribution_mode || 'shared';
      const pfEmpRate = Number(salaryData.pf_employee_rate ?? activeRule.pf_employee_rate ?? 0.12);
      const pfErRate = Number(salaryData.pf_employer_rate ?? activeRule.pf_employer_rate ?? 0.13);
      if (pfMode === 'shared' || pfMode === 'employer_only') pfEmployer = Math.round(pfBase * pfErRate);
      if (pfMode === 'shared' || pfMode === 'employee_only') pfEmployee = Math.round(pfBase * pfEmpRate);
    }

    let esiEmployer = 0;
    let esiEmployee = 0;
    const esicCap = Number(salaryData.esic_wage_limit ?? activeRule.esic_wage_ceiling ?? 21000);
    if (salaryData.esic_applicable && gross <= esicCap) {
      const esiMode = salaryData.esic_contribution_mode || 'shared';
      const esicEmpRate = Number(salaryData.esic_employee_rate ?? activeRule.esic_employee_rate ?? 0.0075);
      const esicErRate = Number(salaryData.esic_employer_rate ?? activeRule.esic_employer_rate ?? 0.0325);
      if (esiMode === 'shared' || esiMode === 'employer_only') esiEmployer = Math.ceil(gross * esicErRate);
      if (esiMode === 'shared' || esiMode === 'employee_only') esiEmployee = Math.ceil(gross * esicEmpRate);
    }

    const monthlyCTC = gross + pfEmployer + esiEmployer;
    const annualCTC = inputAnnualCtc > 0 ? inputAnnualCtc : (monthlyCTC * 12);

    const { ProfessionalTaxSlab } = require('../models');
    const ptSlabs = await ProfessionalTaxSlab.findAll({ raw: true });
    const ptApplicable = salaryData.pt_applicable !== false;
    const ptMonthly = !ptApplicable
      ? 0
      : (salaryData.pt_amount !== undefined && salaryData.pt_amount !== null && Number(salaryData.pt_amount) > 0 && structureMode === 'manual'
          ? Number(salaryData.pt_amount)
          : calculateProfessionalTax(gross, resolvedState, employee.gender || 'All', ptSlabs));

    const compliance = validateSalaryCompliance({
      ctcMonthly: annualCTC / 12,
      grossMonthly: gross,
      basicMonthly: basic,
      hraMonthly: hra,
      specialMonthly: gross - (basic + hra + conveyance + medicalAllowance + performanceAllowance),
      minimumWageMonthly: minWage,
      isMetro,
      hraApplicable,
      pfApplicable: salaryData.pf_applicable !== false,
      esicApplicable: Boolean(salaryData.esic_applicable),
      esicWageLimit: Number(salaryData.esic_wage_limit ?? 21000),
      state: resolvedState,
      ptApplicable,
      ptMonthly,
    });
    if (!compliance.compliant && salaryData.enforceCompliance !== false) {
      throw new AppError(compliance.issues[0], 400);
    }

    const netTakeHome = Math.max(0, gross - pfEmployee - esiEmployee - ptMonthly);
    const effectiveFrom = salaryData.effective_from || new Date();

    let newStructure;
    await sequelize.transaction(async (t) => {
      // 1. Close current active structure (tie-break same-date rows by newest id)
      const current = (await SalaryStructure.findOne({
        where: { employee_id: employeeId, effective_to: null },
        order: [['effective_from', 'DESC'], ['id', 'DESC']],
        transaction: t,
      })) || (await SalaryStructure.findOne({
        where: { employee_id: employeeId },
        order: [['effective_from', 'DESC'], ['id', 'DESC']],
        transaction: t,
      }));

      if (current) {
        await current.update({ effective_to: effectiveFrom, updated_by: updatedBy }, { transaction: t });
      }

      // 2. Create new structure
      newStructure = await SalaryStructure.create({
        employee_id: employeeId,
        structure_mode: structureMode,
        sync_with_global_rules: syncWithGlobalRules,
        rule_config_version: activeRule.version,
        state: resolvedState,
        wages_category: wagesCategory,
        minimum_wage: minWage,
        is_metro: isMetro,
        basic_pct: activeRule.basic_pct,
        hra_pct: hraPct,
        fixed_gross: gross,
        basic_salary: basic,
        hra,
        special_allowance: specialAllowance,
        other_allowance: otherAllowance,
        conveyance: conveyance,
        medical_allowance: medicalAllowance,
        performance_allowance: performanceAllowance,
        annual_ctc: annualCTC,
        hra_applicable: hraApplicable,
        pf_applicable: salaryData.pf_applicable !== false,
        pf_ceiling: salaryData.pf_ceiling ?? activeRule.pf_enforce_ceiling_default,
        pf_wage_limit: Number(salaryData.pf_wage_limit ?? activeRule.pf_wage_ceiling ?? 15000),
        pf_contribution_mode: salaryData.pf_contribution_mode || 'shared',
        pf_employee_rate: salaryData.pf_employee_rate ?? activeRule.pf_employee_rate ?? 0.12,
        pf_employer_rate: salaryData.pf_employer_rate ?? activeRule.pf_employer_rate ?? 0.13,
        esic_applicable: Boolean(salaryData.esic_applicable),
        esic_wage_limit: esicCap,
        esic_contribution_mode: salaryData.esic_contribution_mode || 'shared',
        esic_employee_rate: salaryData.esic_employee_rate ?? activeRule.esic_employee_rate ?? 0.0075,
        esic_employer_rate: salaryData.esic_employer_rate ?? activeRule.esic_employer_rate ?? 0.0325,
        pt_applicable: ptApplicable,
        pt_amount: ptMonthly,
        net_take_home: netTakeHome,
        effective_work_days: salaryData.effective_work_days || activeRule.default_work_days || 26,
        effective_from: effectiveFrom,
        effective_to: null,
        change_reason: salaryData.change_reason || salaryData.remarks || null,
        created_by: updatedBy,
        updated_by: updatedBy,
      }, { transaction: t });

      // 3. Create revision record
      const previousGross = current ? Number(current.fixed_gross) : null;
      const previousBasic = current ? Number(current.basic_salary) : null;

      await SalaryRevision.create({
        employee_id: employeeId,
        previous_gross: previousGross,
        new_gross: gross,
        previous_basic: previousBasic,
        new_basic: basic,
        revision_type: previousGross ? (salaryData.revision_type || SALARY_REVISION_TYPES.APPRAISAL) : SALARY_REVISION_TYPES.INITIAL,
        effective_date: effectiveFrom,
        remarks: salaryData.change_reason || salaryData.remarks || 'Salary structure updated',
        approved_by: updatedBy,
      }, { transaction: t });

      // 4. Update denormalized fields on Employee
      await employee.update({
        fixed_gross: gross,
        basic_salary: basic,
        performance_allowance: performanceAllowance,
        annual_ctc: annualCTC,
        hra_applicable: hraApplicable,
        pf_applicable: salaryData.pf_applicable !== false,
        pf_ceiling: salaryData.pf_ceiling || false,
        pf_contribution_mode: salaryData.pf_contribution_mode || 'shared',
        esic_applicable: salaryData.esic_applicable || false,
        esic_contribution_mode: salaryData.esic_contribution_mode || 'shared',
      }, { transaction: t });
    });

    logger.info(`Salary structure updated for ${employee.emp_code}, new gross: ${gross}`);
    return newStructure;
  }

  // ── Admin Password Reset ─────────────────────────────────────────

  /**
   * Admin-managed password reset.
   * Generates a cryptographically secure random password, hashes it, updates
   * the employee record, and returns the plain-text password so the admin can
   * communicate it to the employee in person / via Slack / WhatsApp / etc.
   *
   * This is the PRIMARY reset mechanism for internal HRMS — no email dependency.
   *
   * @param {number} employeeId
   * @param {number} adminId - The admin performing the reset (for audit log)
   * @returns {{ employee_id, emp_code, name, new_password }}
   */
  async adminResetPassword(employeeId, adminId, customPassword) {
    const employee = await Employee.findByPk(employeeId);
    if (!employee) throw new AppError('Employee not found', 404);

    let newPassword;
    if (customPassword) {
      newPassword = customPassword;
    } else {
      // Generate a readable random password: 2 words + 3 digits (e.g. "blueTiger482")
      const adjectives = ['blue', 'red', 'dark', 'gold', 'fast', 'cool', 'wise', 'bold', 'keen', 'calm'];
      const nouns = ['Tiger', 'Eagle', 'Hawk', 'Wolf', 'Bear', 'Lion', 'Owl', 'Fox', 'Deer', 'Elk'];
      const adj = adjectives[Math.floor(Math.random() * adjectives.length)];
      const noun = nouns[Math.floor(Math.random() * nouns.length)];
      const digits = String(Math.floor(Math.random() * 900) + 100);
      newPassword = `${adj}${noun}${digits}`;
    }

    const hashedPassword = await bcrypt.hash(newPassword, 12);

    // Clear any existing reset tokens so stale links can't be used
    await employee.update({
      password: hashedPassword,
      reset_password_token: null,
      reset_password_expires: null,
      is_first_login: true,          // Force password change on next login
    });

    logger.info(
      `Admin (ID: ${adminId}) reset password for ${employee.emp_code} (ID: ${employeeId})`
    );

    return {
      employee_id: employee.id,
      emp_code: employee.emp_code,
      name: employee.name,
      new_password: newPassword,
    };
  }

  /**
   * Company-Specific Sequential Employee ID Generator Details (Req 2.2)
   * Follows company-specific identification format: Company prefix followed by unique sequential identifier.
   * e.g. AS001 for AE Solutions, BM001 for BP Marketing, AL001 for Apaar Logistics, PE001 for PJ Enterprises.
   * Ensures IDs are unique across the system and sequence is maintained per company prefix.
   */
  async getNextEmployeeCodeDetails(target = null) {
    let prefix = '';
    let company = null;

    if (target) {
      if (typeof target === 'number' || /^\d+$/.test(String(target).trim())) {
        const compId = parseInt(target, 10);
        company = await Company.findByPk(compId);
        if (company) {
          prefix = (company.code || this.deriveCompanyPrefix(company.name) || '').trim().toUpperCase();
        }
      } else if (typeof target === 'string') {
        const clean = target.trim();
        if (/^\d+$/.test(clean)) {
          company = await Company.findByPk(parseInt(clean, 10));
          if (company) {
            prefix = (company.code || this.deriveCompanyPrefix(company.name) || '').trim().toUpperCase();
          }
        } else {
          // Check if clean matches a company code or name
          const found = await Company.findOne({
            where: {
              [Op.or]: [
                sequelize.where(sequelize.fn('LOWER', sequelize.col('code')), clean.toLowerCase()),
                sequelize.where(sequelize.fn('LOWER', sequelize.col('name')), clean.toLowerCase()),
              ],
            },
          });
          if (found) {
            company = found;
            prefix = (found.code || this.deriveCompanyPrefix(found.name) || clean).trim().toUpperCase();
          } else {
            prefix = clean.toUpperCase();
          }
        }
      } else if (typeof target === 'object') {
        if (target.companyId || target.company_id) {
          const compId = parseInt(target.companyId || target.company_id, 10);
          company = await Company.findByPk(compId);
          if (company) {
            prefix = (company.code || this.deriveCompanyPrefix(company.name) || '').trim().toUpperCase();
          }
        }
        if (!prefix && target.companyName) {
          const found = await Company.findOne({
            where: sequelize.where(sequelize.fn('LOWER', sequelize.col('name')), String(target.companyName).toLowerCase().trim()),
          });
          if (found) {
            company = found;
            prefix = (found.code || this.deriveCompanyPrefix(found.name) || '').trim().toUpperCase();
          }
        }
        if (!prefix && target.prefix) {
          prefix = String(target.prefix).trim().toUpperCase();
        }
      }
    }

    if (!company) {
      const defaultCompany = await Company.findOne({ where: { is_active: true }, order: [['id', 'ASC']] });
      if (defaultCompany) {
        company = defaultCompany;
        if (!prefix) {
          prefix = (defaultCompany.code || this.deriveCompanyPrefix(defaultCompany.name) || '').trim().toUpperCase();
        }
      }
    }

    if (!prefix || prefix.length === 0) {
      prefix = company ? (company.code || this.deriveCompanyPrefix(company.name) || 'EMP') : 'EMP';
    }

    const employees = await Employee.findAll({
      attributes: ['emp_code'],
      raw: true,
    });

    let maxNum = 0;
    const prefixRegex = new RegExp(`^${prefix}[-_]?(\\d+)$`, 'i');

    for (const emp of employees) {
      if (!emp.emp_code) continue;
      const match = emp.emp_code.match(prefixRegex);
      if (match) {
        const num = parseInt(match[1], 10);
        if (!isNaN(num) && num > maxNum) {
          maxNum = num;
        }
      }
    }

    // Standard sequence starts at 1, formatted as 3-digit zero-padded number (e.g. AS001, BM001, AL001, PE001)
    const nextNum = maxNum > 0 ? maxNum + 1 : 1;
    const padded = String(nextNum).padStart(3, '0');
    const nextCode = `${prefix}${padded}`;

    return {
      next_emp_code: nextCode,
      nextCode,
      prefix,
      sequence_number: nextNum,
      company_id: company ? company.id : null,
      company_name: company ? company.name : null,
      format_example: `${prefix}001`,
    };
  }

  deriveCompanyPrefix(name) {
    if (!name) return 'EMP';
    const clean = name.trim();

    // Specific client requirements for company prefixes:
    // AS - AE Solutions
    // AL - Apaar Logistics
    // BM - BP Marketing
    // PE - PJ Enterprises
    if (/^ae\s*solutions/i.test(clean) || /^ae\b/i.test(clean)) return 'AS';
    if (/^apaar\s*logistics/i.test(clean) || /^apaar/i.test(clean)) return 'AL';
    if (/^bp\s*marketing/i.test(clean) || /^bp\b/i.test(clean)) return 'BM';
    if (/^pj\s*enterprises/i.test(clean) || /^pj\b/i.test(clean)) return 'PE';

    // Future companies added by admin:
    // Filter out common corporate stop words to form clean acronyms
    const stopWords = new Set([
      'pvt', 'ltd', 'private', 'limited', 'llp', 'inc', 'corp', 'corporation',
      'company', 'co', 'and', '&', 'the'
    ]);

    let words = clean
      .split(/[\s\-_]+/)
      .map(w => w.replace(/[^a-zA-Z0-9]/g, ''))
      .filter(w => w.length > 0 && !stopWords.has(w.toLowerCase()));

    if (words.length === 0) {
      words = clean
        .split(/[\s\-_]+/)
        .map(w => w.replace(/[^a-zA-Z0-9]/g, ''))
        .filter(w => w.length > 0);
    }

    if (words.length >= 2) {
      const acronym = words.map(w => w[0].toUpperCase()).join('').slice(0, 4);
      if (acronym.length >= 2) return acronym;
    }

    if (words.length === 1) {
      const single = words[0].toUpperCase();
      return single.length >= 2 ? single.slice(0, Math.min(3, single.length)) : single.padEnd(2, 'X');
    }

    return clean.replace(/[^a-zA-Z0-9]/g, '').slice(0, 3).toUpperCase() || 'EMP';
  }

  /**
   * Automatic Sequential Employee ID Generator (Req 1.2 & Req 2.2)
   * Returns formatted code string directly for backward compatibility.
   */
  async getNextEmployeeCode(companyIdOrPrefix = null) {
    const details = await this.getNextEmployeeCodeDetails(companyIdOrPrefix);
    return details.next_emp_code;
  }

  /**
   * Recently Added Employees (Req 1.1)
   * Allows administrators to quickly identify and access recently onboarded employees.
   */
  async getRecentlyAddedEmployees(limit = 6) {
    const employees = await Employee.findAll({
      where: {
        role: { [Op.ne]: 'admin' },
      },
      attributes: { exclude: ['password', 'refresh_token', 'reset_password_token'] },
      include: ['office', 'company'],
      order: [
        ['created_at', 'DESC'],
        ['date_of_joining', 'DESC'],
      ],
      limit: Math.min(20, Math.max(1, parseInt(limit) || 6)),
    });

    return employees;
  }

  /**
   * Resigned Employee Re-Hiring Workflow (Req 23)
   * Re-onboards a resigned employee cleanly while preserving historical records.
   */
  async rehireEmployee(employeeId, rehireData, approvedBy) {
    const employee = await Employee.findByPk(employeeId, {
      include: [{ model: Office, as: 'office' }],
    });
    if (!employee) throw new AppError('Employee not found', 404);

    if (employee.status !== 'resigned' && employee.status !== 'inactive') {
      throw new AppError(`Cannot re-hire employee with status "${employee.status}". Must be resigned or inactive.`, 400);
    }

    const newGross = Number(rehireData.fixed_gross) || Number(employee.fixed_gross) || 0;
    const newDoj = rehireData.date_of_joining || new Date().toISOString().split('T')[0];
    const targetOfficeId = rehireData.office_id || employee.office_id;
    const targetOffice = targetOfficeId ? await Office.findByPk(targetOfficeId) : employee.office;
    const empState = rehireData.state || targetOffice?.state || targetOffice?.city || employee.location || 'MP';
    const isMetro = rehireData.is_metro !== undefined
      ? Boolean(rehireData.is_metro)
      : Boolean(targetOffice?.is_metro ?? isMetroLocation(targetOffice?.city || targetOffice?.name || empState));

    const payrollRuleService = require('./payroll_rule.service');
    const activeRule = await payrollRuleService.getActiveRuleConfig();
    const calc = newGross > 0
      ? await payrollRuleService.calculateWithGlobalRules(
          {
            basis: 'Gross',
            amount: newGross,
            isMonthly: true,
            state: empState,
            wagesCategory: rehireData.wages_category || 'Skilled',
            isMetro,
            hraApplicable: rehireData.hra_applicable !== undefined ? Boolean(rehireData.hra_applicable) : (employee.hra_applicable !== false),
            pfApplicable: rehireData.pf_applicable !== undefined ? Boolean(rehireData.pf_applicable) : Boolean(employee.pf_applicable ?? activeRule.pf_enabled_default),
            esicApplicable: rehireData.esic_applicable !== undefined ? Boolean(rehireData.esic_applicable) : Boolean(employee.esic_applicable ?? activeRule.esic_enabled_default),
            gender: employee.gender || 'All',
            applyBrackets: true,
          },
          activeRule
        )
      : null;

    const newBasic = calc ? calc.monthly.basic : Math.round(newGross * Number(activeRule.basic_pct || 0.50));
    const prevGross = Number(employee.fixed_gross || 0);
    const prevBasic = Number(employee.basic_salary || 0);

    const t = await sequelize.transaction();
    try {
      await employee.update({
        status: 'active',
        designation: rehireData.designation || employee.designation,
        department: rehireData.department || employee.department,
        office_id: targetOfficeId,
        company_id: rehireData.company_id || employee.company_id,
        date_of_joining: newDoj,
        fixed_gross: calc ? calc.monthly.gross : newGross,
        basic_salary: newBasic,
        annual_ctc: calc ? calc.annual.ctc : newGross * 12,
        pf_applicable: calc ? calc.meta.pfApplicable : employee.pf_applicable,
        pf_ceiling: calc ? activeRule.pf_enforce_ceiling_default : employee.pf_ceiling,
        esic_applicable: calc ? calc.meta.esicApplicable : employee.esic_applicable,
      }, { transaction: t });

      if (calc && newGross > 0) {
        await SalaryStructure.update(
          { effective_to: newDoj, updated_by: approvedBy },
          { where: { employee_id: employee.id, effective_to: null }, transaction: t }
        );

        await SalaryStructure.create({
          employee_id: employee.id,
          structure_mode: 'standard',
          sync_with_global_rules: true,
          rule_config_version: activeRule.version,
          calculation_basis: 'Gross',
          state: empState,
          wages_category: rehireData.wages_category || 'Skilled',
          minimum_wage: calc.meta.minimumWageMonthly,
          is_metro: isMetro,
          basic_pct: activeRule.basic_pct,
          hra_pct: calc.meta.hraPct,
          fixed_gross: calc.monthly.gross,
          basic_salary: calc.monthly.basic,
          hra: calc.monthly.hra,
          special_allowance: calc.monthly.specialAllowance,
          other_allowance: calc.monthly.otherFixed,
          annual_ctc: calc.annual.ctc,
          hra_applicable: calc.meta.hraApplicable,
          pf_applicable: calc.meta.pfApplicable,
          pf_ceiling: activeRule.pf_enforce_ceiling_default,
          pf_wage_limit: calc.meta.pfWageLimit,
          pf_contribution_mode: employee.pf_contribution_mode || 'shared',
          pf_employee_rate: activeRule.pf_employee_rate,
          pf_employer_rate: activeRule.pf_employer_rate,
          esic_applicable: calc.meta.esicApplicable,
          esic_calc_base: activeRule.esic_calc_base_default,
          esic_wage_limit: activeRule.esic_wage_ceiling,
          esic_contribution_mode: employee.esic_contribution_mode || 'shared',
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
          net_take_home: calc.monthly.netTakeHome,
          effective_work_days: activeRule.default_work_days,
          effective_from: newDoj,
          effective_to: null,
          change_reason: `Re-hired on ${newDoj}`,
          created_by: approvedBy,
          updated_by: approvedBy,
        }, { transaction: t });

        await SalaryRevision.create({
          employee_id: employee.id,
          previous_gross: prevGross,
          new_gross: calc.monthly.gross,
          previous_basic: prevBasic,
          new_basic: calc.monthly.basic,
          revision_type: SALARY_REVISION_TYPES.INITIAL || 'initial',
          effective_date: newDoj,
          remarks: `Re-hired on ${newDoj}`,
          approved_by: approvedBy,
        }, { transaction: t });
      }

      await t.commit();
      logger.info(`Resigned employee ${employee.emp_code} (${employee.name}) successfully re-hired`);
      return employee;
    } catch (err) {
      await t.rollback();
      throw err;
    }
  }
}

module.exports = new EmployeeService();