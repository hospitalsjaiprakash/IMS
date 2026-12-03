const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const request = require('supertest');

process.env.NODE_ENV = 'test';
process.env.EMAIL_SAFE_MODE = 'mock';

const { app } = require('../index');
const { query, pool } = require('../config/database');

function signTestJwt(user, roleOverride = null) {
  return jwt.sign(
    {
      userId: user.id,
      employeeId: user.employee_id,
      role: roleOverride || user.role,
      tv: typeof user.token_version === 'number' ? user.token_version : 1
    },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '1h' }
  );
}

describe('Strict Symmetric Active-Role & View-Switching Isolation (Option A)', () => {
  const tag = `roleiso_${Date.now().toString(36)}`;
  const createdUserIds = [];
  const createdMasterIds = [];
  const createdIncidentIds = [];
  const createdCategoryIds = [];

  let mainLocationId;
  let testCat;
  let reporterUser;
  let imcLeadUser;
  let mgmtUser;
  let sysAdminUser;
  let terminatedMasterCode;

  let reporterToken;
  let imcLeadToken;
  let mgmtToken;
  let sysAdminToken;

  async function createStaffUser(suffix, role, opts = {}) {
    const empCode = `${tag}_${suffix}`.toUpperCase().slice(0, 30);
    const email = `${tag}_${suffix}@test.jphrc.local`;
    const dept = opts.department || 'QUALITY CONTROL';
    const desig = opts.designation || 'Staff Nurse';
    const fullName = opts.fullName || `RoleIso ${suffix}`;

    const mRes = await query(
      `INSERT INTO master_employees (employee_id, name, department, designation, email, phone, status)
       VALUES ($1, $2, $3, $4, $5, '9999911111', 'active')
       RETURNING id`,
      [empCode, fullName, dept, desig, email]
    );
    createdMasterIds.push(mRes.rows[0].id);

    const uRes = await query(
      `INSERT INTO users (
         employee_id, full_name, email, password_hash, role, department, designation,
         is_active, is_imc_lead, is_imc_member, is_management_member, is_system_admin
       )
       VALUES ($1, $2, $3, '$2a$10$abcdefghijklmnopqrstuv', $4, $5, $6, TRUE, $7, $8, $9, $10)
       RETURNING *`,
      [
        empCode,
        fullName,
        email,
        role,
        dept,
        desig,
        Boolean(opts.isImcLead),
        Boolean(opts.isImcMember),
        Boolean(opts.isManagementMember),
        Boolean(opts.isSystemAdmin)
      ]
    );
    createdUserIds.push(uRes.rows[0].id);
    return uRes.rows[0];
  }

  before(async () => {
    const locRes = await query('SELECT id FROM main_locations LIMIT 1');
    mainLocationId = locRes.rows[0]?.id || null;

    const catRes = await query(
      `INSERT INTO incident_categories (name, is_active) VALUES ($1, TRUE) RETURNING id, name`,
      [`RoleIso Category ${tag}`]
    );
    testCat = catRes.rows[0];
    createdCategoryIds.push(testCat.id);

    reporterUser = await createStaffUser('rep', 'employee', { fullName: 'Reporter Staff' });
    imcLeadUser = await createStaffUser('imcl', 'imc', {
      fullName: 'IMC Lead Convenor',
      isImcLead: true,
      isImcMember: true
    });
    mgmtUser = await createStaffUser('mgmt', 'head_management', {
      fullName: 'Management Member',
      isManagementMember: true
    });
    sysAdminUser = await createStaffUser('adm', 'system_admin', {
      fullName: 'Employee SysAdmin',
      isSystemAdmin: true
    });

    // Seed a terminated master employee to verify search redaction in Staff view
    terminatedMasterCode = `${tag}_TERM`.toUpperCase().slice(0, 30);
    const termRes = await query(
      `INSERT INTO master_employees (employee_id, name, department, designation, email, phone, status)
       VALUES ($1, $2, 'ADMINISTRATION', 'Former Staff', $3, '9999900000', 'terminated')
       RETURNING id`,
      [terminatedMasterCode, `Terminated ${tag}`, `${tag}_term@test.jphrc.local`]
    );
    createdMasterIds.push(termRes.rows[0].id);

    // Also map IMC Lead as an active Category Reviewer for testCat (dual-role test!)
    await query(
      `INSERT INTO category_feedback_assignees (category_id, user_id, is_active)
       VALUES ($1, $2, TRUE)`,
      [testCat.id, imcLeadUser.id]
    );

    reporterToken = signTestJwt(reporterUser);
    imcLeadToken = signTestJwt(imcLeadUser);
    mgmtToken = signTestJwt(mgmtUser);
    sysAdminToken = signTestJwt(sysAdminUser);
  });

  after(async () => {
    try {
      if (createdIncidentIds.length) {
        await query('DELETE FROM incident_trainers WHERE incident_id = ANY($1::uuid[])', [createdIncidentIds]);
        await query('DELETE FROM incident_letters WHERE incident_id = ANY($1::uuid[])', [createdIncidentIds]);
        await query('DELETE FROM investigators WHERE incident_id = ANY($1::uuid[])', [createdIncidentIds]);
        await query('DELETE FROM feedbacks WHERE incident_id = ANY($1::uuid[])', [createdIncidentIds]);
        await query('DELETE FROM incident_category_links WHERE incident_id = ANY($1::uuid[])', [createdIncidentIds]);
        await query('DELETE FROM incidents WHERE id = ANY($1::uuid[])', [createdIncidentIds]);
      }
      if (createdCategoryIds.length) {
        await query('DELETE FROM category_feedback_assignees WHERE category_id = ANY($1::int[])', [createdCategoryIds]);
        await query('DELETE FROM incident_categories WHERE id = ANY($1::int[])', [createdCategoryIds]);
      }
      if (createdUserIds.length) {
        await query('DELETE FROM notifications WHERE user_id = ANY($1::uuid[])', [createdUserIds]);
        await query('DELETE FROM audit_logs WHERE user_id = ANY($1::uuid[])', [createdUserIds]);
        await query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUserIds]);
      }
      if (createdMasterIds.length) {
        await query('DELETE FROM master_employees WHERE id = ANY($1::uuid[])', [createdMasterIds]);
      }
    } catch (err) {
      console.error('Role isolation test cleanup error:', err);
    } finally {
      await pool.end();
    }
  });

  test('1. IMC Lead switched to Staff View is blocked from ALL IMC actions, committee endpoints, and hospital-wide data leaks; retains dual-role Reviewer scope; restores IMC after switching back', async () => {
    // Create an unrelated incident in with_imc status + an incident assigned to IMC Lead's review category
    const unrelatedRef = `JPHRC/IMS/2026/7${Math.floor(1000 + Math.random() * 8999)}`;
    const unrelatedRes = await query(
      `INSERT INTO incidents (
         reference_id, year, seq_number, reporter_id, incident_date, incident_time,
         main_location_id, occurred_to, severity, incident_category, incident_type,
         description, status
       ) VALUES ($1, 2026, $2, $3, CURRENT_DATE, '10:00', $4, 'Patient', NULL, 'Unrelated Cat', 'Other', $5, 'with_imc')
       RETURNING id`,
      [unrelatedRef, Math.floor(700000 + Math.random() * 99999), reporterUser.id, mainLocationId, `Unrelated case ${tag}`]
    );
    const unrelatedIncId = unrelatedRes.rows[0].id;
    createdIncidentIds.push(unrelatedIncId);

    // Seed an IMC feedback authored by IMC Lead while in IMC view, and a draft letter on unrelatedIncId
    const imcFbRes = await query(
      `INSERT INTO feedbacks (incident_id, author_id, role, feedback_text)
       VALUES ($1, $2, 'imc', 'Initial IMC assessment')
       RETURNING id`,
      [unrelatedIncId, imcLeadUser.id]
    );
    const imcFeedbackId = imcFbRes.rows[0].id;

    // Seed an investigation assignment where IMC Lead is primary investigator
    const invRef = `JPHRC/IMS/2026/7${Math.floor(1000 + Math.random() * 8999)}`;
    const invRes = await query(
      `INSERT INTO incidents (
         reference_id, year, seq_number, reporter_id, incident_date, incident_time,
         main_location_id, occurred_to, severity, incident_category, incident_type,
         description, status
       ) VALUES ($1, 2026, $2, $3, CURRENT_DATE, '10:30', $4, 'Patient', NULL, 'Clinical', 'Check', $5, 'with_investigator')
       RETURNING id`,
      [invRef, Math.floor(700000 + Math.random() * 99999), reporterUser.id, mainLocationId, `Investigation case ${tag}`]
    );
    const invIncId = invRes.rows[0].id;
    createdIncidentIds.push(invIncId);
    await query(
      `INSERT INTO investigators (incident_id, investigator_id, assigned_by, status)
       VALUES ($1, $2, $2, 'assigned')`,
      [invIncId, imcLeadUser.id]
    );

    // Seed a category-review incident linked to testCat (where imcLeadUser is mapped as Category Reviewer)
    const revRef = `JPHRC/IMS/2026/7${Math.floor(1000 + Math.random() * 8999)}`;
    const revRes = await query(
      `INSERT INTO incidents (
         reference_id, year, seq_number, reporter_id, incident_date, incident_time,
         main_location_id, occurred_to, severity, incident_category, incident_type,
         description, status
       ) VALUES ($1, 2026, $2, $3, CURRENT_DATE, '11:00', $4, 'Patient', NULL, $5, 'Others', $6, 'with_hod')
       RETURNING id`,
      [revRef, Math.floor(700000 + Math.random() * 99999), reporterUser.id, mainLocationId, testCat.name, `Reviewer case ${tag}`]
    );
    const revIncId = revRes.rows[0].id;
    createdIncidentIds.push(revIncId);
    await query(
      `INSERT INTO incident_category_links (incident_id, category_id, incident_type) VALUES ($1, $2, 'Others')`,
      [revIncId, testCat.id]
    );

    // A) Option A Symmetric Isolation: While in IMC view, IMC Lead CANNOT submit Category Reviewer feedback or see is_target_reviewer=true
    const revDetailInImc = await request(app)
      .get(`/api/incidents/${revIncId}`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .expect(200);
    assert.equal(revDetailInImc.body.incident.is_target_reviewer, false, 'is_target_reviewer must be false in IMC view');

    await request(app)
      .post(`/api/incidents/${revIncId}/hod-feedback`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({ feedbackText: 'Should be blocked from IMC view under Option A' })
      .expect(403);

    // B) IMC Lead switches to Staff/Employee View
    const swToEmp = await request(app)
      .post('/api/auth/switch-role')
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({ targetRole: 'employee' })
      .expect(200);
    assert.equal(swToEmp.body.user.role, 'employee');
    assert.equal(swToEmp.body.user.isImcLead, true, 'Switch response keeps eligibility flag for Role Switcher');
    const empViewToken = swToEmp.body.token;

    // C) Every privileged IMC endpoint MUST return 403 while in Staff View!
    await request(app)
      .post(`/api/incidents/${unrelatedIncId}/imc-feedback`)
      .set('Authorization', `Bearer ${empViewToken}`)
      .send({ feedbackText: 'Leak attempt', severity: 'Minor' })
      .expect(403);

    await request(app)
      .post(`/api/incidents/${unrelatedIncId}/claim`)
      .set('Authorization', `Bearer ${empViewToken}`)
      .expect(403);

    await request(app)
      .post(`/api/incidents/${unrelatedIncId}/escalate-priority`)
      .set('Authorization', `Bearer ${empViewToken}`)
      .send({ reason: 'Leak escalation' })
      .expect(403);

    await request(app)
      .post(`/api/incidents/${unrelatedIncId}/involve-departments`)
      .set('Authorization', `Bearer ${empViewToken}`)
      .send({ categoryIds: [testCat.id] })
      .expect(403);

    await request(app)
      .post(`/api/incidents/${unrelatedIncId}/approve-redirect`)
      .set('Authorization', `Bearer ${empViewToken}`)
      .send({ targetCategoryId: testCat.id })
      .expect(403);

    await request(app)
      .post(`/api/incidents/${unrelatedIncId}/reject-redirect`)
      .set('Authorization', `Bearer ${empViewToken}`)
      .send({ reason: 'Leak reject' })
      .expect(403);

    await request(app)
      .post(`/api/incidents/${unrelatedIncId}/letters/draft`)
      .set('Authorization', `Bearer ${empViewToken}`)
      .send({ employeeId: reporterUser.id, subject: 'Leak', bodyContent: 'Leak' })
      .expect(403);

    await request(app)
      .post(`/api/incidents/${unrelatedIncId}/trainers/assign`)
      .set('Authorization', `Bearer ${empViewToken}`)
      .send({ trainerId: reporterUser.id, trainingTopic: 'Leak', letterSubject: 'S', letterBody: 'B' })
      .expect(403);

    await request(app)
      .get('/api/imc/queue')
      .set('Authorization', `Bearer ${empViewToken}`)
      .expect(403);

    await request(app)
      .get('/api/auth/committee-members')
      .set('Authorization', `Bearer ${empViewToken}`)
      .expect(403);

    await request(app)
      .get('/api/employees/directory')
      .set('Authorization', `Bearer ${empViewToken}`)
      .expect(403);

    // D) Controller-specific leaks blocked in Staff View:
    // Editing own prior IMC feedback from Staff View -> 403
    await request(app)
      .put(`/api/incidents/${unrelatedIncId}/feedback`)
      .set('Authorization', `Bearer ${empViewToken}`)
      .send({ feedbackId: imcFeedbackId, feedbackText: 'Trying to edit IMC feedback in Staff view' })
      .expect(403);

    // Submitting centralized primary investigation report from Staff View (even when assigned investigator) -> 403
    await request(app)
      .post(`/api/incidents/${invIncId}/investigator-report`)
      .set('Authorization', `Bearer ${empViewToken}`)
      .send({ reportText: 'Trying to submit primary investigation report from Staff view' })
      .expect(403);

    // E) Employee search in Staff View must NOT leak terminated staff or privileged fields
    const searchRes = await request(app)
      .get('/api/employee/search')
      .query({ q: terminatedMasterCode, include_terminated: 'true' })
      .set('Authorization', `Bearer ${empViewToken}`)
      .expect(200);
    const searchList = Array.isArray(searchRes.body) ? searchRes.body : (searchRes.body.employees || []);
    assert.equal(
      searchList.some(e => e.employee_id === terminatedMasterCode),
      false,
      'Terminated employees must not be returned when IMC Lead is in Staff View'
    );

    // F) Dashboard stats in Staff View must NOT leak hospital-wide managementReport/categoryAnalytics,
    //    AND MUST restore hodReport for this dual-role Category Reviewer!
    const statsInEmp = await request(app)
      .get('/api/incidents/stats')
      .set('Authorization', `Bearer ${empViewToken}`)
      .expect(200);
    assert.equal(statsInEmp.body.managementReport, undefined, 'managementReport must not leak in Staff View');
    assert.deepEqual(statsInEmp.body.categoryAnalytics || [], [], 'categoryAnalytics must not leak in Staff View');
    assert.ok(statsInEmp.body.hodReport, 'Dual-role Reviewer in Staff View must receive hodReport');

    // G) Dual-role Reviewer CAN submit Category Feedback for testCat while in Staff View!
    const revDetailInEmp = await request(app)
      .get(`/api/incidents/${revIncId}`)
      .set('Authorization', `Bearer ${empViewToken}`)
      .expect(200);
    assert.equal(revDetailInEmp.body.incident.is_target_reviewer, true);

    await request(app)
      .post(`/api/incidents/${revIncId}/hod-feedback`)
      .set('Authorization', `Bearer ${empViewToken}`)
      .send({ feedbackText: `Legitimate category review in Staff View ${tag}` })
      .expect(200);

    // H) Switching back to IMC View succeeds and immediately restores IMC access!
    const swBack = await request(app)
      .post('/api/auth/switch-role')
      .set('Authorization', `Bearer ${empViewToken}`)
      .send({ targetRole: 'imc' })
      .expect(200);
    assert.equal(swBack.body.user.role, 'imc');
    imcLeadToken = swBack.body.token;

    await request(app)
      .get('/api/imc/queue')
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .expect(200);
  });

  test('2. Management & System Admin switched to Staff View are blocked from Management/Admin routes and can switch back cleanly', async () => {
    const mgmtRef = `JPHRC/IMS/2026/7${Math.floor(1000 + Math.random() * 8999)}`;
    const mgmtIncRes = await query(
      `INSERT INTO incidents (
         reference_id, year, seq_number, reporter_id, incident_date, incident_time,
         main_location_id, occurred_to, severity, incident_category, incident_type,
         description, status
       ) VALUES ($1, 2026, $2, $3, CURRENT_DATE, '12:00', $4, 'Patient', 'Major', 'Clinical', 'Check', $5, 'with_head_management')
       RETURNING id`,
      [mgmtRef, Math.floor(700000 + Math.random() * 99999), reporterUser.id, mainLocationId, `Mgmt isolation case ${tag}`]
    );
    const mgmtIncId = mgmtIncRes.rows[0].id;
    createdIncidentIds.push(mgmtIncId);

    // Management switches to Staff View
    const mgmtEmpSw = await request(app)
      .post('/api/auth/switch-role')
      .set('Authorization', `Bearer ${mgmtToken}`)
      .send({ targetRole: 'employee' })
      .expect(200);
    const mgmtEmpToken = mgmtEmpSw.body.token;

    // Blocked from Management Decision, Letter Decision, Analytics, and unrelated incident detail (BOLA)
    await request(app)
      .post(`/api/incidents/${mgmtIncId}/management-action`)
      .set('Authorization', `Bearer ${mgmtEmpToken}`)
      .send({ decision: 'AGREE', feedbackText: 'Leak' })
      .expect(403);

    await request(app)
      .post(`/api/incidents/${mgmtIncId}/letters/management-decision`)
      .set('Authorization', `Bearer ${mgmtEmpToken}`)
      .send({ action: 'APPROVE' })
      .expect(403);

    await request(app)
      .get(`/api/incidents/${mgmtIncId}`)
      .set('Authorization', `Bearer ${mgmtEmpToken}`)
      .expect(403);

    await request(app)
      .get('/api/admin/analytics')
      .set('Authorization', `Bearer ${mgmtEmpToken}`)
      .expect(403);

    // Switch back to Management works
    const mgmtBack = await request(app)
      .post('/api/auth/switch-role')
      .set('Authorization', `Bearer ${mgmtEmpToken}`)
      .send({ targetRole: 'head_management' })
      .expect(200);
    assert.equal(mgmtBack.body.user.role, 'head_management');
    await request(app)
      .get('/api/admin/analytics')
      .set('Authorization', `Bearer ${mgmtBack.body.token}`)
      .expect(200);

    // System Admin switches to Staff View
    const admEmpSw = await request(app)
      .post('/api/auth/switch-role')
      .set('Authorization', `Bearer ${sysAdminToken}`)
      .send({ targetRole: 'employee' })
      .expect(200);
    const admEmpToken = admEmpSw.body.token;

    // Blocked from Admin endpoints & unrelated incident detail
    await request(app)
      .get('/api/admin/users')
      .set('Authorization', `Bearer ${admEmpToken}`)
      .expect(403);

    await request(app)
      .get('/api/admin/config')
      .set('Authorization', `Bearer ${admEmpToken}`)
      .expect(403);

    await request(app)
      .get('/api/master-employees')
      .set('Authorization', `Bearer ${admEmpToken}`)
      .expect(403);

    await request(app)
      .get(`/api/incidents/${mgmtIncId}`)
      .set('Authorization', `Bearer ${admEmpToken}`)
      .expect(403);

    // Switch back to System Admin works
    const admBack = await request(app)
      .post('/api/auth/switch-role')
      .set('Authorization', `Bearer ${admEmpToken}`)
      .send({ targetRole: 'system_admin' })
      .expect(200);
    assert.equal(admBack.body.user.role, 'system_admin');
    await request(app)
      .get('/api/admin/config')
      .set('Authorization', `Bearer ${admBack.body.token}`)
      .expect(200);
  });
});
