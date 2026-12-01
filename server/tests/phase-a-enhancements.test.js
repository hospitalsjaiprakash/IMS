const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const request = require('supertest');

process.env.NODE_ENV = 'test';
process.env.EMAIL_SAFE_MODE = 'mock';

const { app } = require('../index');
const { query, pool } = require('../config/database');

function signTestJwt(user) {
  return jwt.sign(
    {
      userId: user.id,
      employeeId: user.employee_id,
      role: user.role,
      tv: typeof user.token_version === 'number' ? user.token_version : 1
    },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '1h' }
  );
}

describe('Phase A Enhancements (#1 Audit IST, #4 Pre-IMC Severity, #2 Smart My Team)', () => {
  const tag = `PHA_${Date.now().toString(36).toUpperCase()}`;
  const createdUserIds = [];
  const createdMasterEmpIds = [];
  const createdAuditIds = [];
  const createdRoleAuditIds = [];

  let adminUser;
  let adminToken;
  let targetEmp;

  before(async () => {
    const createUser = async ({ suffix, role = 'employee', department = `Dept_${tag}`, isAdmin = false }) => {
      const empId = `${tag}_${suffix}`;
      const email = `${empId.toLowerCase()}@test.jphrc.local`;
      await query(
        `INSERT INTO master_employees (employee_id, name, email, department, designation, role, status)
         VALUES ($1, $2, $3, $4, 'Staff', 'employee', 'active')`,
        [empId, `Test ${suffix}`, email, department]
      );
      createdMasterEmpIds.push(empId);

      const uRes = await query(
        `INSERT INTO users (
           employee_id, full_name, email, department, designation, role,
           is_active, is_system_admin, token_version
         ) VALUES ($1, $2, $3, $4, 'Staff', $5, TRUE, $6, 1)
         RETURNING *`,
        [empId, `Test ${suffix}`, email, department, role, isAdmin]
      );
      const user = uRes.rows[0];
      createdUserIds.push(user.id);
      return user;
    };

    adminUser = await createUser({ suffix: 'ADMIN', role: 'system_admin', isAdmin: true });
    targetEmp = await createUser({ suffix: 'EMP', role: 'employee' });
    adminToken = signTestJwt(adminUser);
  });

  after(async () => {
    try {
      if (createdAuditIds.length > 0) {
        await query(`DELETE FROM audit_logs WHERE id = ANY($1::uuid[])`, [createdAuditIds]);
      }
      if (createdRoleAuditIds.length > 0) {
        await query(`DELETE FROM role_audit WHERE id = ANY($1::uuid[])`, [createdRoleAuditIds]);
      }
      if (createdUserIds.length > 0) {
        await query(`DELETE FROM audit_logs WHERE user_id = ANY($1::uuid[])`, [createdUserIds]);
        await query(`DELETE FROM role_audit WHERE employee_id = ANY($1::uuid[]) OR changed_by = ANY($1::uuid[])`, [createdUserIds]);
        await query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [createdUserIds]);
      }
      if (createdMasterEmpIds.length > 0) {
        await query(`DELETE FROM master_employees WHERE employee_id = ANY($1::text[])`, [createdMasterEmpIds]);
      }
    } finally {
      await pool.end().catch(() => {});
    }
  });

  test('#1: Audit logs, Role Governance History, and CSV Export return accurate IST timestamps without +5h30m drift', async () => {
    const fixedAction = `IST_VERIFY_${tag}`;
    // Store an explicit known IST wall-clock timestamp: 2026-11-30 12:07:00 IST (= 2026-11-30T06:37:00.000Z)
    const auditIns = await query(
      `INSERT INTO audit_logs (user_id, action, details, ip_address, created_at)
       VALUES ($1, $2, '{"check":"ist"}'::jsonb, '127.0.0.1', TIMESTAMP '2026-11-30 12:07:00')
       RETURNING id`,
      [adminUser.id, fixedAction]
    );
    createdAuditIds.push(auditIns.rows[0].id);

    const roleIns = await query(
      `INSERT INTO role_audit (employee_id, previous_role, new_role, changed_by, created_at)
       VALUES ($1, 'employee', 'imc', $2, TIMESTAMP '2026-11-30 12:07:00')
       RETURNING id`,
      [targetEmp.id, adminUser.id]
    );
    createdRoleAuditIds.push(roleIns.rows[0].id);

    // 1. GET /api/admin/audit-logs must return exact UTC instant corresponding to 12:07 PM IST (06:37:00Z, NOT 12:07:00Z)
    const logsRes = await request(app)
      .get('/api/admin/audit-logs')
      .query({ action: fixedAction })
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    assert.equal(logsRes.body.logs.length, 1);
    assert.equal(new Date(logsRes.body.logs[0].created_at).toISOString(), '2026-11-30T06:37:00.000Z');

    // 2. GET /api/admin/role-audit must also return exact UTC instant (06:37:00Z)
    const roleRes = await request(app)
      .get('/api/admin/role-audit')
      .query({ page: 1, limit: 20 })
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    const matchedRoleRow = roleRes.body.logs.find((r) => r.id === roleIns.rows[0].id);
    assert.ok(matchedRoleRow, 'Inserted role_audit record should be present');
    assert.equal(new Date(matchedRoleRow.created_at).toISOString(), '2026-11-30T06:37:00.000Z');

    // 3. GET /api/admin/audit-logs/export must format header & timestamp cleanly as DD-MM-YYYY, hh:mm A IST
    const csvRes = await request(app)
      .get('/api/admin/audit-logs/export')
      .query({ action: fixedAction })
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    assert.ok(csvRes.text.startsWith('Timestamp (IST),User,Employee ID,Action,Incident Ref,IP Address,Details\n'));
    assert.ok(
      csvRes.text.includes('"30-11-2026, 12:07 PM IST"'),
      `Expected CSV to include "30-11-2026, 12:07 PM IST", got:\n${csvRes.text}`
    );
  });
});
