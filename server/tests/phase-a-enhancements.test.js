const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const request = require('supertest');

process.env.NODE_ENV = 'test';
process.env.EMAIL_SAFE_MODE = 'mock';

const { app } = require('../index');
const { query, pool } = require('../config/database');
const { templates } = require('../utils/emailService');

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
  const createdIncidentIds = [];
  const createdCategoryIds = [];

  let adminUser;
  let adminToken;
  let targetEmp;
  let targetEmpToken;
  let imcLeadUser;
  let imcLeadToken;
  let mainLocationId;

  before(async () => {
    const createUser = async ({ suffix, role = 'employee', department = `Dept_${tag}`, isAdmin = false, isImcLead = false }) => {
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
           is_active, is_system_admin, is_imc_member, is_imc_lead, token_version
         ) VALUES ($1, $2, $3, $4, 'Staff', $5, TRUE, $6, $7, $7, 1)
         RETURNING *`,
        [empId, `Test ${suffix}`, email, department, role, isAdmin, isImcLead]
      );
      const user = uRes.rows[0];
      createdUserIds.push(user.id);
      return user;
    };

    adminUser = await createUser({ suffix: 'ADMIN', role: 'system_admin', isAdmin: true });
    targetEmp = await createUser({ suffix: 'EMP', role: 'employee' });
    imcLeadUser = await createUser({ suffix: 'IMCLEAD', role: 'imc', isImcLead: true });
    adminToken = signTestJwt(adminUser);
    targetEmpToken = signTestJwt(targetEmp);
    imcLeadToken = signTestJwt(imcLeadUser);

    const locRes = await query('SELECT id FROM main_locations ORDER BY id ASC LIMIT 1');
    mainLocationId = locRes.rows[0].id;
  });

  after(async () => {
    try {
      if (createdIncidentIds.length > 0) {
        await query(`DELETE FROM notifications WHERE incident_id = ANY($1::uuid[])`, [createdIncidentIds]);
        await query(`DELETE FROM audit_logs WHERE incident_id = ANY($1::uuid[])`, [createdIncidentIds]);
        await query(`DELETE FROM incident_events WHERE incident_id = ANY($1::uuid[])`, [createdIncidentIds]);
        await query(`DELETE FROM feedbacks WHERE incident_id = ANY($1::uuid[])`, [createdIncidentIds]);
        await query(`DELETE FROM incident_category_links WHERE incident_id = ANY($1::uuid[])`, [createdIncidentIds]);
        await query(`DELETE FROM incidents WHERE id = ANY($1::uuid[])`, [createdIncidentIds]);
      }
      if (createdCategoryIds.length > 0) {
        await query(`DELETE FROM category_feedback_assignees WHERE category_id = ANY($1::int[])`, [createdCategoryIds]);
        await query(`DELETE FROM incident_categories WHERE id = ANY($1::int[])`, [createdCategoryIds]);
      }
      if (createdAuditIds.length > 0) {
        await query(`DELETE FROM audit_logs WHERE id = ANY($1::uuid[])`, [createdAuditIds]);
      }
      if (createdRoleAuditIds.length > 0) {
        await query(`DELETE FROM role_audit WHERE id = ANY($1::uuid[])`, [createdRoleAuditIds]);
      }
      if (createdUserIds.length > 0) {
        await query(`DELETE FROM notifications WHERE user_id = ANY($1::uuid[])`, [createdUserIds]);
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

  test('#4: Initial severity stays NULL and hidden across API, analytics, export, and emails until IMC explicitly assigns Minor/Major/Grave', async () => {
    // 1. DB constraint rejects 'Pending'
    await assert.rejects(
      query(
        `INSERT INTO incidents (
           reference_id, year, seq_number, reporter_id, incident_date, incident_time,
           main_location_id, occurred_to, severity, incident_category, incident_type,
           description, status
         ) VALUES ($1, 2026, $2, $3, CURRENT_DATE, '10:00', $4, 'Patient', 'Pending', 'General', 'Other', 'Should fail', 'with_imc')`,
        [`JPHRC/IMS/2026/9${Math.floor(1000 + Math.random() * 8999)}`, Math.floor(700000 + Math.random() * 299999), targetEmp.id, mainLocationId]
      ),
      /incidents_severity_check/
    );

    // 2. Create an unmapped category so incident routes directly to with_imc for clean IMC assessment test
    const catName = `SevCat_${tag}`;
    const catCreateRes = await request(app)
      .post('/api/admin/categories')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: catName, types: ['Equipment Failure'] })
      .expect(201);
    createdCategoryIds.push(catCreateRes.body.category.id);

    const todayIso = new Date().toISOString().slice(0, 10);
    const createRes = await request(app)
      .post('/api/incidents')
      .set('Authorization', `Bearer ${targetEmpToken}`)
      .send({
        incidentDate: todayIso,
        incidentTime: '10:30',
        mainLocationId,
        occurredTo: 'Patient',
        incidentCategories: [catName],
        incidentTypes: ['Equipment Failure'],
        description: `Pre-IMC severity null test ${tag}`
      })
      .expect(201);

    const incId = createRes.body.incident.id;
    createdIncidentIds.push(incId);

    // 3. Detail endpoint returns severity: null (never 'Pending') and INCIDENT_CREATED event omits reported_severity
    const detailPre = await request(app)
      .get(`/api/incidents/${incId}`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .expect(200);
    assert.equal(detailPre.body.incident.severity, null);

    const evtRes = await query(
      `SELECT payload FROM incident_events WHERE incident_id = $1 AND event_type = 'INCIDENT_CREATED'`,
      [incId]
    );
    assert.equal(evtRes.rows.length, 1);
    assert.equal(evtRes.rows[0].payload.reported_severity, undefined);

    // 4. Stats endpoint excludes NULL severity from bySeverity donut chart
    const statsPre = await request(app)
      .get('/api/incidents/stats?viewMode=my_incidents')
      .set('Authorization', `Bearer ${targetEmpToken}`)
      .expect(200);
    assert.equal(statsPre.body.totals.total, 1);
    assert.deepEqual(statsPre.body.bySeverity, [], 'Unclassified incident must not appear in bySeverity chart');

    // 5. Export endpoint returns severity: null (never 'Pending')
    const exportPre = await request(app)
      .get('/api/incidents/export')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    const exportedRow = (exportPre.body.incidents || []).find((r) => r.id === incId);
    assert.ok(exportedRow, 'Created incident should be present in export');
    assert.equal(exportedRow.severity, null);

    // 6. Email card omits Severity row when severity is null, and includes it once IMC assigns Major
    const preEmail = templates.incidentSubmitted(
      { reference_id: detailPre.body.incident.reference_id, incident_type: 'Equipment Failure', severity: null },
      { full_name: targetEmp.full_name }
    );
    assert.ok(!preEmail.html.includes('>Severity<'), 'Pre-IMC email must not render Severity field');
    assert.ok(!preEmail.html.includes('Pending'), 'Pre-IMC email must not mention Pending severity');

    const postEmail = templates.incidentToManagement(
      { reference_id: detailPre.body.incident.reference_id, incident_type: 'Equipment Failure', severity: 'Major' },
      { full_name: 'Management Lead' }
    );
    assert.ok(postEmail.html.includes('>Severity<') && postEmail.html.includes('>Major<'), 'Post-IMC email must render IMC-assigned Severity');

    // 7. IMC feedback rejects missing or 'Pending' severity, then accepts 'Major'
    await request(app)
      .post(`/api/incidents/${incId}/imc-feedback`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({ feedbackText: 'Missing severity check', forwardToMd: false })
      .expect(400);

    await request(app)
      .post(`/api/incidents/${incId}/imc-feedback`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({ feedbackText: 'Invalid Pending severity', severity: 'Pending', forwardToMd: false })
      .expect(400);

    await request(app)
      .post(`/api/incidents/${incId}/imc-feedback`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({
        feedbackText: 'IMC classified as Major',
        severity: 'Major',
        proposedOutcome: 'No Action',
        forwardToMd: true
      })
      .expect(200);

    // 8. After IMC assigns Major, incident detail and bySeverity chart both reflect 'Major'
    const detailPost = await request(app)
      .get(`/api/incidents/${incId}`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .expect(200);
    assert.equal(detailPost.body.incident.severity, 'Major');

    const statsPost = await request(app)
      .get('/api/incidents/stats?viewMode=my_incidents')
      .set('Authorization', `Bearer ${targetEmpToken}`)
      .expect(200);
    assert.deepEqual(statsPost.body.bySeverity, [{ severity: 'Major', count: 1 }]);
  });
});
