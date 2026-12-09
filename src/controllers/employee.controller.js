const employeeService = require('../services/employee.service');
const { Employee, Company, Office, Role, SalaryStructure, OnboardingInvitation } = require('../models');
const { success, paginated } = require('../utils/response');
const logger = require('../utils/logger');
const XLSX = require('xlsx');

class EmployeeController {
  async getMyProfile(req, res, next) {
    try {
      const employeeId = req.employee.id;
      const result = await employeeService.getEmployeeById(employeeId);
      return success(res, 'Profile fetched', result, 200);
    } catch (err) {
      logger.error(`Get my profile error: ${err.message}`);
      return next(err);
    }
  }

  async updateMyProfile(req, res, next) {
    try {
      const employeeId = req.employee.id;
      const updateData = req.body;
      const result = await employeeService.updateEmployee(employeeId, updateData);
      return success(res, 'Profile updated', result, 200);
    } catch (err) {
      logger.error(`Update my profile error: ${err.message}`);
      return next(err);
    }
  }

  async getAllEmployees(req, res, next) {
    try {
      const { page, limit, department, role, status, search, company_id, office_id } = req.query;
      const result = await employeeService.getAllEmployees({ page, limit, department, role, status, search, company_id, office_id });
      return paginated(res, 'Employees fetched', result.data, result.pagination, 200);
    } catch (err) {
      logger.error(`Get all employees error: ${err.message}`);
      return next(err);
    }
  }

  async getEmployeeById(req, res, next) {
    try {
      const { id } = req.params;
      const result = await employeeService.getEmployeeById(id);
      return success(res, 'Employee fetched', result, 200);
    } catch (err) {
      logger.error(`Get employee by id error: ${err.message}`);
      return next(err);
    }
  }

  async updateEmployee(req, res, next) {
    try {
      const { id } = req.params;
      const updateData = req.body;
      const result = await employeeService.updateEmployee(id, updateData);
      return success(res, 'Employee updated', result, 200);
    } catch (err) {
      logger.error(`Update employee error: ${err.message}`);
      return next(err);
    }
  }

  async updateEmployeeStatus(req, res, next) {
    try {
      const { id } = req.params;
      const { status } = req.body;
      const result = await employeeService.updateEmployeeStatus(id, status);
      return success(res, 'Employee status updated', result, 200);
    } catch (err) {
      logger.error(`Update employee status error: ${err.message}`);
      return next(err);
    }
  }

  async updateEmployeeRole(req, res, next) {
    try {
      const { id } = req.params;
      const { role } = req.body;
      const result = await employeeService.updateEmployeeRole(id, role);
      return success(res, 'Employee role updated', result, 200);
    } catch (err) {
      logger.error(`Update employee role error: ${err.message}`);
      return next(err);
    }
  }

  async toggleLeaveAccess(req, res, next) {
    try {
      const { id } = req.params;
      const { is_leave_allowed } = req.body;
      const allowed = Boolean(is_leave_allowed);
      const employee = await employeeService.getEmployeeById(id);
      const currentModules = employee.app_modules || {};
      const updatedModules = { ...currentModules, leave: allowed };

      const result = await employeeService.updateEmployee(id, {
        is_leave_allowed: allowed,
        app_modules: updatedModules,
      });
      return success(
        res,
        `Leave module ${result.is_leave_allowed ? 'enabled' : 'disabled'} for ${result.name}`,
        result,
        200
      );
    } catch (err) {
      logger.error(`Toggle leave access error: ${err.message}`);
      return next(err);
    }
  }

