const {
  ApprovalMatrixConfig,
  ApprovalActionLog,
  Employee,
  Role,
} = require('../models');
const { AppError } = require('../middleware/error.middleware');
const { isSuperAdmin } = require('../middleware/rbac.middleware');
const { Op } = require('sequelize');
const logger = require('../utils/logger');

const DEFAULT_MATRICES = [
  {
    module: 'leave',
    name: 'Standard 2-Level Leave Approval Matrix',
    department: 'ALL',
    min_days: null,
    max_days: null,
    priority: 100,
    is_active: true,
    steps: [
      { level: 1, label: 'Level 1: Reporting Manager', approver_type: 'reporting_manager', role_name: 'MANAGER', employee_id: null },
      { level: 2, label: 'Level 2: HR / Admin', approver_type: 'role', role_name: 'HR', employee_id: null },
    ],
  },
  {
    module: 'expense',
    name: 'Standard 2-Level Expense Approval Matrix',
    department: 'ALL',
    min_amount: null,
    max_amount: null,
    priority: 100,
    is_active: true,
    steps: [
      { level: 1, label: 'Level 1: Reporting Manager', approver_type: 'reporting_manager', role_name: 'MANAGER', employee_id: null },
      { level: 2, label: 'Level 2: HR / Admin', approver_type: 'role', role_name: 'HR', employee_id: null },
    ],
  },
];

class ApprovalMatrixService {
  async seedDefaultMatrices() {
    try {
      const count = await ApprovalMatrixConfig.count();
      if (count === 0) {
        await ApprovalMatrixConfig.bulkCreate(DEFAULT_MATRICES);
        logger.info('✅ Seeded default 2-Level Approval Matrix for Leaves & Expenses');
      }
    } catch (err) {
      logger.warn(`Approval matrix default seed warning: ${err.message}`);
    }
  }

  async getConfigs(moduleName = null) {
    const where = {};
    if (moduleName) where.module = moduleName;
    const rows = await ApprovalMatrixConfig.findAll({
      where,
      order: [['module', 'ASC'], ['priority', 'ASC'], ['id', 'ASC']],
    });
    if (rows.length === 0 && !moduleName) {
      await this.seedDefaultMatrices();
      return await ApprovalMatrixConfig.findAll({
        order: [['module', 'ASC'], ['priority', 'ASC'], ['id', 'ASC']],
      });
    }
    return rows;
  }

  async upsertConfig(data) {
    const {
      id,
      module: modName,
      name,
      department = 'ALL',
      min_amount = null,
      max_amount = null,
      min_days = null,
      max_days = null,
      steps,
      priority = 10,
      is_active = true,
    } = data;

    if (!['leave', 'expense'].includes(modName)) {
      throw new AppError('Module must be "leave" or "expense"', 400);
    }
    if (!name || !Array.isArray(steps) || steps.length === 0) {
      throw new AppError('Rule name and at least 1 approval level are required', 400);
    }

    const normalizedSteps = steps.map((s, idx) => ({
      level: idx + 1,
      label: s.label || `Level ${idx + 1}`,
      approver_type: ['reporting_manager', 'role', 'specific_employee'].includes(s.approver_type) ? s.approver_type : 'role',
      role_name: String(s.role_name || (s.approver_type === 'reporting_manager' ? 'MANAGER' : 'HR')).toUpperCase(),
      employee_id: s.employee_id ? Number(s.employee_id) : null,
    }));

    const payload = {
      module: modName,
      name: String(name).trim(),
      department: department ? String(department).trim() : 'ALL',
      min_amount: min_amount === '' ? null : min_amount,
      max_amount: max_amount === '' ? null : max_amount,
      min_days: min_days === '' ? null : min_days,
      max_days: max_days === '' ? null : max_days,
      steps: normalizedSteps,
      priority: Number(priority) || 10,
      is_active: Boolean(is_active),
    };

    if (id) {
      const existing = await ApprovalMatrixConfig.findByPk(id);
      if (!existing) throw new AppError('Approval matrix rule not found', 404);
      return await existing.update(payload);
    }
    return await ApprovalMatrixConfig.create(payload);
  }

