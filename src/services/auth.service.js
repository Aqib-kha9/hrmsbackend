const bcrypt = require('bcryptjs');
const { Employee, Role, SalaryStructure, SalaryRevision, LeaveBalance, Letter, Notification, Office, sequelize } = require('../models');
const { generateAccessToken, generateRefreshToken, verifyRefreshToken } = require('../utils/jwt');
const { AppError } = require('../middleware/error.middleware');
const logger = require('../utils/logger');
const { LEAVE_DEFAULTS, LEAVE_TYPES, SALARY_REVISION_TYPES, LEAVE_ACCRUAL } = require('../utils/constants');
const offerLetterService = require('./offer_letter.service');
const emailService = require('./email.service');

class AuthService {
  async login(email, password) {
    const employee = await Employee.findOne({ 
      where: { email },
      include: [
        'office',
        'company',
        {
          association: 'roleDetails',
          include: [
            {
              association: 'permissions',
              attributes: ['slug', 'module', 'action'],
              through: { attributes: [] },
            },
          ],
        },
      ]
    });
    if (!employee) {
      throw new AppError('Invalid email or password', 401);
    }

    if (employee.status !== 'active') {
      throw new AppError('Your account is not active. Contact HR.', 403);
    }

    const isPasswordValid = await bcrypt.compare(password, employee.password);
    if (!isPasswordValid) {
      throw new AppError('Invalid email or password', 401);
    }

    const accessToken = generateAccessToken({ id: employee.id, role: employee.role, emp_code: employee.emp_code });
    const refreshToken = generateRefreshToken({ id: employee.id });

    // Store refresh token and update last login
    await employee.update({
      refresh_token: refreshToken,
      last_login_at: new Date(),
      is_first_login: false,
    });

    logger.info(`Employee ${employee.emp_code} logged in successfully`);

    let permissions = [];
    if (employee.roleDetails && employee.roleDetails.permissions) {
      permissions = employee.roleDetails.permissions.map((p) => p.slug);
    }
    const roleNormalized = (employee.role || '').toUpperCase();
    const roleDetailsNormalized = (employee.roleDetails?.name || '').toUpperCase();
    const isSuper = (
      roleNormalized === 'SUPER_ADMIN' ||
      roleNormalized === 'ADMIN' ||
      roleDetailsNormalized === 'SUPER_ADMIN' ||
      roleDetailsNormalized === 'ADMIN' ||
      employee.id === 1
    );

    if (isSuper) {
      if (!permissions.includes('*')) permissions.unshift('*');
    } else if (permissions.length === 0 && employee.role) {
      try {
        const fallbackRole = await Role.findOne({
          where: { name: roleNormalized },
          include: [
            {
              association: 'permissions',
              attributes: ['slug'],
              through: { attributes: [] },
            },
          ],
        });
        if (fallbackRole && fallbackRole.permissions) {
          permissions = fallbackRole.permissions.map((p) => p.slug);
          if (!employee.role_id) {
            employee.update({ role_id: fallbackRole.id }).catch(() => {});
          }
        }
      } catch (_) {}
    }

    return {
      token: accessToken,
      refreshToken,
      permissions,
      employee: {
        id: employee.id,
        emp_code: employee.emp_code,
        name: employee.name,
        email: employee.email,
        phone: employee.phone,
        role: (employee.roleDetails?.name || employee.role || 'employee').toLowerCase(),
        role_id: employee.role_id,
        permissions,
        role_details: employee.roleDetails ? {
          id: employee.roleDetails.id,
          name: employee.roleDetails.name,
          display_name: employee.roleDetails.display_name,
        } : null,
        designation: employee.designation,
        department: employee.department,
        office_id: employee.office_id,
        company_id: employee.company_id,
        profile_image: employee.profile_image,
        is_first_login: employee.is_first_login,
        date_of_joining: employee.date_of_joining,
        location: employee.office ? employee.office.name : employee.location,
        company_name: employee.company ? employee.company.name : employee.company_name,
        fixed_gross: employee.fixed_gross,
        basic_salary: employee.basic_salary,
        pf_applicable: employee.pf_applicable,
        pf_ceiling: employee.pf_ceiling,
        pf_contribution_mode: employee.pf_contribution_mode || 'shared',
        pf_employment_date: employee.pf_employment_date,
        esic_applicable: employee.esic_applicable,
        esic_contribution_mode: employee.esic_contribution_mode || 'shared',
        esic_number: employee.esic_number,
        marital_status: employee.marital_status,
        father_or_husband_name: employee.father_or_husband_name,
        blood_group: employee.blood_group,
        lic_details: employee.lic_details,
        aadhaar_number: employee.aadhaar_number,
        payment_mode: employee.payment_mode || 'Bank Transfer',
        bank_name: employee.bank_name,
        bank_account_number: employee.bank_account_number,
        ifsc_code: employee.ifsc_code,
        pan_number: employee.pan_number,
        pf_number: employee.pf_number,
        uan: employee.uan,
        emergency_contact_name: employee.emergency_contact_name,
        emergency_contact_phone: employee.emergency_contact_phone,
        emergency_contact_relation: employee.emergency_contact_relation,
        shift_start_time: employee.shift_start_time,
        shift_end_time: employee.shift_end_time,
        is_attendance_allowed: employee.is_attendance_allowed !== false,
        is_leave_allowed: employee.is_leave_allowed !== false,
        is_payroll_allowed: employee.is_payroll_allowed !== false,
        is_loans_allowed: employee.is_loans_allowed !== false,
        is_documents_allowed: employee.is_documents_allowed !== false,
        is_letters_allowed: employee.is_letters_allowed !== false,
        app_modules: employee.app_modules || {
          attendance: employee.is_attendance_allowed !== false,
          leave: employee.is_leave_allowed !== false,
          payroll: employee.is_payroll_allowed !== false,
          loans: employee.is_loans_allowed !== false,
          documents: employee.is_documents_allowed !== false,
          letters: employee.is_letters_allowed !== false,
        },
      },
    };
  }

