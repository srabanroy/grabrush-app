// Creates the first admin, or resets one: ADMIN_PASSWORD='...' npm run create-admin -- you@example.com "Your Name"
const bcrypt = require('bcryptjs');
const { pool } = require('../database');
const { initDatabase } = require('../src/bootstrap');
const { checkPassword, audit } = require('../src/staff');

(async () => {
  const [email, name] = process.argv.slice(2);
  if (!email || !name || !process.env.ADMIN_PASSWORD) throw new Error('Usage: ADMIN_PASSWORD=... npm run create-admin -- email "Name"');
  checkPassword(process.env.ADMIN_PASSWORD);
  await initDatabase();
  await pool.execute(
    `INSERT INTO staff (name, email, password, role, created_at) VALUES (?, ?, ?, 'admin', ?)
     ON DUPLICATE KEY UPDATE name = VALUES(name), password = VALUES(password), role = 'admin', is_active = TRUE`,
    [name, email.toLowerCase(), await bcrypt.hash(process.env.ADMIN_PASSWORD, 10), new Date()]);
  await audit(null, 'staff.create_admin', 'staff', null, { email: email.toLowerCase() });
  console.log(`${email} can now sign in at /admin`);
  await pool.end();
})().catch(error => { console.error(error.message); process.exit(1); });