  async updateAppModules(req, res, next) {
    try {
      const { id } = req.params;
      const {
        is_attendance_allowed,
        is_leave_allowed,
        is_payroll_allowed,
        is_loans_allowed,
        is_documents_allowed,
        is_letters_allowed,
        app_modules,
      } = req.body;

      const employee = await employeeService.getEmployeeById(id);
      const currentModules = employee.app_modules || {
        attendance: employee.is_attendance_allowed !== false,
        leave: employee.is_leave_allowed !== false,
        payroll: employee.is_payroll_allowed !== false,
        loans: employee.is_loans_allowed !== false,
        documents: employee.is_documents_allowed !== false,
        letters: employee.is_letters_allowed !== false,
      };

      const updatedModules = {
        ...currentModules,
        ...(app_modules || {}),
      };

      if (is_attendance_allowed !== undefined) updatedModules.attendance = Boolean(is_attendance_allowed);
      if (is_leave_allowed !== undefined) updatedModules.leave = Boolean(is_leave_allowed);
      if (is_payroll_allowed !== undefined) updatedModules.payroll = Boolean(is_payroll_allowed);
      if (is_loans_allowed !== undefined) updatedModules.loans = Boolean(is_loans_allowed);
      if (is_documents_allowed !== undefined) updatedModules.documents = Boolean(is_documents_allowed);
      if (is_letters_allowed !== undefined) updatedModules.letters = Boolean(is_letters_allowed);

      const updatePayload = {
        is_attendance_allowed: updatedModules.attendance !== false,
        is_leave_allowed: updatedModules.leave !== false,
        is_payroll_allowed: updatedModules.payroll !== false,
        is_loans_allowed: updatedModules.loans !== false,
        is_documents_allowed: updatedModules.documents !== false,
        is_letters_allowed: updatedModules.letters !== false,
        app_modules: updatedModules,
      };

      const result = await employeeService.updateEmployee(id, updatePayload);
      return success(
        res,
        `Mobile app module permissions successfully updated for ${result.name}`,
        result,
        200
      );
    } catch (err) {
      logger.error(`Update app modules error: ${err.message}`);
      return next(err);
    }
  }

  // ── Salary Structure ─────────────────────────────────────────────

  async getEmployeeSalary(req, res, next) {
    try {
      const { id } = req.params;
      const result = await employeeService.getSalaryStructures(id);
      return success(res, 'Salary structure fetched', result, 200);
    } catch (err) {
      logger.error(`Get employee salary error: ${err.message}`);
      return next(err);
    }
  }

  async updateEmployeeSalary(req, res, next) {
    try {
      const { id } = req.params;
      const salaryData = req.body;
      const updatedBy = req.employee.id;
      const { SalaryStructure, Employee } = require('../models');
      const emp = await Employee.findByPk(id, { attributes: ['id', 'fixed_gross'] });
      const existingStruct = await SalaryStructure.findOne({ where: { employee_id: id }, attributes: ['id'] });

      // If employee already has a salary structure or fixed_gross > 0, enforce Management Prior Approval workflow
      if (existingStruct || (emp && Number(emp.fixed_gross) > 0)) {
        const salaryChangeService = require('../services/salary_change.service');
        const { isSuperAdmin } = require('../middleware/rbac.middleware');
        const isMgmt = isSuperAdmin(req.employee) ||
          (req.employee.permissions || []).includes('payroll:approve_salary_change');
        const result = await salaryChangeService.submitChangeRequest(id, salaryData, updatedBy, {
          isManagementApprover: isMgmt,
        });
        return success(
          res,
          result.pending_approval
            ? 'Salary change submitted for Management approval'
            : 'Salary structure updated and logged with Management approval',
          result,
          result.pending_approval ? 202 : 200
        );
      }

      // Initial salary setup for new employee without structure
      const result = await employeeService.updateSalaryStructure(id, salaryData, updatedBy);
      return success(res, 'Initial salary structure configured', result, 201);
    } catch (err) {
      logger.error(`Update employee salary error: ${err.message}`);
      return next(err);
    }
  }

  async deleteEmployee(req, res, next) {
    try {
      const { id } = req.params;
      const result = await employeeService.deleteEmployee(id);
      return success(res, `Employee ${result.emp_code} deleted permanently`, result, 200);
    } catch (err) {
      logger.error(`Delete employee error: ${err.message}`);
      return next(err);
    }
  }

  // ── Admin Password Reset ──────────────────────────────────────────

  /**
   * Admin resets an employee's password directly.
   * Returns the new plain-text password so the admin can communicate it to
   * the employee through a side channel (in person / Slack / WhatsApp).
   */
  async adminResetPassword(req, res, next) {
    try {
      const { id } = req.params;
      const { customPassword } = req.body;
      const adminId = req.employee.id;
      const result = await employeeService.adminResetPassword(id, adminId, customPassword);
      return success(res, 'Password reset successfully', result, 200);
    } catch (err) {
      logger.error(`Admin reset password error: ${err.message}`);
      return next(err);
    }
  }

