const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const request = require('supertest');

process.env.NODE_ENV = 'test';
process.env.EMAIL_SAFE_MODE = 'mock';

const { app } = require('../index');
const { query, pool } = require('../config/database');
const { buildLetterHtml } = require('../templates/letterHtmlTemplate');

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

describe('Phase B Enhancement (#3 Dynamic Letter Templates Management & Immutability)', () => {
  const tag = `PHB_${Date.now().toString(36).toUpperCase()}`;
  const createdUserIds = [];
  const createdMasterEmpIds = [];
  const createdIncidentIds = [];
  const createdTemplateIds = [];

  let adminUser;
  let adminToken;
  let imcLeadUser;
  let imcLeadToken;
  let mgmtUser;
  let mgmtToken;
  let empUser;
  let empToken;
  let trainerUser;
  let mainLocationId;

  before(async () => {
    const createUser = async ({ suffix, role = 'employee', department = `Dept_${tag}`, designation = 'Staff Nurse', isAdmin = false, isImcLead = false }) => {
      const empId = `${tag}_${suffix}`;
      const email = `${empId.toLowerCase()}@test.jphrc.local`;
      await query(
        `INSERT INTO master_employees (employee_id, name, email, department, designation, role, status)
         VALUES ($1, $2, $3, $4, $5, 'employee', 'active')`,
        [empId, `Test ${suffix}`, email, department, designation]
      );
      createdMasterEmpIds.push(empId);

      const uRes = await query(
        `INSERT INTO users (
           employee_id, full_name, email, department, designation, role,
           password_hash, is_active, is_system_admin, is_imc_member, is_imc_lead, token_version
         ) VALUES ($1, $2, $3, $4, $5, $6, 'hashed_pw', TRUE, $7, $8, $8, 1)
         RETURNING *`,
        [empId, `Test ${suffix}`, email, department, designation, role, isAdmin, isImcLead]
      );
      const user = uRes.rows[0];
      createdUserIds.push(user.id);
      return user;
    };

    adminUser = await createUser({ suffix: 'ADMIN', role: 'system_admin', isAdmin: true });
    imcLeadUser = await createUser({ suffix: 'IMCLEAD', role: 'imc', isImcLead: true });
    mgmtUser = await createUser({ suffix: 'MGMT', role: 'head_management' });
    empUser = await createUser({ suffix: 'EMP', role: 'employee', department: `Nursing_${tag}`, designation: 'Senior Staff Nurse' });
    trainerUser = await createUser({ suffix: 'TRAINER', role: 'employee', department: `Education_${tag}`, designation: 'Nursing Educator' });

    adminToken = signTestJwt(adminUser);
    imcLeadToken = signTestJwt(imcLeadUser);
    mgmtToken = signTestJwt(mgmtUser);
    empToken = signTestJwt(empUser);

    const locRes = await query('SELECT id FROM main_locations ORDER BY id ASC LIMIT 1');
    mainLocationId = locRes.rows[0].id;
  });

  after(async () => {
    try {
      if (createdIncidentIds.length > 0) {
        await query(`DELETE FROM notifications WHERE incident_id = ANY($1::uuid[])`, [createdIncidentIds]);
        await query(`DELETE FROM audit_logs WHERE incident_id = ANY($1::uuid[])`, [createdIncidentIds]);
        await query(`DELETE FROM incident_letter_versions WHERE incident_id = ANY($1::uuid[])`, [createdIncidentIds]);
        await query(`DELETE FROM incident_letters WHERE incident_id = ANY($1::uuid[])`, [createdIncidentIds]);
        await query(`DELETE FROM incident_trainers WHERE incident_id = ANY($1::uuid[])`, [createdIncidentIds]);
        await query(`DELETE FROM incident_responsible_employees WHERE incident_id = ANY($1::uuid[])`, [createdIncidentIds]);
        await query(`DELETE FROM incident_events WHERE incident_id = ANY($1::uuid[])`, [createdIncidentIds]);
        await query(`DELETE FROM feedbacks WHERE incident_id = ANY($1::uuid[])`, [createdIncidentIds]);
        await query(`DELETE FROM incidents WHERE id = ANY($1::uuid[])`, [createdIncidentIds]);
      }
      if (createdTemplateIds.length > 0) {
        await query(`DELETE FROM letter_templates WHERE id = ANY($1::int[])`, [createdTemplateIds]);
      }
      if (createdUserIds.length > 0) {
        await query(`DELETE FROM notifications WHERE user_id = ANY($1::uuid[])`, [createdUserIds]);
        await query(`DELETE FROM audit_logs WHERE user_id = ANY($1::uuid[])`, [createdUserIds]);
        await query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [createdUserIds]);
      }
      if (createdMasterEmpIds.length > 0) {
        await query(`DELETE FROM master_employees WHERE employee_id = ANY($1::text[])`, [createdMasterEmpIds]);
      }
    } finally {
      await pool.end().catch(() => {});
    }
  });

  test('#1: Admin CRUD, RBAC enforcement, 12 seeded starter templates, and system trainer template protection', async () => {
    // Regular employee blocked from both endpoints
    await request(app)
      .get('/api/letter-templates/active')
      .set('Authorization', `Bearer ${empToken}`)
      .expect(403);

    await request(app)
      .get('/api/admin/letter-templates')
      .set('Authorization', `Bearer ${empToken}`)
      .expect(403);

    // IMC Lead can read active templates (12 seeded) + placeholders, but cannot access admin CRUD
    const imcActiveRes = await request(app)
      .get('/api/letter-templates/active')
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .expect(200);
    assert.ok(imcActiveRes.body.templates.length >= 12, 'Expected at least 12 seeded active templates');
    assert.ok(Array.isArray(imcActiveRes.body.placeholders) && imcActiveRes.body.placeholders.length >= 15);

    await request(app)
      .get('/api/admin/letter-templates')
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .expect(403);

    // Admin lists all templates
    const adminListRes = await request(app)
      .get('/api/admin/letter-templates')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    const trainerTpl = adminListRes.body.templates.find((t) => t.code === 'trainer_appointment_letter');
    assert.ok(trainerTpl, 'Seeded trainer_appointment_letter must exist');

    // System trainer_appointment_letter cannot be deleted or deactivated
    await request(app)
      .delete(`/api/admin/letter-templates/${trainerTpl.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(400);

    await request(app)
      .post(`/api/admin/letter-templates/${trainerTpl.id}/deactivate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(400);

    // Admin creates a custom unused template
    const customCode = `show_cause_${tag.toLowerCase()}`;
    const createRes = await request(app)
      .post('/api/admin/letter-templates')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: `Show Cause Notice ${tag}`,
        code: customCode,
        description: 'Custom show cause inquiry notice',
        category: 'employee',
        reference_prefix: 'JPHRC/SCN',
        subject_template: 'Show Cause Notice - {{incident_id}}',
        salutation_template: '{{salutation}}',
        body_template: 'Dear {{employee_name}} ({{employee_id}}), explain incident {{incident_id}} dated {{incident_date}}.',
        mapped_outcomes: ['Disciplinary Committee'],
        requires_penalty: false
      })
      .expect(201);

    const createdId = createRes.body.template.id;
    createdTemplateIds.push(createdId);
    assert.equal(createRes.body.template.code, customCode);

    // Duplicate code returns 409
    await request(app)
      .post('/api/admin/letter-templates')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Duplicate Code Test',
        code: customCode,
        subject_template: 'Dup',
        body_template: 'Dup body'
      })
      .expect(409);

    // Deactivate & restore unused template cleanly
    const deactRes = await request(app)
      .post(`/api/admin/letter-templates/${createdId}/deactivate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    assert.equal(deactRes.body.template.is_active, false);

    const restoreRes = await request(app)
      .post(`/api/admin/letter-templates/${createdId}/restore`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    assert.equal(restoreRes.body.template.is_active, true);

    // Unused template permanently deletes cleanly
    const delRes = await request(app)
      .delete(`/api/admin/letter-templates/${createdId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    assert.equal(delRes.body.action, 'deleted');
  });

  test('#2: Live placeholder interpolation + strict immutability of already-drafted/issued letters on template edit, deactivation, or hard delete', async () => {
    // 1. Create custom penalty template with placeholders
    const tplCode = `custom_pen_${tag.toLowerCase()}`;
    const tplNameV1 = `Custom Penalty Directive ${tag}`;
    const createTplRes = await request(app)
      .post('/api/admin/letter-templates')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: tplNameV1,
        code: tplCode,
        description: 'Custom penalty directive for immutability verification',
        category: 'employee',
        reference_prefix: 'JPHRC/PEN',
        subject_template: 'Original Penalty Subject - {{incident_id}}',
        salutation_template: '{{salutation}}',
        body_template:
          'ORIGINAL V1 BODY: Employee {{employee_name}} ({{employee_id}}) — {{designation}} in {{department}}.\n\nIncident {{incident_id}} ({{incident_category}}) penalty {{penalty_amount}} ({{penalty_amount_words}}).',
        mapped_outcomes: ['Financial Penalty'],
        requires_penalty: true
      })
      .expect(201);
    const tplId = createTplRes.body.template.id;
    createdTemplateIds.push(tplId);

    // 2. Seed an incident ready for letter generation with responsible employee
    const seq = Math.floor(400000 + Math.random() * 500000);
    const refId = `JPHRC/IMS/2026/${seq}`;
    const incRes = await query(
      `INSERT INTO incidents (
         reference_id, year, seq_number, reporter_id, incident_date, incident_time,
         main_location_id, occurred_to, severity, incident_category, incident_type,
         description, status, proposed_outcome, management_decision, penalty_amount
       ) VALUES ($1, 2026, $2, $3, CURRENT_DATE, '10:00', $4, 'Patient', 'Major', 'Medication Related', 'Dosage Error', 'Immutability test incident', 'pending_letter_generation', '["Financial Penalty"]', 'AGREE', 1500)
       RETURNING id`,
      [refId, seq, imcLeadUser.id, mainLocationId]
    );
    const incId = incRes.rows[0].id;
    createdIncidentIds.push(incId);

    await query(
      `INSERT INTO incident_responsible_employees (incident_id, employee_id, assigned_by, outcomes, penalty_amount)
       VALUES ($1, $2, $3, ARRAY['Financial Penalty']::text[], 1500)`,
      [incId, empUser.id, imcLeadUser.id]
    );

    // 3. Fetch letter defaults for custom template -> verifies token hydration & custom ref prefix
    const defRes = await request(app)
      .get(`/api/incidents/${incId}/letters/defaults`)
      .query({ employeeId: empUser.employee_id, templateType: tplCode, penaltyAmount: 1500 })
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .expect(200);

    assert.equal(defRes.body.templateType, tplCode);
    assert.equal(defRes.body.templateId, tplId);
    assert.equal(defRes.body.requiresPenalty, true);
    assert.ok(defRes.body.referenceNumber.startsWith('JPHRC/PEN/'), `Expected JPHRC/PEN/ prefix, got ${defRes.body.referenceNumber}`);
    assert.equal(defRes.body.subject, `Original Penalty Subject - ${refId}`);
    assert.ok(defRes.body.bodyText.includes(`ORIGINAL V1 BODY: Employee ${empUser.full_name} (${empUser.employee_id})`));
    assert.ok(defRes.body.bodyText.includes('₹1,500/-'));

    // 4. Save draft, submit to management, and approve/dispatch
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
        templateType: tplCode,
        referenceNumber: defRes.body.referenceNumber,
        letterDate: defRes.body.letterDate,
        subject: defRes.body.subject,
        salutation: defRes.body.salutation,
        bodyText: defRes.body.bodyText,
        penaltyAmount: 1500,
        penaltyAmountWords: defRes.body.penaltyAmountWords,
        ccRecipients: []
      })
      .expect(200);
    const issuedLetterId = draftRes.body.letter.id;
    assert.equal(draftRes.body.letter.template_id, tplId);
    assert.equal(draftRes.body.letter.template_name_snapshot, tplNameV1);

    await request(app)
      .post(`/api/incidents/${incId}/letters/submit-to-management`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .expect(200);

    await request(app)
      .post(`/api/incidents/${incId}/letters/management-decision`)
      .set('Authorization', `Bearer ${mgmtToken}`)
      .send({ action: 'APPROVE', decision: 'approve' })
      .expect(200);

    // 5. Admin edits the template completely (new name, subject, and body)
    await request(app)
      .put(`/api/admin/letter-templates/${tplId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: `Renamed V2 Directive ${tag}`,
        category: 'employee',
        reference_prefix: 'JPHRC/V2',
        subject_template: 'NEW V2 SUBJECT',
        salutation_template: 'Respected Staff,',
        body_template: 'COMPLETELY REWRITTEN V2 WORDING for {{employee_name}}.',
        mapped_outcomes: ['Financial Penalty'],
        requires_penalty: true
      })
      .expect(200);

    // Previously issued letter MUST retain exact V1 subject, V1 body, and V1 template_name snapshot!
    const afterEditLetters = await request(app)
      .get(`/api/incidents/${incId}/letters`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .expect(200);
    const historicalLetter = afterEditLetters.body.find((l) => l.id === issuedLetterId);
    assert.ok(historicalLetter);
    assert.equal(historicalLetter.subject, `Original Penalty Subject - ${refId}`);
    assert.ok(historicalLetter.body_text.includes('ORIGINAL V1 BODY'));
    assert.ok(!historicalLetter.body_text.includes('REWRITTEN V2'));
    assert.equal(historicalLetter.template_name, tplNameV1, 'Historical template_name_snapshot must never mutate');

    // Verify rendered PDF HTML preserves interpolated penalty prose without rendering any crimson penalty callout box
    const renderedHtml = buildLetterHtml({
      letter: historicalLetter,
      incident: { reference_id: refId },
      approvers: { draftedByName: 'IMC Lead', approvedByName: 'Executive Management' },
      qrCodeDataUrl: '',
      isDraft: false
    });
    assert.ok(renderedHtml.includes('₹1,500/-'), 'Rendered letter HTML must include interpolated penalty prose');
    assert.ok(!renderedHtml.includes('penalty-box'), 'Rendered letter HTML must not include .penalty-box');
    assert.ok(!renderedHtml.includes('Monetary Penalty Ordered'), 'Rendered letter HTML must not include Monetary Penalty Ordered callout');
    assert.ok(!renderedHtml.includes('Recovery shall be processed through Accounts / Payroll'), 'Rendered letter HTML must not include removed Accounts/Payroll boilerplate');

    // New defaults request picks up the V2 wording cleanly
    const defV2Res = await request(app)
      .get(`/api/incidents/${incId}/letters/defaults`)
      .query({ employeeId: empUser.employee_id, templateType: tplCode, penaltyAmount: 1500 })
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .expect(200);
    assert.equal(defV2Res.body.subject, 'NEW V2 SUBJECT');
    assert.ok(defV2Res.body.bodyText.includes('COMPLETELY REWRITTEN V2 WORDING'));

    // 6. Smart Remove on referenced template deactivates it instead of breaking historical records
    const smartDelRes = await request(app)
      .delete(`/api/admin/letter-templates/${tplId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    assert.equal(smartDelRes.body.action, 'deactivated');

    // Active templates list no longer includes deactivated template
    const activeAfterDeact = await request(app)
      .get('/api/letter-templates/active')
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .expect(200);
    assert.ok(!activeAfterDeact.body.templates.some((t) => t.id === tplId));

    // 7. Even if template row is hard-deleted in DB, ON DELETE SET NULL keeps historical letter & PDF 100% intact
    await query('DELETE FROM letter_templates WHERE id = $1', [tplId]);

    const afterHardDeleteLetters = await request(app)
      .get(`/api/incidents/${incId}/letters`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .expect(200);
    const intactLetter = afterHardDeleteLetters.body.find((l) => l.id === issuedLetterId);
    assert.ok(intactLetter, 'Issued letter must still exist after hard template deletion');
    assert.equal(intactLetter.template_id, null, 'FK ON DELETE SET NULL should null out template_id safely');
    assert.equal(intactLetter.template_name, tplNameV1, 'Snapshot name preserved even after template deletion');
    assert.ok(intactLetter.body_text.includes('ORIGINAL V1 BODY'));

    const pdfRes = await request(app)
      .get(`/api/incidents/${incId}/letters/${issuedLetterId}/pdf`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .expect(200);
    assert.ok(pdfRes.headers['content-type'].includes('application/pdf'));
  });

  test('#3: Dynamic Trainer Appointment Letter template edits apply to new trainer assignments without altering past ones', async () => {
    const origRes = await query(`SELECT * FROM letter_templates WHERE code = 'trainer_appointment_letter' LIMIT 1`);
    assert.equal(origRes.rows.length, 1);
    const origTpl = origRes.rows[0];

    try {
      // Customize Trainer Appointment Letter template via Admin API
      await request(app)
        .put(`/api/admin/letter-templates/${origTpl.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: origTpl.name,
          description: origTpl.description,
          category: 'trainer',
          reference_prefix: 'JPHRC/TRN',
          subject_template: `Custom Trainer Directive [${tag}] - {{incident_id}}`,
          salutation_template: '{{salutation}}',
          body_template: `CUSTOM TRAINER BODY [${tag}] for {{employee_name}}.\nTopic: {{training_topic}}\nTarget: {{target_date}}\n{{trainee_list}}\n{{training_instructions}}`,
          sort_order: origTpl.sort_order
        })
        .expect(200);

      // Seed an incident awaiting trainer assignment
      const seq = Math.floor(500000 + Math.random() * 400000);
      const refId = `JPHRC/IMS/2026/${seq}`;
      const incRes = await query(
        `INSERT INTO incidents (
           reference_id, year, seq_number, reporter_id, incident_date, incident_time,
           main_location_id, occurred_to, severity, incident_category, incident_type,
           description, status, proposed_outcome, management_decision, needs_training
         ) VALUES ($1, 2026, $2, $3, CURRENT_DATE, '11:00', $4, 'Patient', 'Minor', 'Medication Related', 'SOP Refresh', 'Trainer template test', 'pending_trainer_assignment', '["Counselling / Education / Training"]', 'AGREE', TRUE)
         RETURNING id`,
        [refId, seq, imcLeadUser.id, mainLocationId]
      );
      const incId = incRes.rows[0].id;
      createdIncidentIds.push(incId);

      await query(
        `INSERT INTO incident_responsible_employees (incident_id, employee_id, assigned_by, outcomes, needs_training)
         VALUES ($1, $2, $3, ARRAY['Counselling / Education / Training']::text[], TRUE)`,
        [incId, empUser.id, imcLeadUser.id]
      );

      // Assign Trainer -> generates dispatched appointment letter using live DB template
      await request(app)
        .post(`/api/incidents/${incId}/trainers/assign`)
        .set('Authorization', `Bearer ${imcLeadToken}`)
        .send({
          trainerId: trainerUser.id,
          trainingTopic: 'Five Rights Medication Audit',
          trainingInstructions: 'Verify checklist sign-off',
          targetDate: '2026-12-15',
          traineeIds: [empUser.id]
        })
        .expect(200);

      const letterCheck = await query(
        `SELECT subject, body_text, template_id, template_name_snapshot
         FROM incident_letters
         WHERE incident_id = $1 AND template_type = 'trainer_appointment_letter'`,
        [incId]
      );
      assert.equal(letterCheck.rows.length, 1);
      assert.equal(letterCheck.rows[0].subject, `Custom Trainer Directive [${tag}] - ${refId}`);
      assert.ok(letterCheck.rows[0].body_text.includes(`CUSTOM TRAINER BODY [${tag}] for ${trainerUser.full_name}`));
      assert.ok(letterCheck.rows[0].body_text.includes('Topic: Five Rights Medication Audit'));
      assert.ok(letterCheck.rows[0].body_text.includes(empUser.full_name));
      assert.equal(letterCheck.rows[0].template_id, origTpl.id);
    } finally {
      // Restore original seeded trainer_appointment_letter wording cleanly
      await query(
        `UPDATE letter_templates
         SET name = $1, description = $2, reference_prefix = $3,
             subject_template = $4, salutation_template = $5, body_template = $6,
             updated_at = NOW()
         WHERE id = $7`,
        [
          origTpl.name,
          origTpl.description,
          origTpl.reference_prefix,
          origTpl.subject_template,
          origTpl.salutation_template,
          origTpl.body_template,
          origTpl.id
        ]
      );
    }
  });
});