  async deleteConfig(id) {
    const existing = await ApprovalMatrixConfig.findByPk(id);
    if (!existing) throw new AppError('Approval matrix rule not found', 404);
    await existing.destroy();
    return true;
  }

  async _resolveReportingManagerId(employee) {
    if (!employee) return null;
    if (employee.hr_manager) {
      const raw = String(employee.hr_manager).trim();
      const matched = await Employee.findOne({
        where: {
          status: 'active',
          id: { [Op.ne]: employee.id },
          [Op.or]: [
            { emp_code: raw },
            { name: { [Op.like]: `%${raw}%` } },
          ],
        },
        attributes: ['id'],
      });
      if (matched) return matched.id;
    }

    if (employee.department) {
      const deptMgr = await Employee.findOne({
        where: {
          status: 'active',
          id: { [Op.ne]: employee.id },
          department: employee.department,
          [Op.and]: [
            Employee.sequelize.where(Employee.sequelize.fn('LOWER', Employee.sequelize.col('role')), 'manager'),
          ],
        },
        attributes: ['id'],
      });
      if (deptMgr) return deptMgr.id;
    }
    return null;
  }

  async resolveApprovalChain(moduleName, employee, { amount = 0, days = 0 } = {}) {
    await this.seedDefaultMatrices();
    const configs = await ApprovalMatrixConfig.findAll({
      where: { module: moduleName, is_active: true },
      order: [['priority', 'ASC'], ['id', 'ASC']],
    });

    const empDept = String(employee?.department || '').trim().toLowerCase();
    const numericDays = Number(days) || 0;
    const numericAmount = Number(amount) || 0;

    // Score matching specificity: department exact match > ALL, narrower threshold > general
    const matched = configs
      .filter((c) => {
        const cDept = String(c.department || 'ALL').trim().toLowerCase();
        const deptOk = cDept === 'all' || cDept === '' || (empDept && cDept === empDept);
        if (!deptOk) return false;
        if (moduleName === 'leave') {
          if (c.min_days != null && numericDays < Number(c.min_days)) return false;
          if (c.max_days != null && numericDays > Number(c.max_days)) return false;
        }
        if (moduleName === 'expense') {
          if (c.min_amount != null && numericAmount < Number(c.min_amount)) return false;
          if (c.max_amount != null && numericAmount > Number(c.max_amount)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const aDeptSpec = String(a.department || 'ALL').toLowerCase() !== 'all' ? 0 : 1;
        const bDeptSpec = String(b.department || 'ALL').toLowerCase() !== 'all' ? 0 : 1;
        if (aDeptSpec !== bDeptSpec) return aDeptSpec - bDeptSpec;
        return (a.priority || 10) - (b.priority || 10);
      })[0];

    const rawSteps = (matched && Array.isArray(matched.steps) && matched.steps.length > 0)
      ? matched.steps
      : DEFAULT_MATRICES.find((m) => m.module === moduleName).steps;

    const reportingManagerId = await this._resolveReportingManagerId(employee);

    const resolvedSteps = [];
    for (const step of rawSteps) {
      let resolvedId = step.employee_id ? Number(step.employee_id) : null;
      if (step.approver_type === 'reporting_manager') {
        resolvedId = reportingManagerId;
      }
      resolvedSteps.push({
        level: Number(step.level),
        label: step.label || `Level ${step.level}`,
        approver_type: step.approver_type || 'role',
        role_name: String(step.role_name || 'HR').toUpperCase(),
        employee_id: resolvedId,
      });
    }

    return {
      configId: matched?.id || null,
      configName: matched?.name || 'Default Matrix',
      totalLevels: resolvedSteps.length,
      steps: resolvedSteps,
      firstStep: resolvedSteps[0],
    };
  }

  _canActOnStep(step, approverEmployee, applicantEmployeeId) {
    if (!approverEmployee) return false;
    const isMgmt = isSuperAdmin(approverEmployee);
    if (Number(approverEmployee.id) === Number(applicantEmployeeId) && !isMgmt) {
      return false; // Self-approval blocked for non-Admin/SuperAdmin
    }
    if (isMgmt) return true; // Management / Super Admin escalation override allowed

    const empRole = String(approverEmployee.roleDetails?.name || approverEmployee.role || '').trim().toUpperCase();
    if (!step) return true;

    if (step.approver_type === 'specific_employee') {
      return Number(step.employee_id) === Number(approverEmployee.id);
    }
    if (step.approver_type === 'reporting_manager') {
      if (step.employee_id && Number(step.employee_id) === Number(approverEmployee.id)) return true;
      return empRole === 'MANAGER' || empRole === 'HR';
    }
    if (step.approver_type === 'role') {
      const targetRole = String(step.role_name || '').toUpperCase();
      if (empRole === targetRole) return true;
      if (targetRole === 'ADMIN' && (empRole === 'SUPER_ADMIN' || empRole === 'ADMIN')) return true;
      return false;
    }
    return false;
  }

  async processLevelAction({ module: moduleName, record, action, approverId, remarks = '' }) {
    const approverEmployee = await Employee.findByPk(approverId, {
      include: [{ model: Role, as: 'roleDetails', required: false }],
    });
    if (!approverEmployee) throw new AppError('Approver not found', 404);

    const currentLevel = Number(record.current_level) || 1;
    const totalLevels = Number(record.total_levels) || 1;
    const chain = Array.isArray(record.approval_chain) && record.approval_chain.length > 0
      ? record.approval_chain
      : [{ level: 1, label: 'Level 1 Approval', approver_type: 'role', role_name: 'HR', employee_id: null }];

    const currentStep = chain.find((s) => Number(s.level) === currentLevel) || chain[0];
    if (!this._canActOnStep(currentStep, approverEmployee, record.employee_id)) {
      throw new AppError(
        `This request is currently pending ${currentStep.label} (${currentStep.role_name}). You are not authorized for this approval level.`,
        403
      );
    }

    await ApprovalActionLog.create({
      module: moduleName,
      entity_id: record.id,
      level: currentLevel,
      level_label: currentStep.label || `Level ${currentLevel}`,
      approver_id: approverId,
      action,
      remarks: remarks || null,
      acted_at: new Date(),
    });

    if (action === 'rejected') {
      return {
        isFinal: true,
        decision: 'rejected',
        completedLevel: currentLevel,
        completedLabel: currentStep.label,
        nextLevel: currentLevel,
        nextStep: null,
      };
    }

    if (currentLevel < totalLevels) {
      const nextLevel = currentLevel + 1;
      const nextStep = chain.find((s) => Number(s.level) === nextLevel) || null;
      return {
        isFinal: false,
        decision: 'pending',
        completedLevel: currentLevel,
        completedLabel: currentStep.label,
        nextLevel,
        nextStep,
      };
    }

    return {
      isFinal: true,
      decision: 'approved',
      completedLevel: currentLevel,
      completedLabel: currentStep.label,
      nextLevel: currentLevel,
      nextStep: null,
    };
  }

  async attachLogs(moduleName, records = []) {
    if (!Array.isArray(records) || records.length === 0) return records;
    const ids = records.map((r) => r.id).filter(Boolean);
    if (ids.length === 0) return records;

    const logs = await ApprovalActionLog.findAll({
      where: { module: moduleName, entity_id: { [Op.in]: ids } },
      include: [{ model: Employee, as: 'approver', attributes: ['id', 'emp_code', 'name', 'role'] }],
      order: [['level', 'ASC'], ['acted_at', 'ASC']],
    });

    const logMap = new Map();
    for (const log of logs) {
      if (!logMap.has(log.entity_id)) logMap.set(log.entity_id, []);
      logMap.get(log.entity_id).push(log);
    }

    return records.map((rec) => {
      const plain = typeof rec.toJSON === 'function' ? rec.toJSON() : { ...rec };
      plain.approval_logs = logMap.get(plain.id) || [];
      return plain;
    });
  }
}

module.exports = new ApprovalMatrixService();