  // ── Company-Specific Sequential Employee ID (Req 2.2) ──
  async getNextCode(req, res, next) {
    try {
      const target = req.query.company_id || req.query.companyId || req.query.prefix || null;
      const result = await employeeService.getNextEmployeeCodeDetails(target);
      return success(res, 'Next company-specific sequential employee code generated', result, 200);
    } catch (err) {
      logger.error(`Get next employee code error: ${err.message}`);
      return next(err);
    }
  }

  // ── Recently Added Employees (Req 1.1) ──
  async getRecentlyAdded(req, res, next) {
    try {
      const limit = req.query.limit || 6;
      const employees = await employeeService.getRecentlyAddedEmployees(limit);
      return success(res, 'Recently added employees retrieved successfully', employees, 200);
    } catch (err) {
      logger.error(`Get recently added employees error: ${err.message}`);
      return next(err);
    }
  }

  // ── Resigned Employee Re-Hiring (Req 23) ──
  async rehire(req, res, next) {
    try {
      const { id } = req.params;
      const rehireData = req.body;
      const approvedBy = req.employee.id;
      const result = await employeeService.rehireEmployee(id, rehireData, approvedBy);
      return success(res, `Employee ${result.emp_code} re-hired successfully`, result, 200);
    } catch (err) {
      logger.error(`Rehire employee error: ${err.message}`);
      return next(err);
    }
  }