  /**
   * Production onboarding: Creates Employee, SalaryStructure, SalaryRevision,
   * LeaveBalances, Offer Letter, and sends welcome email — all in one transaction.
   *
   * @param {object} employeeData - Full onboarding payload:
   *   Core: emp_code, name, email, phone, password, designation, department, role,
   *         date_of_joining, date_of_birth, gender, address, office_id
   *   Bank: bank_name, bank_account_number, ifsc_code
   *   Statutory: pan_number, pf_number, uan
   *   Location: location, company_name
   *   Emergency: emergency_contact_name, emergency_contact_relation
   *   Salary: fixed_gross, pf_applicable, pf_ceiling, esic_applicable, pt_applicable,
   *           special_allowance, conveyance, medical_allowance, effective_work_days
   *   Send: send_offer_letter (boolean, default true)
   * @param {number} issuedBy - Admin employee ID who initiated onboarding
   * @returns {object} Created employee summary with onboarding status
   */
  async register(employeeData, issuedBy = null) {
    const existingEmployee = await Employee.findOne({
      where: { email: employeeData.email },
    });

    if (existingEmployee) {
      if (existingEmployee.status === 'resigned') {
        throw new AppError(
          `Candidate with email "${employeeData.email}" has previously resigned from the organization (Emp ID: ${existingEmployee.emp_code}, Name: ${existingEmployee.name}). Normal onboarding is blocked to prevent accidental duplicate accounts. Please use the Re-Hiring workflow to reactivate.`,
          409
        );
      }
      throw new AppError('Employee with this email already exists', 409);
    }

    // Check PAN if provided (Req 23)
    const panClean = employeeData.pan_number ? employeeData.pan_number.trim().toUpperCase() : null;
    if (panClean) {
      const existingPan = await Employee.findOne({ where: { pan_number: panClean } });
      if (existingPan) {
        if (existingPan.status === 'resigned') {
          throw new AppError(
            `An employee with PAN "${panClean}" has previously resigned from the organization (Emp ID: ${existingPan.emp_code}, Name: ${existingPan.name}). Please use the Re-Hiring workflow.`,
            409
          );
        }
        throw new AppError(`Employee with PAN ${panClean} already exists (${existingPan.emp_code} - ${existingPan.name})`, 409);
      }
    }

    // Check Aadhaar if provided
    const aadhaarClean = (employeeData.aadhaar_number || employeeData.aadhaar) ? (employeeData.aadhaar_number || employeeData.aadhaar).toString().trim() : null;
    if (aadhaarClean && aadhaarClean.length === 12) {
      const existingAadhaar = await Employee.findOne({ where: { aadhaar_number: aadhaarClean } });
      if (existingAadhaar) {
        if (existingAadhaar.status === 'resigned') {
          throw new AppError(
            `An employee with Aadhaar ending in "${aadhaarClean.slice(-4)}" has previously resigned from the organization (Emp ID: ${existingAadhaar.emp_code}, Name: ${existingAadhaar.name}). Please use the Re-Hiring workflow.`,
            409
          );
        }
        throw new AppError(`Employee with Aadhaar ending in ${aadhaarClean.slice(-4)} already exists (${existingAadhaar.emp_code} - ${existingAadhaar.name})`, 409);
      }
    }

    // Automatic Sequential Company-Specific Employee ID (Req 2.2)
    let empCode = employeeData.emp_code ? employeeData.emp_code.trim().toUpperCase() : null;
    const companyId = employeeData.company_id;
    const employeeService = require('./employee.service');

    // Optional Universal Account Number (UAN) validation (format checked only if provided)
    const uanClean = employeeData.uan ? String(employeeData.uan).trim().replace(/\s/g, '') : '';
    if (uanClean && !/^\d{12}$/.test(uanClean)) {
      throw new AppError('Universal Account Number (UAN) must be exactly 12 digits (e.g. 101234567890)', 400);
    }

    if (!empCode || empCode === '' || empCode.startsWith('TEMP')) {
      empCode = await employeeService.getNextEmployeeCode(companyId);
    }

    const existingCode = await Employee.findOne({
      where: sequelize.where(
        sequelize.fn('LOWER', sequelize.col('emp_code')),
        empCode.toLowerCase()
      ),
    });

    if (existingCode) {
      if (!employeeData.emp_code || employeeData.emp_code.trim() === '' || employeeData.emp_code.startsWith('TEMP')) {
        empCode = await employeeService.getNextEmployeeCode(companyId);
      } else {
        throw new AppError(
          `Employee ID "${empCode}" is already in use by another employee (${existingCode.name}). Employee IDs must be unique within the identification scheme.`,
          409
        );
      }
    }

    const plainPassword = employeeData.password || 'Password@123';
    const hashedPassword = await bcrypt.hash(plainPassword, 12);
    const sendOfferLetter = employeeData.send_offer_letter === true; // default false

    // Calculate salary structure via Single-Source Global Payroll Rule Engine
    const payrollRuleService = require('./payroll_rule.service');
    const resolvedOffice = employeeData.office_id
      ? await Office.findByPk(employeeData.office_id, { attributes: ['id', 'name', 'city', 'state', 'is_metro'] }).catch(() => null)
      : null;
    const empState = employeeData.state || resolvedOffice?.state || resolvedOffice?.city || employeeData.location || 'MP';
    const wagesCategory = employeeData.wages_category || 'Skilled';
    const grossInput = Number(employeeData.fixed_gross) || 0;
    const ctcInput = Number(employeeData.annual_ctc) || 0;
    const calcBasis = ctcInput > 0 && grossInput <= 0 ? 'CTC' : (employeeData.calculation_basis || 'Gross');
    const targetAmt = calcBasis === 'CTC' ? (ctcInput || grossInput * 12) : grossInput;

    const ruleCalc = await payrollRuleService.calculateWithGlobalRules({
      basis: calcBasis,
      amount: targetAmt,
      isMonthly: calcBasis !== 'CTC',
      state: empState,
      wagesCategory,
      location: employeeData.location || resolvedOffice?.city || resolvedOffice?.name || empState,
      isMetro: employeeData.is_metro !== undefined ? Boolean(employeeData.is_metro) : resolvedOffice?.is_metro,
      hraApplicable: employeeData.hra_applicable !== false,
      otherFixedAllowances: (Number(employeeData.conveyance) || 0) + (Number(employeeData.medical_allowance) || 0) + (Number(employeeData.performance_allowance) || 0),
      isOtherFixedMonthly: true,
      pfApplicable: employeeData.pf_applicable !== false,
      pfCeiling: employeeData.pf_ceiling,
      employerPfPct: employeeData.pf_employer_rate !== undefined ? Number(employeeData.pf_employer_rate) : undefined,
      employeePfPct: employeeData.pf_employee_rate !== undefined ? Number(employeeData.pf_employee_rate) : undefined,
      esicApplicable: Boolean(employeeData.esic_applicable),
      employerEsicPct: employeeData.esic_employer_rate !== undefined ? Number(employeeData.esic_employer_rate) : undefined,
      employeeEsicPct: employeeData.esic_employee_rate !== undefined ? Number(employeeData.esic_employee_rate) : undefined,
      ptApplicable: employeeData.pt_applicable !== false,
      gender: employeeData.gender || 'All',
    });

    const activeRule = ruleCalc.ruleMeta.activeConfig;
    const gross = grossInput > 0 ? grossInput : ruleCalc.monthly.gross;
    const basic = ruleCalc.monthly.basic;
    const hraApplicable = ruleCalc.meta.hraApplicable;
    const hra = ruleCalc.monthly.hra;
    const specialAllowance = Number(employeeData.special_allowance) || ruleCalc.monthly.specialAllowance || 0;
    const conveyance = Number(employeeData.conveyance) || 0;
    const medicalAllowance = Number(employeeData.medical_allowance) || 0;
    const performanceAllowance = Number(employeeData.performance_allowance) || 0;
    const otherAllowance = Math.max(0, gross - (basic + hra + specialAllowance + conveyance + medicalAllowance + performanceAllowance));
    const effectiveWorkDays = employeeData.effective_work_days || activeRule.default_work_days || 26;
    const annualCTC = ctcInput > 0 ? ctcInput : ruleCalc.annual.ctc;

    // Execute onboarding in a transaction with automatic deadlock retry
    let result;
    const MAX_RETRIES = 3;
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        result = await sequelize.transaction(async (t) => {
          // 0. Resolve RBAC role_id matching role string (case-insensitive)
          const rawRole = (employeeData.role || 'employee').trim();
          const roleLookupName = rawRole.toUpperCase().replace(/\s+/g, '_');
          const matchedRole = await Role.findOne({ where: { name: roleLookupName }, transaction: t }).catch(() => null);
          const cleanStr = (val) => (typeof val === 'string' && val.trim() === '' ? null : (val ?? null));

          // 1. Create Employee
          const employee = await Employee.create({
            emp_code: empCode,
            name: employeeData.name,
            email: employeeData.email,
            phone: cleanStr(employeeData.phone),
            password: hashedPassword,
            designation: cleanStr(employeeData.designation),
            department: cleanStr(employeeData.department),
            hr_manager: cleanStr(employeeData.hr_manager || employeeData.hrManager),
            role: rawRole.toLowerCase().replace(/\s+/g, '_'),
            role_id: matchedRole ? matchedRole.id : null,
            date_of_joining: cleanStr(employeeData.date_of_joining),
            date_of_birth: cleanStr(employeeData.date_of_birth),
            gender: cleanStr(employeeData.gender),
            marital_status: cleanStr(employeeData.marital_status) || 'unmarried',
            father_or_husband_name: cleanStr(employeeData.father_or_husband_name || employeeData.father_husband_name),
            address: cleanStr(employeeData.address),
            office_id: employeeData.office_id || null,
            company_id: employeeData.company_id || null,
            status: 'active',
            is_first_login: true,
            // Salary denormalized (Single-Source synced)
            fixed_gross: gross,
            basic_salary: basic,
            performance_allowance: performanceAllowance,
            annual_ctc: annualCTC,
            hra_applicable: hraApplicable,
            pf_applicable: ruleCalc.meta.pfApplicable,
            pf_ceiling: employeeData.pf_ceiling !== undefined ? Boolean(employeeData.pf_ceiling) : activeRule.pf_enforce_ceiling_default,
            pf_contribution_mode: employeeData.pf_contribution_mode || 'shared',
            pf_employment_date: cleanStr(employeeData.pf_employment_date),
            esic_applicable: ruleCalc.meta.esicApplicable,
            esic_contribution_mode: employeeData.esic_contribution_mode || 'shared',
            esic_number: cleanStr(employeeData.esic_number),
            // Bank
            bank_name: cleanStr(employeeData.bank_name),
            bank_account_number: cleanStr(employeeData.bank_account_number),
            ifsc_code: cleanStr(employeeData.ifsc_code),
            payment_mode: cleanStr(employeeData.payment_mode) || 'Bank Transfer',
            // Statutory
            pan_number: panClean || null,
            aadhaar_number: aadhaarClean || null,
            lic_details: cleanStr(employeeData.lic_details),
            blood_group: cleanStr(employeeData.blood_group),
            pf_number: cleanStr(employeeData.pf_number),
            uan: uanClean || null,
            // Location
            location: cleanStr(employeeData.location),
            company_name: cleanStr(employeeData.company_name) || 'Apaar Logistics & Cold Supply Chain Pvt Ltd',
            // Emergency
            emergency_contact_name: cleanStr(employeeData.emergency_contact_name),
            emergency_contact_phone: cleanStr(employeeData.emergency_contact_phone || employeeData.emergency_phone),
            emergency_contact_relation: cleanStr(employeeData.emergency_contact_relation),
            // Shift configuration
            shift_start_time: cleanStr(employeeData.shift_start_time),
            shift_end_time: cleanStr(employeeData.shift_end_time),
            is_rotational_shift: Boolean(employeeData.is_rotational_shift),
            half_day_late_minutes: employeeData.half_day_late_minutes ?? 60,
          }, { transaction: t });

          // 2. Create SalaryStructure (Single Source of Truth)
          const salaryStructure = await SalaryStructure.create({
            employee_id: employee.id,
            calculation_basis: calcBasis,
            structure_mode: employeeData.structure_mode === 'manual' ? 'manual' : 'standard',
            sync_with_global_rules: employeeData.structure_mode !== 'manual',
            rule_config_version: activeRule.version,
            state: empState,
            wages_category: wagesCategory,
            minimum_wage: ruleCalc.meta.minimumWageMonthly,
            is_metro: ruleCalc.meta.isMetro,
            basic_pct: activeRule.basic_pct,
            hra_pct: ruleCalc.meta.hraPct,
            fixed_gross: gross,
            basic_salary: basic,
            hra: hra,
            special_allowance: specialAllowance,
            other_allowance: otherAllowance,
            conveyance: conveyance,
            medical_allowance: medicalAllowance,
            performance_allowance: performanceAllowance,
            annual_ctc: annualCTC,
            hra_applicable: hraApplicable,
            pf_applicable: ruleCalc.meta.pfApplicable,
            pf_ceiling: employeeData.pf_ceiling !== undefined ? Boolean(employeeData.pf_ceiling) : activeRule.pf_enforce_ceiling_default,
            pf_wage_limit: ruleCalc.meta.pfWageLimit,
            pf_contribution_mode: employeeData.pf_contribution_mode || 'shared',
            pf_employee_rate: employeeData.pf_employee_rate ?? activeRule.pf_employee_rate,
            pf_employer_rate: employeeData.pf_employer_rate ?? activeRule.pf_employer_rate,
            esic_applicable: ruleCalc.meta.esicApplicable,
            esic_calc_base: activeRule.esic_calc_base_default,
            esic_wage_limit: activeRule.esic_wage_ceiling,
            esic_contribution_mode: employeeData.esic_contribution_mode || 'shared',
            esic_employee_rate: employeeData.esic_employee_rate ?? activeRule.esic_employee_rate,
            esic_employer_rate: employeeData.esic_employer_rate ?? activeRule.esic_employer_rate,
            gratuity_applicable: ruleCalc.meta.gratuityApplicable,
            gratuity_pct: activeRule.gratuity_rate,
            gratuity_amount: ruleCalc.annual.gratuity,
            bonus_applicable: ruleCalc.meta.bonusApplicable,
            bonus_pct: activeRule.bonus_rate,
            statutory_bonus: ruleCalc.annual.statutoryBonus,
            exgratia_bonus: ruleCalc.annual.exgratiaBonus,
            pt_applicable: ruleCalc.meta.ptApplicable,
            pt_amount: ruleCalc.monthly.pt,
            net_take_home: ruleCalc.monthly.netTakeHome,
            effective_work_days: effectiveWorkDays,
            effective_from: employeeData.date_of_joining || new Date(),
            created_by: issuedBy,
            updated_by: issuedBy,
          }, { transaction: t });

          // 3. Create SalaryRevision (initial record)
          await SalaryRevision.create({
            employee_id: employee.id,
            previous_gross: null,
            new_gross: gross,
            previous_basic: null,
            new_basic: basic,
            revision_type: SALARY_REVISION_TYPES.INITIAL,
            effective_date: employeeData.date_of_joining || new Date(),
            remarks: 'Initial salary setup during onboarding',
            approved_by: issuedBy,
          }, { transaction: t });

          const now = new Date();
          const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

          // 4. Create initial LeaveBalance record for the new employee
          await LeaveBalance.create({
            employee_id: employee.id,
            available: LEAVE_ACCRUAL.MONTHLY_ACCRUAL,
            used: 0,
            admin_granted: 0,
            lapsed: 0,
            last_accrual_month: currentMonth,
            consecutive_no_usage_months: 0,
          }, { transaction: t });

          // 4b. Create Appointment Letter record
          const appointmentLetter = await Letter.create({
            employee_id: employee.id,
            type: 'appointment',
            title: `Appointment Letter — ${employeeData.designation || 'Employment'}`,
            content: `Appointment letter issued for the position of ${employeeData.designation || 'N/A'} effective ${employeeData.date_of_joining || 'joining date'}.`,
            issued_date: new Date(),
            issued_by: issuedBy,
            status: 'issued',
          }, { transaction: t });

          // 4c. Create Welcome Notification
          await Notification.create({
            employee_id: employee.id,
            title: 'Welcome Aboard! 🎉',
            message: `Welcome to Apaar Logistics & Cold Supply Chain Pvt Ltd, ${employeeData.name}! Your employee code is ${employee.emp_code}. Please complete your profile and acknowledge your offer letter.`,
            type: 'success',
            category: 'onboarding',
            is_read: false,
          }, { transaction: t });

          return { employee: employee.toJSON(), salaryStructure: salaryStructure.toJSON(), appointmentLetter: appointmentLetter.toJSON() };
        });

        logger.info(`Employee ${result.employee.emp_code} onboarded successfully with salary structure, appointment letter, and welcome notification`);
        break; // Transaction committed successfully
      } catch (error) {
        const isDeadlock = error.parent?.errno === 1213 ||
                           error.original?.errno === 1213 ||
                           error.parent?.code === 'ER_LOCK_DEADLOCK' ||
                           (error.message && error.message.toLowerCase().includes('deadlock'));
        if (isDeadlock && attempt < MAX_RETRIES) {
          logger.warn(`Deadlock detected during onboarding for ${employeeData.email} (attempt ${attempt}/${MAX_RETRIES}). Retrying in ${attempt * 200}ms...`);
          await new Promise(r => setTimeout(r, attempt * 200));
          continue;
        }
        logger.error(`Onboarding failed for ${employeeData.email}:`, error);
        throw new AppError(`Onboarding failed: ${error.message}`, 500);
      }
    }

    // 5. Generate offer letter PDF + send email (outside transaction — if fails, employee is still created)
    let letterRecord = null;
    let emailSent = false;
    if (sendOfferLetter) {
      try {
        // Re-fetch the employee instance to use in offer letter
        const employee = await Employee.findByPk(result.employee.id);
        const salaryStructure = (await SalaryStructure.findOne({
          where: { employee_id: result.employee.id, effective_to: null },
          order: [['effective_from', 'DESC'], ['id', 'DESC']],
        })) || (await SalaryStructure.findOne({
          where: { employee_id: result.employee.id },
          order: [['effective_from', 'DESC'], ['id', 'DESC']],
        }));

        const { letter, emailResult } = await offerLetterService.issueAndSendOfferLetter(
          employee,
          salaryStructure,
          plainPassword,
          issuedBy,
        );
        letterRecord = letter;
        emailSent = emailResult.accepted.length > 0;
      } catch (err) {
        // Non-fatal: employee is still created, but offer letter/email failed
        logger.error(`Offer letter/email failed for ${result.employee.emp_code}:`, err.message);
      }
    }

    return {
      id: result.employee.id,
      emp_code: result.employee.emp_code,
      name: result.employee.name,
      email: result.employee.email,
      phone: result.employee.phone,
      role: result.employee.role,
      designation: result.employee.designation,
      department: result.employee.department,
      office_id: result.employee.office_id,
      date_of_joining: result.employee.date_of_joining,
      location: result.employee.location,
      company_name: result.employee.company_name,
      fixed_gross: result.employee.fixed_gross,
      basic_salary: result.employee.basic_salary,
      pf_applicable: result.employee.pf_applicable,
      pf_ceiling: result.employee.pf_ceiling,
      pf_contribution_mode: result.employee.pf_contribution_mode,
      esic_applicable: result.employee.esic_applicable,
      esic_contribution_mode: result.employee.esic_contribution_mode,
      bank_name: result.employee.bank_name,
      bank_account_number: result.employee.bank_account_number,
      ifsc_code: result.employee.ifsc_code,
      pan_number: result.employee.pan_number,
      pf_number: result.employee.pf_number,
      uan: result.employee.uan,
      emergency_contact_name: result.employee.emergency_contact_name,
      emergency_contact_relation: result.employee.emergency_contact_relation,
      onboarding: {
        salary_structure_created: true,
        leave_balances_created: true,
        appointment_letter_created: true,
        welcome_notification_created: true,
        offer_letter_sent: !!letterRecord,
        welcome_email_sent: emailSent,
        letter_id: letterRecord ? letterRecord.id : null,
      },
    };
  }

  async refreshToken(refreshToken) {
    const decoded = verifyRefreshToken(refreshToken);
    const employee = await Employee.findByPk(decoded.id);

    if (!employee || employee.refresh_token !== refreshToken) {
      throw new AppError('Invalid refresh token', 401);
    }

    if (employee.status !== 'active') {
      throw new AppError('Account is not active', 403);
    }

    const newAccessToken = generateAccessToken({ id: employee.id, role: employee.role, emp_code: employee.emp_code });
    const newRefreshToken = generateRefreshToken({ id: employee.id });

    await employee.update({ refresh_token: newRefreshToken });

    return {
      token: newAccessToken,
      refreshToken: newRefreshToken,
    };
  }

  async changePassword(employeeId, currentPassword, newPassword) {
    const employee = await Employee.findByPk(employeeId);
    if (!employee) {
      throw new AppError('Employee not found', 404);
    }

    const isPasswordValid = await bcrypt.compare(currentPassword, employee.password);
    if (!isPasswordValid) {
      throw new AppError('Current password is incorrect', 401);
    }

    const hashedPassword = await bcrypt.hash(newPassword, 12);
    await employee.update({ password: hashedPassword });

    logger.info(`Employee ${employee.emp_code} changed password`);
    return true;
  }

  /**
   * Forgot password — generate crypto reset token, store hash + expiry,
   * and send email with a reset link containing the raw token.
   *
   * Uses a 1-hour expiry window. Token is hashed before storage (bcrypt)
   * so a leaked database row doesn't expose valid reset tokens.
   */
  async forgotPassword(email) {
    const employee = await Employee.findOne({ where: { email } });
    if (!employee) {
      // Don't reveal whether an account exists — security best practice
      throw new AppError('If that email is registered, a reset link has been sent.', 404);
    }

    if (employee.status !== 'active') {
      throw new AppError('If that email is registered, a reset link has been sent.', 404);
    }

    // Generate a cryptographically random token
    const crypto = require('crypto');
    const rawToken = crypto.randomBytes(32).toString('hex'); // 64-char hex
    const hashedToken = await bcrypt.hash(rawToken, 10);
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

    await employee.update({
      reset_password_token: hashedToken,
      reset_password_expires: expiresAt,
    });

    // Send the reset email (non-blocking — fire and forget)
    emailService.sendPasswordResetEmail(employee, rawToken).catch((err) => {
      logger.error(`Failed to send password reset email to ${email}:`, err.message);
    });

    logger.info(`Password reset token generated for ${employee.emp_code}`);
    return true;
  }

  /**
   * Reset password — validate reset token (hash comparison) and expiry,
   * then update to the new password and clear token fields.
   */
  async resetPassword(token, newPassword) {
    // Find all employees with a non-null reset token that hasn't expired
    const employees = await Employee.findAll({
      where: {
        reset_password_token: { [require('sequelize').Op.ne]: null },
        reset_password_expires: { [require('sequelize').Op.gt]: new Date() },
      },
    });

    // Compare the raw token against each hashed token
    let matchedEmployee = null;
    for (const emp of employees) {
      const isValid = await bcrypt.compare(token, emp.reset_password_token);
      if (isValid) {
        matchedEmployee = emp;
        break;
      }
    }

    if (!matchedEmployee) {
      throw new AppError('Reset token is invalid or has expired. Please request a new one.', 400);
    }

    const hashedPassword = await bcrypt.hash(newPassword, 12);
    await matchedEmployee.update({
      password: hashedPassword,
      reset_password_token: null,
      reset_password_expires: null,
    });

    logger.info(`Password reset successful for ${matchedEmployee.emp_code}`);
    return true;
  }

  async logout(employeeId) {
    const employee = await Employee.findByPk(employeeId);
    if (!employee) {
      throw new AppError('Employee not found', 404);
    }

    await employee.update({ refresh_token: null });
    logger.info(`Employee ${employee.emp_code} logged out`);
    return true;
  }

  async getMe(employeeId) {
    const employee = await Employee.findByPk(employeeId, {
      attributes: { exclude: ['password', 'refresh_token'] },
      include: [
        { association: 'office' },
        { association: 'company' },
        {
          association: 'roleDetails',
          include: [
            {
              association: 'permissions',
              attributes: ['slug', 'module', 'action'],
              through: { attributes: [] },
            },
          ],
        },
      ],
    });

    if (!employee) {
      throw new AppError('Employee not found', 404);
    }

    let permissions = [];
    if (employee.roleDetails && employee.roleDetails.permissions) {
      permissions = employee.roleDetails.permissions.map((p) => p.slug);
    }
    const roleNormalized = (employee.role || '').toUpperCase();
    const roleDetailsNormalized = (employee.roleDetails?.name || '').toUpperCase();
    const isSuper = (
      roleNormalized === 'SUPER_ADMIN' ||
      roleNormalized === 'ADMIN' ||
      roleDetailsNormalized === 'SUPER_ADMIN' ||
      roleDetailsNormalized === 'ADMIN' ||
      employee.id === 1
    );

    if (isSuper) {
      if (!permissions.includes('*')) permissions.unshift('*');
    } else if (permissions.length === 0 && employee.role) {
      try {
        const fallbackRole = await Role.findOne({
          where: { name: roleNormalized },
          include: [
            {
              association: 'permissions',
              attributes: ['slug'],
              through: { attributes: [] },
            },
          ],
        });
        if (fallbackRole && fallbackRole.permissions) {
          permissions = fallbackRole.permissions.map((p) => p.slug);
          if (!employee.role_id) {
            employee.update({ role_id: fallbackRole.id }).catch(() => {});
          }
        }
      } catch (_) {}
    }

    const latestSalary = (await SalaryStructure.findOne({
      where: { employee_id: employeeId, effective_to: null },
      order: [['effective_from', 'DESC'], ['id', 'DESC']],
    })) || (await SalaryStructure.findOne({
      where: { employee_id: employeeId },
      order: [['effective_from', 'DESC'], ['id', 'DESC']],
    }));

    // Fetch ALL active offices in the system so the mobile
    // app can validate geo-fence against every office location (not just
    // the employee's primary office). This enables universal punch
    // in/out across the group — e.g. punch in from any active branch.
    const companyOffices = await Office.findAll({
      where: { is_active: true },
      attributes: ['id', 'name', 'address', 'city', 'latitude', 'longitude', 'radius_meters'],
      order: [['name', 'ASC']],
    });

    // Transform to flat shape matching what the frontend expects
    return {
      id: employee.id,
      emp_code: employee.emp_code,
      name: employee.name,
      email: employee.email,
      phone: employee.phone,
      role: (employee.roleDetails?.name || employee.role || 'employee').toLowerCase(),
      role_id: employee.role_id,
      permissions,
      role_details: employee.roleDetails ? {
        id: employee.roleDetails.id,
        name: employee.roleDetails.name,
        display_name: employee.roleDetails.display_name,
      } : null,
      designation: employee.designation,
      department: employee.department,
      branch: employee.office ? employee.office.name : null,
      office_id: employee.office_id,
      office: employee.office ? {
        id: employee.office.id,
        name: employee.office.name,
        latitude: employee.office.latitude,
        longitude: employee.office.longitude,
        radius_meters: employee.office.radius_meters,
        is_active: employee.office.is_active !== false,
      } : null,
      // All active offices for the company — used by the mobile app to
      // validate geo-fence against every office location so employees can
      // punch in/out from ANY company office, not just their primary one.
      company_offices: companyOffices.map((o) => ({
        id: o.id,
        name: o.name,
        address: o.address,
        city: o.city,
        latitude: o.latitude,
        longitude: o.longitude,
        radius_meters: o.radius_meters,
      })),
      company_id: employee.company_id,
      company: employee.company ? { id: employee.company.id, name: employee.company.name } : null,
      profile_image: employee.profile_image,
      is_first_login: employee.is_first_login,
      status: employee.status,
      last_login_at: employee.last_login_at,
      date_of_joining: employee.date_of_joining,
      date_of_birth: employee.date_of_birth,
      gender: employee.gender,
      address: employee.address,
      // Salary
      fixed_gross: employee.fixed_gross,
      basic_salary: employee.basic_salary,
      pf_applicable: employee.pf_applicable,
      pf_ceiling: employee.pf_ceiling,
      pf_contribution_mode: employee.pf_contribution_mode || 'shared',
      pf_employment_date: employee.pf_employment_date,
      esic_applicable: employee.esic_applicable,
      esic_contribution_mode: employee.esic_contribution_mode || 'shared',
      esic_number: employee.esic_number,
      marital_status: employee.marital_status,
      father_or_husband_name: employee.father_or_husband_name,
      blood_group: employee.blood_group,
      lic_details: employee.lic_details,
      aadhaar_number: employee.aadhaar_number,
      payment_mode: employee.payment_mode || 'Bank Transfer',
      // Bank
      bank_name: employee.bank_name,
      bank_account_number: employee.bank_account_number,
      ifsc_code: employee.ifsc_code,
      // Statutory
      pan_number: employee.pan_number,
      pf_number: employee.pf_number,
      uan: employee.uan,
      // Location
      location: employee.office ? employee.office.name : employee.location,
      company_name: employee.company ? employee.company.name : employee.company_name,
      // Emergency
      emergency_contact_name: employee.emergency_contact_name,
      emergency_contact_phone: employee.emergency_contact_phone,
      emergency_contact_relation: employee.emergency_contact_relation,
      shift_start_time: employee.shift_start_time,
      shift_end_time: employee.shift_end_time,
      is_attendance_allowed: employee.is_attendance_allowed !== false,
      is_leave_allowed: employee.is_leave_allowed !== false,
      is_payroll_allowed: employee.is_payroll_allowed !== false,
      is_loans_allowed: employee.is_loans_allowed !== false,
      is_documents_allowed: employee.is_documents_allowed !== false,
      is_letters_allowed: employee.is_letters_allowed !== false,
      app_modules: employee.app_modules || {
        attendance: employee.is_attendance_allowed !== false,
        leave: employee.is_leave_allowed !== false,
        payroll: employee.is_payroll_allowed !== false,
        loans: employee.is_loans_allowed !== false,
        documents: employee.is_documents_allowed !== false,
        letters: employee.is_letters_allowed !== false,
      },
      // Latest salary structure
      salary_structure: latestSalary ? {
        id: latestSalary.id,
        fixed_gross: latestSalary.fixed_gross,
        basic_salary: latestSalary.basic_salary,
        hra: latestSalary.hra,
        special_allowance: latestSalary.special_allowance,
        other_allowance: latestSalary.other_allowance,
        conveyance: latestSalary.conveyance,
        medical_allowance: latestSalary.medical_allowance,
        pf_applicable: latestSalary.pf_applicable,
        pf_ceiling: latestSalary.pf_ceiling,
        esic_applicable: latestSalary.esic_applicable,
        pt_applicable: latestSalary.pt_applicable,
        effective_work_days: latestSalary.effective_work_days,
        effective_from: latestSalary.effective_from,
      } : null,
    };
  }
}

module.exports = new AuthService();