const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const request = require('supertest');

process.env.NODE_ENV = 'test';
process.env.EMAIL_SAFE_MODE = 'mock';

const { app } = require('../index');
const { query, pool } = require('../config/database');
const { buildLetterHtml, escapeHtml } = require('../templates/letterHtmlTemplate');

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

describe('Manual Letter Drafting, Salutation-in-Body, CC with Department & Retired Templates', () => {
  const tag = `manltr_${Date.now().toString(36)}`;
  const createdUserIds = [];
  const createdMasterIds = [];
  const createdIncidentIds = [];

  let adminUser;
  let imcLeadUser;
  let mgmtUser;
  let empUser;
  let ccUser;
  let trainerUser;
  let mainLocationId;

  let adminToken;
  let imcLeadToken;
  let mgmtToken;

  async function createUser(suffix, role, opts = {}) {
    const empCode = `${tag}_${suffix}`.toUpperCase().slice(0, 30);
    const email = `${tag}_${suffix}@test.jphrc.local`;
    const dept = opts.department || 'NURSING SERVICES - ICU-1 (NS 11)';
    const desig = opts.designation || 'Senior Staff Nurse';
    const fullName = opts.fullName || `Test ${suffix}`;

    const mRes = await query(
      `INSERT INTO master_employees (employee_id, name, department, designation, email, phone, status)
       VALUES ($1, $2, $3, $4, $5, '9999900001', 'active')
       RETURNING id`,
      [empCode, fullName, dept, desig, email]
    );
    createdMasterIds.push(mRes.rows[0].id);

    const uRes = await query(
      `INSERT INTO users (employee_id, full_name, email, password_hash, role, department, designation, is_active, is_imc_lead)
       VALUES ($1, $2, $3, '$2a$10$abcdefghijklmnopqrstuv', $4, $5, $6, TRUE, $7)
       RETURNING *`,
      [empCode, fullName, email, role, dept, desig, Boolean(opts.isImcLead)]
    );
    createdUserIds.push(uRes.rows[0].id);
    return uRes.rows[0];
  }

  before(async () => {
    const locRes = await query('SELECT id FROM main_locations LIMIT 1');
    mainLocationId = locRes.rows[0]?.id || null;

    adminUser = await createUser('adm', 'system_admin', { fullName: 'Admin Manual' });
    imcLeadUser = await createUser('imc', 'imc', { fullName: 'IMC Lead Manual', isImcLead: true });
    mgmtUser = await createUser('mgmt', 'head_management', { fullName: 'Executive Mgmt Manual' });
    empUser = await createUser('emp', 'employee', {
      fullName: 'Rahul Sharma',
      department: 'NURSING SERVICES - ICU-1 (NS 11)',
      designation: 'Senior Staff Nurse'
    });
    ccUser = await createUser('cc', 'employee', {
      fullName: 'Priya Nair',
      department: 'QUALITY & PATIENT SAFETY',
      designation: 'Quality Manager'
    });
    trainerUser = await createUser('trn', 'employee', {
      fullName: 'Dr. Meera Patel',
      department: 'CRITICAL CARE MEDICINE',
      designation: 'Senior Consultant'
    });

    adminToken = signTestJwt(adminUser);
    imcLeadToken = signTestJwt(imcLeadUser);
    mgmtToken = signTestJwt(mgmtUser);
  });

  after(async () => {
    try {
      if (createdIncidentIds.length) {
        await query(`DELETE FROM incident_trainers WHERE incident_id = ANY($1::uuid[])`, [createdIncidentIds]);
        await query(`DELETE FROM incident_letters WHERE incident_id = ANY($1::uuid[])`, [createdIncidentIds]);
        await query(`DELETE FROM incident_responsible_employees WHERE incident_id = ANY($1::uuid[])`, [createdIncidentIds]);
        await query(`DELETE FROM incidents WHERE id = ANY($1::uuid[])`, [createdIncidentIds]);
      }
      if (createdUserIds.length) {
        await query(`DELETE FROM notifications WHERE user_id = ANY($1::uuid[])`, [createdUserIds]);
        await query(`DELETE FROM audit_logs WHERE user_id = ANY($1::uuid[])`, [createdUserIds]);
        await query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [createdUserIds]);
      }
      if (createdMasterIds.length) {
        await query(`DELETE FROM master_employees WHERE id = ANY($1::uuid[])`, [createdMasterIds]);
      }
    } catch (err) {
      console.error('Manual letters test cleanup error:', err);
    } finally {
      await pool.end();
    }
  });

  test('1. Retired letter-template endpoints return 404 (templates removed from app)', async () => {
    await request(app)
      .get('/api/letter-templates/active')
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .expect(404);

    await request(app)
      .get('/api/admin/letter-templates')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(404);
  });

  test('2. Manual formal letters return blank defaults, require manual subject/body, omit auto-salutation, show CC with department, and preserve legacy salutation', async () => {
    const refId = `JPHRC/IMS/2026/8${Math.floor(1000 + Math.random() * 8999)}`;
    const incRes = await query(
      `INSERT INTO incidents (
         reference_id, year, seq_number, reporter_id, incident_date, incident_time,
         main_location_id, occurred_to, severity, incident_category, incident_type,
         description, status, proposed_outcome, management_decision
       ) VALUES ($1, 2026, $2, $3, CURRENT_DATE, '11:00', $4, 'Patient', 'Major', 'Medication Related', 'Dose Variance', $5, 'pending_letter_generation', 'Issue a Warning Letter', 'AGREE')
       RETURNING id`,
      [refId, Math.floor(800000 + Math.random() * 199999), empUser.id, mainLocationId, `Manual letter test ${tag}`]
    );
    const incId = incRes.rows[0].id;
    createdIncidentIds.push(incId);

    // 1. Metadata-only defaults: no templateType required, blank subject/salutation/bodyText, valid refNumber & HR details
    const defRes = await request(app)
      .get(`/api/incidents/${incId}/letters/defaults`)
      .query({ employeeId: empUser.employee_id })
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .expect(200);

    assert.ok(defRes.body.referenceNumber.startsWith('JPHRC/IMC/'));
    assert.equal(defRes.body.subject, '', 'Defaults must not prefill subject');
    assert.equal(defRes.body.salutation, '', 'Defaults must not prefill salutation');
    assert.equal(defRes.body.bodyText, '', 'Defaults must not prefill bodyText');
    assert.deepEqual(defRes.body.ccRecipients, []);
    assert.equal(defRes.body.recipientDepartment, empUser.department);
    assert.equal(defRes.body.recipientDesignation, empUser.designation);

    // 2. Reject blank subject or body
    await request(app)
      .post(`/api/incidents/${incId}/letters/draft`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({
        employeeId: empUser.id,
        subject: '   ',
        bodyContent: 'Dear Rahul,\n\nBody text.'
      })
      .expect(400);

    // 3. Save manual draft with salutation written inside body and CC employee
    const manualBody = 'Dear Rahul,\n\nThis is a manually drafted notice regarding the reported incident.\n\nA deduction of ₹1,500/- applies as ordered.';
    const draftRes = await request(app)
      .post(`/api/incidents/${incId}/letters/draft`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({
        employeeId: empUser.id,
        recipientName: empUser.full_name,
        recipientEmpNo: empUser.employee_id,
        recipientDepartment: empUser.department,
        recipientDesignation: empUser.designation,
        recipientEmail: empUser.email,
        referenceNumber: defRes.body.referenceNumber,
        letterDate: defRes.body.letterDate,
        subject: `Manual Notice — ${refId}`,
        salutation: null,
        bodyText: manualBody,
        ccRecipients: [{ employee_id: ccUser.employee_id }]
      })
      .expect(200);

    const saved = draftRes.body.letter;
    assert.equal(saved.template_type, 'manual_letter');
    assert.equal(saved.template_id, null);
    assert.equal(saved.salutation, null, 'Manual letter must store NULL salutation');
    assert.equal(saved.subject, `Manual Notice — ${refId}`);
    assert.equal(saved.body_text, manualBody);

    const savedCc = Array.isArray(saved.cc_recipients) ? saved.cc_recipients : JSON.parse(saved.cc_recipients || '[]');
    assert.equal(savedCc.length, 1);
    assert.equal(savedCc[0].department, ccUser.department);
    assert.equal(savedCc[0].label, `${ccUser.full_name} — ${ccUser.designation} (${ccUser.department})`);

    // 4. Rendered PDF HTML must NOT inject a separate salutation div or penalty-box, and MUST show CC with department
    const manualHtml = buildLetterHtml({
      letter: saved,
      incident: { reference_id: refId },
      approvers: { draftedByName: imcLeadUser.full_name, approvedByName: mgmtUser.full_name },
      qrCodeDataUrl: '',
      isDraft: false
    });
    assert.ok(!manualHtml.includes('<div class="salutation">'), 'Manual letter HTML must not render separate salutation div');
    assert.ok(!manualHtml.includes('Dear Staff,'), 'Manual letter HTML must never inject Dear Staff fallback');
    assert.ok(!manualHtml.includes('penalty-box'), 'Manual letter HTML must not contain penalty-box');
    assert.ok(manualHtml.includes('Dear Rahul,'), 'Manual salutation inside body must render cleanly');
    assert.ok(manualHtml.includes(escapeHtml(`${ccUser.full_name} — ${ccUser.designation} (${ccUser.department})`)));

    // 5. Legacy historical letter with stored salutation still renders its salutation cleanly
    const legacyHtml = buildLetterHtml({
      letter: { ...saved, salutation: 'Dear Historical Staff,' },
      incident: { reference_id: refId }
    });
    assert.ok(legacyHtml.includes('<div class="salutation">Dear Historical Staff,</div>'));

    // 6. Submit to management, approve, and verify PDF generation succeeds
    await request(app)
      .post(`/api/incidents/${incId}/letters/submit-to-management`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .expect(200);

    await request(app)
      .post(`/api/incidents/${incId}/letters/management-decision`)
      .set('Authorization', `Bearer ${mgmtToken}`)
      .send({ action: 'APPROVE', decision: 'approve' })
      .expect(200);

    const pdfRes = await request(app)
      .get(`/api/incidents/${incId}/letters/${saved.id}/pdf`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .expect(200);
    assert.ok(pdfRes.headers['content-type'].includes('application/pdf'));
  });

  test('3. Manual Trainer Appointment Letter requires manual subject/body, stores NULL salutation, and formats CC with department', async () => {
    const trRefId = `JPHRC/IMS/2026/9${Math.floor(1000 + Math.random() * 8999)}`;
    const trIncRes = await query(
      `INSERT INTO incidents (
         reference_id, year, seq_number, reporter_id, incident_date, incident_time,
         main_location_id, occurred_to, severity, incident_category, incident_type,
         description, status, proposed_outcome, management_decision, needs_training
       ) VALUES ($1, 2026, $2, $3, CURRENT_DATE, '14:00', $4, 'Patient', 'Minor', 'Nursing Care', 'Protocol Gap', $5, 'pending_trainer_assignment', 'Counselling / Education / Training', 'AGREE', TRUE)
       RETURNING id`,
      [trRefId, Math.floor(800000 + Math.random() * 199999), empUser.id, mainLocationId, `Manual trainer test ${tag}`]
    );
    const trIncId = trIncRes.rows[0].id;
    createdIncidentIds.push(trIncId);

    // 1. Trainer metadata defaults return JPHRC/TRN prefix with blank subject/salutation/body
    const trDefRes = await request(app)
      .get(`/api/incidents/${trIncId}/letters/defaults`)
      .query({ employeeId: trainerUser.employee_id, category: 'trainer' })
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .expect(200);
    assert.ok(trDefRes.body.referenceNumber.startsWith('JPHRC/TRN/'));
    assert.equal(trDefRes.body.subject, '');
    assert.equal(trDefRes.body.bodyText, '');

    // 2. Reject missing manual subject or body
    await request(app)
      .post(`/api/incidents/${trIncId}/trainers/assign`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({
        trainerId: trainerUser.id,
        trainingTopic: 'IV Cannulation SOP',
        allowedDays: 7,
        traineeIds: [empUser.id]
      })
      .expect(400);

    // 3. Assign trainer with manual subject, manual body (with salutation inside), and CC
    const assignRes = await request(app)
      .post(`/api/incidents/${trIncId}/trainers/assign`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({
        trainerId: trainerUser.id,
        trainingTopic: 'IV Cannulation SOP',
        allowedDays: 7,
        referenceNumber: trDefRes.body.referenceNumber,
        letterDate: trDefRes.body.letterDate,
        letterSubject: `Manual Trainer Appointment — ${trRefId}`,
        letterBody: 'Dear Dr. Meera Patel,\n\nPlease conduct hands-on IV Cannulation SOP training for the assigned nurse.',
        traineeIds: [empUser.id],
        ccRecipients: [{ employee_id: ccUser.employee_id }]
      })
      .expect(200);

    const apptLetter = assignRes.body.assignment?.appointment_letter;
    assert.ok(apptLetter?.id);
    assert.equal(apptLetter.reference_number, trDefRes.body.referenceNumber);
    assert.equal(apptLetter.subject, `Manual Trainer Appointment — ${trRefId}`);
    assert.equal(apptLetter.salutation, null, 'Manual trainer appointment letter must store NULL salutation');
    assert.ok(apptLetter.body_text.startsWith('Dear Dr. Meera Patel,'));

    const apptCc = Array.isArray(apptLetter.cc_recipients)
      ? apptLetter.cc_recipients
      : JSON.parse(apptLetter.cc_recipients || '[]');
    assert.equal(apptCc.length, 1);
    assert.equal(apptCc[0].department, ccUser.department);
    assert.equal(apptCc[0].label, `${ccUser.full_name} — ${ccUser.designation} (${ccUser.department})`);

    const trHtml = buildLetterHtml({ letter: apptLetter, incident: { reference_id: trRefId } });
    assert.ok(!trHtml.includes('<div class="salutation">'));
    assert.ok(trHtml.includes(escapeHtml(`${ccUser.full_name} — ${ccUser.designation} (${ccUser.department})`)));
  });
});
