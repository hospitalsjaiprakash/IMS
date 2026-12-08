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

describe('Portal Letter Visibility Lockdown, Penalty Redaction & QR Incident Story Access', () => {
  const tag = `ltrvis_${Date.now().toString(36)}`;
  const createdUserIds = [];
  const createdMasterIds = [];
  const createdIncidentIds = [];
  const createdCategoryIds = [];

  let mainLocationId;
  let testCat;

  let adminUser;
  let imcLeadUser;
  let imcMemberUser;
  let mgmtUser;
  let reporterUser;
  let reviewerUser;
  let recipientUser;
  let ccUser;
  let trainerUser;
  let bystanderUser;

  let adminToken;
  let imcLeadToken;
  let imcMemberToken;
  let mgmtToken;
  let reporterToken;
  let reviewerToken;
  let recipientToken;
  let ccToken;
  let trainerToken;
  let bystanderToken;

  let incidentId;
  let formalLetterId;
  let trainerLetterId;

  async function createStaffUser(suffix, role, opts = {}) {
    const empCode = `${tag}_${suffix}`.toUpperCase().slice(0, 30);
    const email = `${tag}_${suffix}@test.jphrc.local`;
    const dept = opts.department || 'QUALITY CONTROL';
    const desig = opts.designation || 'Staff Nurse';
    const fullName = opts.fullName || `LtrVis ${suffix}`;

    const mRes = await query(
      `INSERT INTO master_employees (employee_id, name, department, designation, email, phone, status)
       VALUES ($1, $2, $3, $4, $5, '9999922222', 'active')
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
      [`LtrVis Category ${tag}`]
    );
    testCat = catRes.rows[0];
    createdCategoryIds.push(testCat.id);

    adminUser = await createStaffUser('adm', 'system_admin', { isSystemAdmin: true });
    imcLeadUser = await createStaffUser('imcl', 'imc', { isImcLead: true, isImcMember: true });
    imcMemberUser = await createStaffUser('imcm', 'imc', { isImcMember: true });
    mgmtUser = await createStaffUser('mgmt', 'head_management', { isManagementMember: true });
    reporterUser = await createStaffUser('rep', 'employee', { department: 'NURSING' });
    reviewerUser = await createStaffUser('rev', 'employee', { department: 'NURSING' });
    recipientUser = await createStaffUser('rcp', 'employee', { department: 'PHARMACY' });
    ccUser = await createStaffUser('cc', 'employee', { department: 'HR' });
    trainerUser = await createStaffUser('trn', 'employee', { department: 'TRAINING' });
    bystanderUser = await createStaffUser('bys', 'employee', { department: 'RADIOLOGY' });

    await query(
      `INSERT INTO category_feedback_assignees (category_id, user_id, assigned_by, is_active)
       VALUES ($1, $2, $3, TRUE)`,
      [testCat.id, reviewerUser.id, adminUser.id]
    );

    adminToken = signTestJwt(adminUser, 'system_admin');
    imcLeadToken = signTestJwt(imcLeadUser, 'imc');
    imcMemberToken = signTestJwt(imcMemberUser, 'imc');
    mgmtToken = signTestJwt(mgmtUser, 'head_management');
    reporterToken = signTestJwt(reporterUser, 'employee');
    reviewerToken = signTestJwt(reviewerUser, 'employee');
    recipientToken = signTestJwt(recipientUser, 'employee');
    ccToken = signTestJwt(ccUser, 'employee');
    trainerToken = signTestJwt(trainerUser, 'employee');
    bystanderToken = signTestJwt(bystanderUser, 'employee');

    // 1. Reporter creates incident
    const todayIst = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date());

    const createRes = await request(app)
      .post('/api/incidents')
      .set('Authorization', `Bearer ${reporterToken}`)
      .send({
        incidentDate: todayIst,
        incidentTime: '10:30',
        mainLocationId,
        subLocationText: `Ward 3 ${tag}`,
        occurredTo: 'Hospital Employee',
        incidentCategory: testCat.name,
        incidentType: 'Medication Error',
        incidentCategories: JSON.stringify([testCat.name]),
        incidentTypes: JSON.stringify(['Medication Error']),
        categoryTypeMap: JSON.stringify({ [testCat.name]: 'Medication Error' }),
        description: `Confidential penalty & letter visibility test ${tag}`,
        hasResponsiblePerson: false
      })
      .expect(201);

    incidentId = createRes.body.incident.id;
    createdIncidentIds.push(incidentId);

    // 2. Reviewer submits category feedback
    await request(app)
      .post(`/api/incidents/${incidentId}/hod-feedback`)
      .set('Authorization', `Bearer ${reviewerToken}`)
      .send({
        feedbackText: `Reviewer findings ${tag}`,
        categoryId: testCat.id
      })
      .expect(200);

    // 3. IMC Lead submits assessment with Financial Penalty (₹7,500) + Mandatory Training
    await request(app)
      .post(`/api/incidents/${incidentId}/imc-feedback`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({
        severity: 'Major',
        proposedOutcome: 'Financial Penalty, Counselling / Education / Training',
        feedbackText: `IMC assessment ${tag}`,
        forwardToMd: true,
        responsibleEmployees: [
          {
            employee_id: recipientUser.id,
            full_name: recipientUser.full_name,
            outcomes: ['Financial Penalty', 'Counselling / Education / Training'],
            penalty_amount: 7500,
            needs_training: true
          }
        ]
      })
      .expect(200);

    // 4. Management agrees with Financial Penalty (₹7,500) & Training
    await request(app)
      .post(`/api/incidents/${incidentId}/management-action`)
      .set('Authorization', `Bearer ${mgmtToken}`)
      .send({
        decision: 'AGREE',
        notes: `Management concurs ${tag}`,
        faultType: 'Staff Error',
        requireTraining: true,
        penaltyAmount: 7500,
        responsibleEmployees: [
          {
            employee_id: recipientUser.id,
            full_name: recipientUser.full_name,
            outcomes: ['Financial Penalty', 'Counselling / Education / Training'],
            penalty_amount: 7500,
            needs_training: true
          }
        ]
      })
      .expect(200);

    // 5. IMC Lead drafts formal letter to recipient with CC user
    const draftRes = await request(app)
      .post(`/api/incidents/${incidentId}/letters/draft`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({
        employeeId: recipientUser.id,
        recipientName: recipientUser.full_name,
        recipientEmpNo: recipientUser.employee_id,
        recipientDepartment: recipientUser.department,
        recipientDesignation: recipientUser.designation,
        recipientEmail: recipientUser.email,
        subject: `CONFIDENTIAL SUBJECT ${tag}`,
        bodyText: `Dear ${recipientUser.full_name},\n\nCONFIDENTIAL BODY CONTENT ${tag}.`,
        ccRecipients: [{ employee_id: ccUser.employee_id }]
      })
      .expect(200);
    formalLetterId = draftRes.body.letter.id;

    // 6. IMC Lead submits formal letters to Management & Management approves/dispatches
    await request(app)
      .post(`/api/incidents/${incidentId}/letters/submit-to-management`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .expect(200);

    await request(app)
      .post(`/api/incidents/${incidentId}/letters/management-decision`)
      .set('Authorization', `Bearer ${mgmtToken}`)
      .send({ action: 'APPROVE' })
      .expect(200);

    // 7. IMC Lead assigns Trainer with Trainer Appointment Letter
    const trAssignRes = await request(app)
      .post(`/api/incidents/${incidentId}/trainers/assign`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({
        trainerId: trainerUser.id,
        trainingTopic: `Safety Protocol ${tag}`,
        trainingInstructions: `Hands-on refresher ${tag}`,
        allowedDays: 7,
        letterSubject: `CONFIDENTIAL TRAINER SUBJECT ${tag}`,
        letterBody: `Dear Trainer,\n\nCONFIDENTIAL TRAINER LETTER BODY ${tag}.`,
        traineeIds: [recipientUser.id],
        ccRecipients: [{ employee_id: ccUser.employee_id }]
      })
      .expect(200);
    trainerLetterId = trAssignRes.body.assignment.appointment_letter.id;
  });

  after(async () => {
    for (const id of createdIncidentIds) {
      await query('DELETE FROM notifications WHERE incident_id = $1', [id]).catch(() => {});
      await query('DELETE FROM audit_logs WHERE incident_id = $1', [id]).catch(() => {});
      await query('DELETE FROM incident_events WHERE incident_id = $1', [id]).catch(() => {});
      await query('DELETE FROM incident_trainers WHERE incident_id = $1', [id]).catch(() => {});
      await query('DELETE FROM incident_letter_versions WHERE incident_id = $1', [id]).catch(() => {});
      await query('DELETE FROM incident_letters WHERE incident_id = $1', [id]).catch(() => {});
      await query('DELETE FROM incident_responsible_employees WHERE incident_id = $1', [id]).catch(() => {});
      await query('DELETE FROM feedbacks WHERE incident_id = $1', [id]).catch(() => {});
      await query('DELETE FROM incident_category_links WHERE incident_id = $1', [id]).catch(() => {});
      await query('DELETE FROM incidents WHERE id = $1', [id]).catch(() => {});
    }
    for (const cid of createdCategoryIds) {
      await query('DELETE FROM category_feedback_assignees WHERE category_id = $1', [cid]).catch(() => {});
      await query('DELETE FROM incident_categories WHERE id = $1', [cid]).catch(() => {});
    }
    for (const uid of createdUserIds) {
      await query('DELETE FROM notifications WHERE user_id = $1', [uid]).catch(() => {});
      await query('DELETE FROM audit_logs WHERE user_id = $1', [uid]).catch(() => {});
      await query('DELETE FROM users WHERE id = $1', [uid]).catch(() => {});
    }
    for (const mid of createdMasterIds) {
      await query('DELETE FROM master_employees WHERE id = $1', [mid]).catch(() => {});
    }
    await pool.end();
  });

  test('Privileged roles (Admin, IMC Lead, IMC Member, Management) see full letters, PDFs, trainer letters, and penalty amounts', async () => {
    const privilegedCases = [
      { label: 'system_admin', token: adminToken },
      { label: 'imc_lead', token: imcLeadToken },
      { label: 'imc_member', token: imcMemberToken },
      { label: 'head_management', token: mgmtToken }
    ];

    for (const { label, token } of privilegedCases) {
      const incRes = await request(app)
        .get(`/api/incidents/${incidentId}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      assert.ok(incRes.body.letters.length >= 1, `${label} must see letters in GET /incidents/:id`);
      assert.equal(Number(incRes.body.incident.penalty_amount), 7500, `${label} must see incident penalty_amount`);
      assert.equal(
        Number(incRes.body.incident.responsible_employees[0].penalty_amount),
        7500,
        `${label} must see responsible employee penalty_amount`
      );

      const dispatchEvt = incRes.body.events.find((e) => e.event_type === 'LETTERS_APPROVED_DISPATCHED');
      assert.ok(dispatchEvt, `${label} must see LETTERS_APPROVED_DISPATCHED event`);
      assert.ok(Array.isArray(dispatchEvt.payload.letters) && dispatchEvt.payload.letters.length === 1, `${label} must see full dispatched letters payload`);
      assert.notEqual(dispatchEvt.payload.redacted, true);

      const mgmtEvt = incRes.body.events.find((e) => e.event_type === 'MGMT_DECISION_AGREED');
      assert.equal(Number(mgmtEvt.payload.penalty_amount), 7500, `${label} must see MGMT_DECISION penalty_amount`);

      const trEntry = incRes.body.trainers[0];
      assert.equal(trEntry.letter_dispatched, true);
      assert.ok(trEntry.letter_body_text.includes(`CONFIDENTIAL TRAINER LETTER BODY ${tag}`), `${label} must see trainer appointment letter body`);

      const listLetters = await request(app)
        .get(`/api/incidents/${incidentId}/letters`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      assert.equal(listLetters.body.length, 1, `${label} must see formal letter on /letters`);

      const pdfRes = await request(app)
        .get(`/api/incidents/${incidentId}/letters/${formalLetterId}/pdf`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      assert.ok(pdfRes.headers['content-type'].includes('application/pdf'), `${label} must download formal letter PDF`);

      const trPdfRes = await request(app)
        .get(`/api/incidents/${incidentId}/letters/${trainerLetterId}/pdf`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      assert.ok(trPdfRes.headers['content-type'].includes('application/pdf'), `${label} must download trainer letter PDF`);
    }
  });

  test('Non-privileged participants (Reporter, Reviewer, Recipient, CC, Trainer) can open Incident Story via QR/link but see ZERO letters, ZERO PDFs, ZERO penalty amounts, and redacted dispatch notice only', async () => {
    // Switch IMC Lead and IMC Member into Staff View via the real switch-role API
    const imcLeadStaffRes = await request(app)
      .post('/api/auth/switch-role')
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({ targetRole: 'employee' })
      .expect(200);
    const imcLeadStaffToken = imcLeadStaffRes.body.token;

    const imcMemberStaffRes = await request(app)
      .post('/api/auth/switch-role')
      .set('Authorization', `Bearer ${imcMemberToken}`)
      .send({ targetRole: 'employee' })
      .expect(200);
    const imcMemberStaffToken = imcMemberStaffRes.body.token;

    const nonPrivCases = [
      { label: 'reporter', token: reporterToken },
      { label: 'reviewer', token: reviewerToken },
      { label: 'letter_recipient', token: recipientToken },
      { label: 'cc_recipient', token: ccToken },
      { label: 'assigned_trainer', token: trainerToken },
      // Privileged user who authored feedback, switched into Staff View, must STILL see ZERO letters/penalties!
      { label: 'imc_lead_in_staff_view', token: imcLeadStaffToken },
      // Privileged user with no direct staff participation, switched into Staff View, must get 403!
      { label: 'imc_member_in_staff_view', token: imcMemberStaffToken }
    ];

    for (const { label, token } of nonPrivCases) {
      // 1. Can open Incident Story (except imc_member_in_staff_view who is not a direct participant -> 403)
      const incRes = await request(app)
        .get(`/api/incidents/${incidentId}`)
        .set('Authorization', `Bearer ${token}`);

      if (label === 'imc_member_in_staff_view') {
        assert.equal(incRes.status, 403, 'IMC Member in Staff View who is not a participant cannot access incident');
      } else {
        assert.equal(incRes.status, 200, `${label} must be able to open Incident Story (QR/link access)`);

        // Zero letters in detail payload
        assert.deepEqual(incRes.body.letters, [], `${label} must receive empty letters array`);

        // Zero penalty amounts anywhere on incident or responsible employees
        assert.equal(incRes.body.incident.penalty_amount, null, `${label} must not see incident.penalty_amount`);
        assert.equal(incRes.body.incident.penalty_amount_words, null, `${label} must not see incident.penalty_amount_words`);
        for (const emp of incRes.body.incident.responsible_employees || []) {
          assert.equal(emp.penalty_amount, undefined, `${label} must not see responsible_employees.penalty_amount`);
          assert.equal(emp.penalty_amount_words, undefined, `${label} must not see responsible_employees.penalty_amount_words`);
        }

        // Internal letter events completely hidden
        const internalTypes = ['LETTER_DRAFTED', 'LETTER_REVISED', 'LETTER_DELETED', 'LETTERS_SUBMITTED_TO_MGMT', 'LETTERS_RETURNED_FOR_REVISION'];
        assert.equal(
          incRes.body.events.some((e) => internalTypes.includes(e.event_type)),
          false,
          `${label} must not see internal letter draft/revision events`
        );

        // LETTERS_APPROVED_DISPATCHED strictly redacted to generic dispatch notice only
        const dispatchEvt = incRes.body.events.find((e) => e.event_type === 'LETTERS_APPROVED_DISPATCHED');
        assert.ok(dispatchEvt, `${label} must still see that a letter was dispatched`);
        assert.equal(dispatchEvt.title, 'Formal Letter Dispatched');
        assert.equal(dispatchEvt.summary, 'Official letter has been dispatched.');
        assert.deepEqual(dispatchEvt.payload, { dispatched: true, redacted: true });

        // Zero penalty amounts in IMC_ASSESSMENT_SUBMITTED and MGMT_DECISION_* payloads
        for (const ev of incRes.body.events) {
          if (ev.payload && typeof ev.payload === 'object') {
            assert.equal(ev.payload.penalty_amount, undefined, `${label} must not see event payload.penalty_amount`);
            assert.equal(ev.payload.penaltyAmount, undefined, `${label} must not see event payload.penaltyAmount`);
            assert.equal(ev.payload.penalty_amount_words, undefined, `${label} must not see event payload.penalty_amount_words`);
            for (const re of ev.payload.responsible_employees || []) {
              assert.equal(re.penalty_amount, undefined, `${label} must not see event responsible_employees.penalty_amount`);
            }
          }
        }

        // Trainer appointment letter contents stripped (only letter_dispatched: true remains)
        const trEntry = incRes.body.trainers[0];
        assert.equal(trEntry.letter_dispatched, true, `${label} should see letter_dispatched indicator`);
        assert.equal(trEntry.appointment_letter_id, undefined, `${label} must not see appointment_letter_id`);
        assert.equal(trEntry.letter_reference_number, undefined, `${label} must not see trainer letter ref`);
        assert.equal(trEntry.letter_subject, undefined, `${label} must not see trainer letter subject`);
        assert.equal(trEntry.letter_body_text, undefined, `${label} must not see trainer letter body`);
        assert.equal(trEntry.letter_qr_code_url, undefined, `${label} must not see trainer letter QR`);

        // Full serialized JSON response must not contain confidential letter text or 7500 penalty
        const rawJson = JSON.stringify(incRes.body);
        assert.equal(rawJson.includes(`CONFIDENTIAL SUBJECT ${tag}`), false, `${label} response leaked formal letter subject`);
        assert.equal(rawJson.includes(`CONFIDENTIAL BODY CONTENT ${tag}`), false, `${label} response leaked formal letter body`);
        assert.equal(rawJson.includes(`CONFIDENTIAL TRAINER SUBJECT ${tag}`), false, `${label} response leaked trainer letter subject`);
        assert.equal(rawJson.includes(`CONFIDENTIAL TRAINER LETTER BODY ${tag}`), false, `${label} response leaked trainer letter body`);
        assert.equal(rawJson.includes('7500'), false, `${label} response leaked penalty amount 7500`);

        // Direct /letters endpoint returns empty []
        const listLetters = await request(app)
          .get(`/api/incidents/${incidentId}/letters`)
          .set('Authorization', `Bearer ${token}`)
          .expect(200);
        assert.deepEqual(listLetters.body, [], `${label} must receive [] from GET /letters`);

        // Direct /trainers endpoint strips trainer letter contents
        const trainersList = await request(app)
          .get(`/api/incidents/${incidentId}/trainers`)
          .set('Authorization', `Bearer ${token}`)
          .expect(200);
        assert.equal(trainersList.body[0].letter_dispatched, true);
        assert.equal(trainersList.body[0].letter_body_text, undefined);
        assert.equal(trainersList.body[0].appointment_letter_id, undefined);
      }

      // Direct PDF endpoints strictly blocked (403) for all non-privileged callers
      await request(app)
        .get(`/api/incidents/${incidentId}/letters/${formalLetterId}/pdf`)
        .set('Authorization', `Bearer ${token}`)
        .expect(403);

      await request(app)
        .get(`/api/incidents/${incidentId}/letters/${trainerLetterId}/pdf`)
        .set('Authorization', `Bearer ${token}`)
        .expect(403);
    }

    // List endpoint (/api/incidents) also strips penalty_amount for reporter & reviewer
    for (const token of [reporterToken, reviewerToken]) {
      const listRes = await request(app)
        .get('/api/incidents')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      const found = (listRes.body.incidents || []).find((i) => i.id === incidentId);
      assert.ok(found, 'Incident must appear in participant incidents list');
      assert.equal(found.penalty_amount, null, 'GET /api/incidents must strip penalty_amount for non-privileged users');
      assert.equal(found.penalty_amount_words, null, 'GET /api/incidents must strip penalty_amount_words for non-privileged users');
    }
  });

  test('Unrelated bystander employee remains strictly blocked (403) on all endpoints', async () => {
    await request(app)
      .get(`/api/incidents/${incidentId}`)
      .set('Authorization', `Bearer ${bystanderToken}`)
      .expect(403);

    await request(app)
      .get(`/api/incidents/${incidentId}/letters`)
      .set('Authorization', `Bearer ${bystanderToken}`)
      .expect(403);

    await request(app)
      .get(`/api/incidents/${incidentId}/letters/${formalLetterId}/pdf`)
      .set('Authorization', `Bearer ${bystanderToken}`)
      .expect(403);

    await request(app)
      .get(`/api/incidents/${incidentId}/trainers`)
      .set('Authorization', `Bearer ${bystanderToken}`)
      .expect(403);
  });
});
