require('dotenv').config();
const { Employee, Role, sequelize } = require('../models');

async function setEmployeeRole() {
  const args = process.argv.slice(2);
  const emailArg = args.find((a) => a.startsWith('--email='));
  const roleArg = args.find((a) => a.startsWith('--role='));
  const isDryRun = args.includes('--dry-run');

  const targetEmail = (emailArg ? emailArg.split('=').slice(1).join('=') : '').trim().toLowerCase();
  const targetRoleName = (roleArg ? roleArg.split('=').slice(1).join('=') : 'EMPLOYEE').trim().toUpperCase();

  if (!targetEmail) {
    throw new Error('Usage: node src/scripts/set_employee_role.js --email=user@example.com [--role=EMPLOYEE] [--dry-run]');
  }

  await sequelize.authenticate();

  const employee = await Employee.findOne({
    where: sequelize.where(sequelize.fn('LOWER', sequelize.col('email')), targetEmail),
  });

  if (!employee) {
    throw new Error(`No employee found with email: ${targetEmail}`);
  }

  const targetRole = await Role.findOne({ where: { name: targetRoleName } });
  if (!targetRole) {
    throw new Error(`Role '${targetRoleName}' not found in roles table.`);
  }

  console.log('Current employee record:', {
    id: employee.id,
    emp_code: employee.emp_code,
    name: employee.name,
    email: employee.email,
    role: employee.role,
    role_id: employee.role_id,
    status: employee.status,
  });

  if (isDryRun) {
    console.log(`[DRY RUN] Would update role to '${targetRole.name.toLowerCase()}' (role_id=${targetRole.id}).`);
    return;
  }

  await employee.update({
    role: targetRole.name.toLowerCase(),
    role_id: targetRole.id,
  });

  console.log('Updated employee record:', {
    id: employee.id,
    emp_code: employee.emp_code,
    name: employee.name,
    email: employee.email,
    role: employee.role,
    role_id: employee.role_id,
    status: employee.status,
  });
}

setEmployeeRole()
  .then(async () => {
    await sequelize.close();
    process.exit(0);
  })
  .catch(async (err) => {
    console.error('Error:', err.message || err);
    try {
      await sequelize.close();
    } catch (_) {}
    process.exit(1);
  });
