require('dotenv').config();
const bcrypt = require('bcryptjs');
const { Op } = require('sequelize');
const { Employee, Role, sequelize } = require('../models');

async function resetEmployeePasswords() {
  const args = process.argv.slice(2);
  const isDryRun = args.includes('--dry-run');
  const passwordArg = args.find((a) => a.startsWith('--password='));
  const targetPassword = passwordArg ? passwordArg.split('=').slice(1).join('=') : 'Password@123';

  if (!targetPassword || targetPassword.length < 6) {
    throw new Error('Target password must be at least 6 characters long.');
  }

  await sequelize.authenticate();

  const employeeRole = await Role.findOne({ where: { name: 'EMPLOYEE' } });

  const whereClause = {
    [Op.and]: [
      sequelize.where(sequelize.fn('LOWER', sequelize.col('Employee.role')), 'employee'),
      { id: { [Op.ne]: 1 } },
    ],
  };

  if (employeeRole) {
    whereClause[Op.and].push({
      [Op.or]: [{ role_id: employeeRole.id }, { role_id: null }],
    });
  }

  const targetEmployees = await Employee.findAll({
    where: whereClause,
    attributes: ['id', 'emp_code', 'name', 'email', 'role', 'role_id', 'status'],
    raw: true,
  });

  console.log(`Found ${targetEmployees.length} employees with 'employee' role.`);
  if (targetEmployees.length > 0) {
    console.log('Sample:', targetEmployees.slice(0, 5).map((e) => `${e.emp_code} (${e.name})`));
  }

  if (isDryRun) {
    console.log('[DRY RUN] No passwords were modified.');
    return;
  }

  if (targetEmployees.length === 0) {
    console.log('No matching employee accounts found to update.');
    return;
  }

  const targetIds = targetEmployees.map((e) => e.id);
  const hashedPassword = await bcrypt.hash(targetPassword, 12);

  const [updatedCount] = await Employee.update(
    { password: hashedPassword },
    { where: { id: { [Op.in]: targetIds } } }
  );

  console.log(`Successfully updated password to '${targetPassword}' for ${updatedCount} employee accounts.`);
}

resetEmployeePasswords()
  .then(async () => {
    await sequelize.close();
    process.exit(0);
  })
  .catch(async (err) => {
    console.error('Failed to reset employee passwords:', err);
    try {
      await sequelize.close();
    } catch (_) {}
    process.exit(1);
  });