  // ── Export Full Onboarding & Employee Master Excel ──
  async exportOnboardingMasterExcel(req, res, next) {
    try {
      const employees = await Employee.findAll({
        order: [['id', 'ASC']],
        include: [
          { model: Company, as: 'company', attributes: ['id', 'name', 'code', 'email', 'phone', 'city', 'state'], required: false },
          { model: Office, as: 'office', attributes: ['id', 'name', 'code', 'city', 'state', 'is_metro', 'address'], required: false },
          { model: Role, as: 'roleDetails', attributes: ['id', 'name'], required: false },
          { model: SalaryStructure, as: 'salaryStructures', required: false },
        ],
      });

      let invitations = [];
      try {
        invitations = await OnboardingInvitation.findAll({
          order: [['id', 'DESC']],
          include: [
            { model: Company, as: 'company', attributes: ['name'], required: false },
            { model: Office, as: 'office', attributes: ['name', 'city'], required: false },
          ],
        });
      } catch (invErr) {
        logger.warn(`Could not load invitations with associations: ${invErr.message}, loading bare invitations`);
        invitations = await OnboardingInvitation.findAll({ order: [['id', 'DESC']] });
      }
      const onboardingInvitationService = require('../services/onboarding_invitation.service');
      invitations = await onboardingInvitationService.filterOrphanedApprovedInvitations(invitations);

      // Map invitations by email and phone for quick fallback lookup
      const invMap = {};
      invitations.forEach((inv) => {
        if (inv.email) invMap[inv.email.trim().toLowerCase()] = inv;
        if (inv.phone) invMap[inv.phone.trim()] = inv;
      });

      const payrollRuleService = require('../services/payroll_rule.service');
      const activeRule = await payrollRuleService.getActiveRuleConfig();

      // Sheet 1: Employee Onboarding Master (Complete Profile, KYC & Statutory Details)
      const empRows = employees.map((emp, index) => {
        const sortedStructs = Array.isArray(emp.salaryStructures)
          ? [...emp.salaryStructures].sort((a, b) => (b.id || 0) - (a.id || 0))
          : [];
        const struct = sortedStructs.find((s) => s.effective_to == null) || sortedStructs[0] || {};
        const matchedInv = invMap[emp.email?.trim().toLowerCase()] || invMap[emp.phone?.trim()] || {};
        const sub = (matchedInv.submitted_data && typeof matchedInv.submitted_data === 'object') ? matchedInv.submitted_data : {};
        const docs = typeof emp.documents === 'object' && emp.documents ? emp.documents : {};
        const docsList = Object.keys(docs).filter(k => !!docs[k]).join(', ') || (emp.profile_image ? 'Photo' : (matchedInv.submitted_data ? 'Submitted via Onboarding Portal' : 'None'));

        const fixedGross = Number(emp.fixed_gross) || Number(struct.fixed_gross) || Number(sub.fixed_gross) || Number(matchedInv.fixed_gross) || 0;
        const isMetro = struct.is_metro !== undefined ? Boolean(struct.is_metro) : Boolean(emp.office?.is_metro);
        const basicSalary = Number(struct.basic_salary) || Number(emp.basic_salary) || Math.round(fixedGross * activeRule.basic_pct);
        const hra = struct.hra_applicable === false ? 0 : (Number(struct.hra) || Math.round(basicSalary * (isMetro ? activeRule.hra_metro_pct : activeRule.hra_non_metro_pct)));
        const specialAllowance = Number(struct.special_allowance) || Math.max(0, fixedGross - basicSalary - hra);
        const annualCtc = Number(struct.annual_ctc) || Number(emp.annual_ctc) || (fixedGross * 12);
        const pfApp = struct.pf_applicable !== undefined ? Boolean(struct.pf_applicable) : (emp.pf_applicable !== false);
        const esicApp = struct.esic_applicable !== undefined ? Boolean(struct.esic_applicable) : Boolean(emp.esic_applicable);
        const pfCap = struct.pf_ceiling ?? emp.pf_ceiling ?? activeRule.pf_enforce_ceiling_default;
        const pfBase = pfCap ? Math.min(basicSalary, activeRule.pf_wage_ceiling) : basicSalary;
        const erPf = pfApp ? Math.round(pfBase * Number(struct.pf_employer_rate ?? activeRule.pf_employer_rate)) : 0;
        const eePf = pfApp ? Math.round(pfBase * Number(struct.pf_employee_rate ?? activeRule.pf_employee_rate)) : 0;
        const erEsic = esicApp && fixedGross <= activeRule.esic_wage_ceiling ? Math.ceil(fixedGross * Number(struct.esic_employer_rate ?? activeRule.esic_employer_rate)) : 0;
        const eeEsic = esicApp && fixedGross <= activeRule.esic_wage_ceiling ? Math.ceil(fixedGross * Number(struct.esic_employee_rate ?? activeRule.esic_employee_rate)) : 0;
        const gratuityMo = Math.round(basicSalary * activeRule.gratuity_rate);
        const bonusMo = struct.bonus_applicable ? Math.round((Number(struct.statutory_bonus || struct.exgratia_bonus) || (basicSalary * 12 * activeRule.bonus_rate)) / 12) : 0;
        const ptMo = struct.pt_applicable === false ? 0 : (Number(struct.pt_amount) || 0);

        return {
          'Sr No': index + 1,
          'Employee ID': emp.emp_code || '',
          'Full Name': emp.name || sub.name || matchedInv.candidate_name || '',
          'Employment Status': (emp.status || 'active').toUpperCase(),
          'Company': emp.company?.name || emp.company_name || matchedInv.company?.name || 'BP Marketing',
          'Work Location / Office': emp.office?.name || emp.location || matchedInv.office?.name || 'Indore HQ',
          'City': emp.office?.city || matchedInv.office?.city || 'Indore',
          'State': emp.office?.state || 'MP',
          'Department': emp.department || sub.department || matchedInv.department || 'Operations',
          'Designation': emp.designation || sub.designation || matchedInv.designation || 'Staff',
          'Role / Access Group': emp.roleDetails?.name || emp.role || 'Staff',
          'Date of Joining': emp.date_of_joining ? new Date(emp.date_of_joining).toLocaleDateString('en-IN') : (sub.date_of_joining || ''),
          'Work Email': emp.email || matchedInv.email || '',
          'Mobile Number': emp.phone || sub.phone || matchedInv.phone || '',
          'Date of Birth': emp.date_of_birth ? new Date(emp.date_of_birth).toLocaleDateString('en-IN') : (sub.date_of_birth || sub.dob || ''),
          'Gender': (emp.gender || sub.gender || 'male').toUpperCase(),
          'Marital Status': (emp.marital_status || sub.marital_status || 'unmarried').toUpperCase(),
          'Blood Group': emp.blood_group || sub.blood_group || '',
          'Father / Husband Name': emp.father_or_husband_name || sub.father_or_husband_name || sub.father_husband_name || '',
          'Present Address': emp.address || sub.present_address || sub.address || '',
          'Permanent Address': sub.permanent_address || emp.address || sub.address || '',
          'Aadhaar Number': emp.aadhaar_number || sub.aadhaar_number || sub.aadhaar || '',
          'PAN Card Number': emp.pan_number || sub.pan_number || sub.pan || '',
          'UAN Number': emp.uan || sub.uan || '',
          'PF Number': emp.pf_number || sub.pf_number || '',
          'ESIC IP Number': emp.esic_number || sub.esic_number || sub.esi_number || '',
          'PF Applicable': (emp.pf_applicable !== false) ? 'Yes' : 'No',
          'ESIC Applicable': emp.esic_applicable ? 'Yes' : 'No',
          'Bank Name': emp.bank_name || sub.bank_name || '',
          'Account Number': emp.bank_account_number ? String(emp.bank_account_number) : (sub.bank_account_number ? String(sub.bank_account_number) : ''),
          'IFSC Code': emp.ifsc_code || sub.ifsc_code || '',
          'Payment Mode': emp.payment_mode || sub.payment_mode || 'Bank Transfer',
          'Emergency Contact Person': emp.emergency_contact_name || sub.emergency_contact_name || '',
          'Emergency Contact Relation': emp.emergency_contact_relation || sub.emergency_contact_relation || '',
          'Emergency Contact Phone': emp.emergency_contact_phone || sub.emergency_contact_phone || sub.emergency_phone || '',
          'Nominee Name': sub.nominee_name || '',
          'Nominee Relation': sub.nominee_relation || '',
          'Nominee DOB': sub.nominee_dob ? new Date(sub.nominee_dob).toLocaleDateString('en-IN') : '',
          'Monthly Fixed Gross (₹)': fixedGross,
          'Annual CTC (₹)': annualCtc,
          'Basic Salary Monthly (₹)': basicSalary,
          'HRA Monthly (₹)': hra,
          'Special Allowance Monthly (₹)': specialAllowance,
          'Employer PF Monthly (₹)': erPf,
          'Employer ESIC Monthly (₹)': erEsic,
          'Gratuity Monthly (₹)': gratuityMo,
          'Statutory Bonus Monthly (₹)': bonusMo,
          'Employee PF Monthly (₹)': eePf,
          'Employee ESIC Monthly (₹)': eeEsic,
          'Professional Tax (₹)': ptMo,
          'Net Take Home Monthly (₹)': Number(struct.net_take_home) || Math.max(0, fixedGross - eePf - eeEsic - ptMo),
          'Shift Timing': `${emp.shift_start_time || '09:30'} - ${emp.shift_end_time || '18:30'}`,
          'Documents On File': docsList,
          'Self-Onboarding Form Status': matchedInv.status ? matchedInv.status.toUpperCase() : (emp.aadhaar_number ? 'VERIFIED' : 'PENDING_SUBMISSION'),
        };
      });

      // Sheet 2: Candidate Onboarding Submissions (All Invitations & Candidate Submitted Records)
      const invRows = invitations.map((inv, idx) => {
        const sub = (inv.submitted_data && typeof inv.submitted_data === 'object') ? inv.submitted_data : {};
        return {
          'Sr No': idx + 1,
          'Candidate Name': inv.candidate_name || sub.name || '',
          'Email Address': inv.email || '',
          'Mobile Phone': inv.phone || sub.phone || '',
          'Company': inv.company?.name || 'BP Marketing',
          'Office / Location': inv.office?.name || sub.location || 'Indore HQ',
          'Designation': inv.designation || sub.designation || 'Executive',
          'Department': inv.department || sub.department || 'Operations',
          'Offered Monthly Gross (₹)': Number(inv.fixed_gross) || Number(sub.fixed_gross) || 0,
          'Onboarding Status': (inv.status || 'pending').toUpperCase(),
          'Invitation Sent Date': inv.createdAt ? new Date(inv.createdAt).toISOString().split('T')[0] : '',
          'Invitation Expires Date': inv.expires_at ? new Date(inv.expires_at).toISOString().split('T')[0] : '',
          'Approval Date': inv.approved_at ? new Date(inv.approved_at).toISOString().split('T')[0] : 'Pending',
          'Aadhaar Submitted': sub.aadhaar_number || sub.aadhaar || 'Pending',
          'PAN Submitted': sub.pan_number || sub.pan || 'Pending',
          'UAN Submitted': sub.uan || 'Pending',
          'PF Number Submitted': sub.pf_number || 'Pending',
          'ESIC Submitted': sub.esic_number || sub.esi_number || 'Pending',
          'Bank Name Submitted': sub.bank_name || 'Pending',
          'Account No Submitted': sub.bank_account_number ? String(sub.bank_account_number) : 'Pending',
          'IFSC Submitted': sub.ifsc_code || 'Pending',
          'Father / Husband Name': sub.father_or_husband_name || sub.father_husband_name || 'Pending',
          'Address Submitted': sub.address || sub.present_address || 'Pending',
          'Emergency Contact Person': sub.emergency_contact_name || 'Pending',
          'Emergency Contact Phone': sub.emergency_contact_phone || sub.emergency_phone || 'Pending',
          'Nominee Name': sub.nominee_name || 'Pending',
          'Nominee Relation': sub.nominee_relation || 'Pending',
          'Appointment Letter Status': sub.appointment_status || 'Not Issued',
          'Appointment Signed At': sub.appointment_signed_at ? new Date(sub.appointment_signed_at).toLocaleString('en-IN') : 'Pending',
          'Rejection Reason': inv.rejection_reason || 'N/A',
        };
      });

      // Sheet 3: Salary & Statutory Structure Master (Wage Code 2026 Compliant)
      const salaryRows = employees.map((emp, idx) => {
        const sortedStructs = Array.isArray(emp.salaryStructures)
          ? [...emp.salaryStructures].sort((a, b) => (b.id || 0) - (a.id || 0))
          : [];
        const struct = sortedStructs.find((s) => s.effective_to == null) || sortedStructs[0] || {};
        const matchedInv = invMap[emp.email?.trim().toLowerCase()] || invMap[emp.phone?.trim()] || {};
        const sub = (matchedInv.submitted_data && typeof matchedInv.submitted_data === 'object') ? matchedInv.submitted_data : {};
        const gross = Number(emp.fixed_gross) || Number(struct.fixed_gross) || Number(sub.fixed_gross) || 0;
        const isMetro = struct.is_metro !== undefined ? Boolean(struct.is_metro) : Boolean(emp.office?.is_metro);
        const basic = Number(struct.basic_salary) || Number(emp.basic_salary) || Math.round(gross * activeRule.basic_pct);
        const hra = struct.hra_applicable === false ? 0 : (Number(struct.hra) || Math.round(basic * (isMetro ? activeRule.hra_metro_pct : activeRule.hra_non_metro_pct)));
        const special = Number(struct.special_allowance) || Math.max(0, gross - basic - hra);
        const ctc = Number(struct.annual_ctc) || Number(emp.annual_ctc) || (gross * 12);
        const pfApp = struct.pf_applicable !== undefined ? Boolean(struct.pf_applicable) : (emp.pf_applicable !== false);
        const esicApp = struct.esic_applicable !== undefined ? Boolean(struct.esic_applicable) : Boolean(emp.esic_applicable);
        const pfCap = struct.pf_ceiling ?? emp.pf_ceiling ?? activeRule.pf_enforce_ceiling_default;
        const pfCapLimit = Number(struct.pf_wage_limit || activeRule.pf_wage_ceiling || 15000);
        const pfBase = pfCap ? Math.min(basic, pfCapLimit) : basic;
        const erPf = pfApp ? Math.round(pfBase * Number(struct.pf_employer_rate ?? activeRule.pf_employer_rate)) : 0;
        const eePf = pfApp ? Math.round(pfBase * Number(struct.pf_employee_rate ?? activeRule.pf_employee_rate)) : 0;
        const esicCapLimit = Number(struct.esic_wage_limit || activeRule.esic_wage_ceiling || 21000);
        const esicBaseAmt = String(struct.esic_calc_base || activeRule.esic_calc_base_default || 'Gross').toLowerCase() === 'basic' ? basic : gross;
        const erEsic = esicApp && gross <= esicCapLimit ? Math.ceil(esicBaseAmt * Number(struct.esic_employer_rate ?? activeRule.esic_employer_rate)) : 0;
        const eeEsic = esicApp && gross <= esicCapLimit ? Math.ceil(esicBaseAmt * Number(struct.esic_employee_rate ?? activeRule.esic_employee_rate)) : 0;
        const gratApp = struct.gratuity_applicable !== undefined ? Boolean(struct.gratuity_applicable) : (activeRule.gratuity_enabled_default !== false);
        const gratuity = gratApp ? Math.round(basic * Number(struct.gratuity_pct ?? activeRule.gratuity_rate)) : 0;
        const bonus = struct.bonus_applicable ? Math.round((Number(struct.statutory_bonus || struct.exgratia_bonus) || (basic * 12 * Number(struct.bonus_pct ?? activeRule.bonus_rate))) / 12) : 0;
        const pt = struct.pt_applicable === false ? 0 : (Number(struct.pt_amount) || 0);
        const netTakeHome = Number(struct.net_take_home) || Math.max(0, gross - eePf - eeEsic - pt);

        return {
          'Sr No': idx + 1,
          'Employee ID': emp.emp_code || '',
          'Employee Name': emp.name || '',
          'Designation': emp.designation || '',
          'Department': emp.department || '',
          'Location': emp.office?.name || emp.location || '',
          'Annual CTC (₹)': ctc,
          'Monthly Fixed Gross (₹)': gross,
          'Basic Salary': basic,
          'House Rent Allowance (HRA)': hra,
          'Special Allowance': special,
          'Employer PF': erPf,
          'Employer ESIC': erEsic,
          'Gratuity': gratuity,
          'Statutory Bonus': bonus,
          'Total Employer Statutory': erPf + erEsic + gratuity + bonus,
          'Employee PF': eePf,
          'Employee ESIC': eeEsic,
          'Professional Tax (PT)': pt,
          'Total Employee Deductions': eePf + eeEsic + pt,
          'Net Monthly Take Home': netTakeHome,
          'Structure Status': struct.id ? 'Configured' : 'Wage Code Default Applied',
        };
      });

      const wb = XLSX.utils.book_new();

      // Sheet 1
      const ws1 = XLSX.utils.json_to_sheet(empRows);
      const colWidths1 = Object.keys(empRows[0] || {}).map(key => ({
        wch: Math.max(key.length, 16)
      }));
      ws1['!cols'] = colWidths1;
      XLSX.utils.book_append_sheet(wb, ws1, 'Employee Onboarding Master');

      // Sheet 2
      if (invRows.length > 0) {
        const ws2 = XLSX.utils.json_to_sheet(invRows);
        const colWidths2 = Object.keys(invRows[0] || {}).map(key => ({
          wch: Math.max(key.length, 16)
        }));
        ws2['!cols'] = colWidths2;
        XLSX.utils.book_append_sheet(wb, ws2, 'Candidate Submissions');
      }

      // Sheet 3
      const ws3 = XLSX.utils.json_to_sheet(salaryRows);
      const colWidths3 = Object.keys(salaryRows[0] || {}).map(key => ({
        wch: Math.max(key.length, 16)
      }));
      ws3['!cols'] = colWidths3;
      XLSX.utils.book_append_sheet(wb, ws3, 'Salary & Statutory Master');

      const excelBuffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
      const filename = `Employee_Onboarding_Master_${new Date().toISOString().split('T')[0]}.xlsx`;

      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      return res.send(excelBuffer);
    } catch (err) {
      logger.error(`Export onboarding master excel error: ${err.message}`);
      return next(err);
    }
  }
}

module.exports = new EmployeeController();