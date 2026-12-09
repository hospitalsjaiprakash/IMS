const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const request = require('supertest');

process.env.NODE_ENV = 'test';
process.env.EMAIL_SAFE_MODE = 'mock';

const { app } = require('../index');
const { query, pool } = require('../config/database');
const { processImcMeetingReminders, processFollowupReminders } = require('../services/cronService');
const { getActiveImcConvenorRecipients, getIstDateString, addDaysToIsoDate } = require('../utils/imcRecipients');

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

const VALID_PDF_BUFFER = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'ascii');

describe('Features 1, 2 & 3: IMC Meetings, Convenor-Only Notifications, and Follow-Up Deadlines/Reminders', () => {
  const tag = `f123_${Date.now().toString(36)}`;
  const createdUserIds = [];
  const createdMasterIds = [];
  const createdIncidentIds = [];
  const createdMeetingIds = [];
  const createdCategoryIds = [];

  let mainLocationId;
  let testCat;
  let savedConfigSnapshot = {};

  let adminUser;
  let imcLeadUser;
  let imcMemberUser;
  let mgmtUser;
  let reporterUser;
  let reviewerUser;
  let recipientUser;
  let trainerUser;

  let adminToken;
  let imcLeadToken;
  let imcMemberToken;
  let mgmtToken;
  let reporterToken;
  let reviewerToken;
  let recipientToken;
  let trainerToken;

  async function createStaffUser(suffix, role, opts = {}) {
    const empCode = `${tag}_${suffix}`.toUpperCase().slice(0, 30);
    const email = `${tag}_${suffix}@test.jphrc.local`;
    const dept = opts.department || 'QUALITY CONTROL';
    const desig = opts.designation || 'Staff Nurse';
    const fullName = opts.fullName || `F123 ${suffix}`;

    const mRes = await query(
      `INSERT INTO master_employees (employee_id, name, department, designation, email, phone, status)
       VALUES ($1, $2, $3, $4, $5, '9999933333', 'active')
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
    const cfgRes = await query(
      `SELECT key, value FROM system_config WHERE key IN ('followup_escalation_grace_days', 'management_office_emails', 'email_notifications_enabled')`
    );
    for (const r of cfgRes.rows) {
      savedConfigSnapshot[r.key] = r.value;
    }

    const locRes = await query('SELECT id FROM main_locations ORDER BY id ASC LIMIT 1');
    mainLocationId = locRes.rows[0].id;

    adminUser = await createStaffUser('adm', 'system_admin', { isSystemAdmin: true });
    imcLeadUser = await createStaffUser('lead', 'imc', { isImcLead: true, isImcMember: true });
    imcMemberUser = await createStaffUser('imcm', 'imc', { isImcMember: true });
    mgmtUser = await createStaffUser('mgmt', 'head_management', { isManagementMember: true });
    reporterUser = await createStaffUser('rep', 'employee');
    reviewerUser = await createStaffUser('rev', 'employee');
    recipientUser = await createStaffUser('recip', 'employee');
    trainerUser = await createStaffUser('trn', 'employee');

    adminToken = signTestJwt(adminUser);
    imcLeadToken = signTestJwt(imcLeadUser);
    imcMemberToken = signTestJwt(imcMemberUser);
    mgmtToken = signTestJwt(mgmtUser);
    reporterToken = signTestJwt(reporterUser);
    reviewerToken = signTestJwt(reviewerUser);
    recipientToken = signTestJwt(recipientUser);
    trainerToken = signTestJwt(trainerUser);

    const catRes = await query(
      `INSERT INTO incident_categories (name, is_active) VALUES ($1, TRUE) RETURNING *`,
      [`F123 Test Category ${tag}`]
    );
    testCat = catRes.rows[0];
    createdCategoryIds.push(testCat.id);
    await query(
      `INSERT INTO incident_category_types (category_id, name, sort_order) VALUES ($1, 'Others', 999)`,
      [testCat.id]
    );
    await query(
      `INSERT INTO category_feedback_assignees (category_id, user_id, is_active) VALUES ($1, $2, TRUE)`,
      [testCat.id, reviewerUser.id]
    );
  });

  after(async () => {
    for (const [k, v] of Object.entries(savedConfigSnapshot)) {
      await query(
        `INSERT INTO system_config (key, value, updated_by, updated_at) VALUES ($1, $2, NULL, NOW())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = NULL, updated_at = NOW()`,
        [k, v]
      ).catch(() => {});
    }
    await query(
      `UPDATE system_config SET updated_by = NULL WHERE updated_by = ANY($1::uuid[])`,
      [createdUserIds]
    ).catch(() => {});
    for (const mid of createdMeetingIds) {
      await query('DELETE FROM attachments WHERE meeting_id = $1', [mid]).catch(() => {});
      await query('DELETE FROM imc_meetings WHERE id = $1', [mid]).catch(() => {});
    }
    for (const id of createdIncidentIds) {
      await query('DELETE FROM notifications WHERE incident_id = $1', [id]).catch(() => {});
      await query('DELETE FROM audit_logs WHERE incident_id = $1', [id]).catch(() => {});
      await query('DELETE FROM incident_events WHERE incident_id = $1', [id]).catch(() => {});
      await query('DELETE FROM incident_trainers WHERE incident_id = $1', [id]).catch(() => {});
      await query('DELETE FROM incident_letter_versions WHERE incident_id = $1', [id]).catch(() => {});
      await query('DELETE FROM incident_letters WHERE incident_id = $1', [id]).catch(() => {});
      await query('DELETE FROM attachments WHERE incident_id = $1', [id]).catch(() => {});
      await query('DELETE FROM incident_responsible_employees WHERE incident_id = $1', [id]).catch(() => {});
      await query('DELETE FROM feedbacks WHERE incident_id = $1', [id]).catch(() => {});
      await query('DELETE FROM incident_category_links WHERE incident_id = $1', [id]).catch(() => {});
      await query('DELETE FROM incidents WHERE id = $1', [id]).catch(() => {});
    }
    for (const cid of createdCategoryIds) {
      await query('DELETE FROM category_feedback_assignees WHERE category_id = $1', [cid]).catch(() => {});
      await query('DELETE FROM incident_category_types WHERE category_id = $1', [cid]).catch(() => {});
      await query('DELETE FROM incident_categories WHERE id = $1', [cid]).catch(() => {});
    }
    for (const uid of createdUserIds) {
      await query('DELETE FROM notifications WHERE user_id = $1', [uid]).catch(() => {});
      await query('DELETE FROM communication_logs WHERE user_id = $1', [uid]).catch(() => {});
      await query('DELETE FROM audit_logs WHERE user_id = $1', [uid]).catch(() => {});
      await query('DELETE FROM users WHERE id = $1', [uid]).catch(() => {});
    }
    await query(`DELETE FROM communication_logs WHERE recipient_contact = $1`, [`mgmt_office_${tag}@test.jphrc.local`]).catch(() => {});
    for (const mid of createdMasterIds) {
      await query('DELETE FROM master_employees WHERE id = $1', [mid]).catch(() => {});
    }
    await pool.end();
  });

  test('F2.3 A: getActiveImcConvenorRecipients falls back to active System Admins when zero Convenors exist', async () => {
    let callIdx = 0;
    const fakeQuery = async (sql) => {
      callIdx += 1;
      if (sql.includes('is_imc_lead = TRUE')) return { rows: [] };
      if (sql.includes('is_system_admin = TRUE')) {
        return { rows: [{ id: adminUser.id, email: adminUser.email, full_name: adminUser.full_name }] };
      }
      return { rows: [] };
    };
    const res = await getActiveImcConvenorRecipients(fakeQuery);
    assert.equal(res.isFallbackToAdmin, true);
    assert.equal(res.recipients.length, 1);
    assert.equal(res.recipients[0].id, adminUser.id);
    assert.ok(callIdx >= 2);
  });

  test('F1 (General IMC Meetings) & F2 (Convenor-Only Intake/Workflow): Regular IMC Member stays silent on incident flow until General Meeting scheduled; meetings enforce Convenor-only writes, privileged reads, IMC/MTG numbering, overlaps, edit vs reschedule, silent completion + editable/removable minutes, cancel & 1-day reminder', async () => {
    const todayIst = getIstDateString();
    const tomorrowIst = addDaysToIsoDate(todayIst, 1);
    const dayAfterIst = addDaysToIsoDate(todayIst, 2);
    const yesterdayIst = addDaysToIsoDate(todayIst, -1);

    // 1. Create incident -> Reporter + Reviewer + IMC Convenor notified; regular IMC Member NOT notified!
    const createRes = await request(app)
      .post('/api/incidents')
      .set('Authorization', `Bearer ${reporterToken}`)
      .send({
        incidentDate: todayIst,
        incidentTime: '09:30',
        mainLocationId,
        subLocationText: 'Ward 2',
        occurredTo: 'Process Flow',
        incidentCategories: [testCat.name],
        categoryTypeMap: { [testCat.name]: 'Others' },
        description: `F1/F2 intake and general meeting test ${tag}`
      })
      .expect(201);

    const incId = createRes.body.incident.id;
    createdIncidentIds.push(incId);

    const intakeNotifs = await query(
      `SELECT user_id, title FROM notifications WHERE incident_id = $1`,
      [incId]
    );
    const notifiedUserIds = new Set(intakeNotifs.rows.map((r) => r.user_id));
    assert.equal(notifiedUserIds.has(reporterUser.id), true, 'Reporter must receive intake receipt');
    assert.equal(notifiedUserIds.has(reviewerUser.id), true, 'Mapped Category Reviewer must receive intake alert');
    assert.equal(notifiedUserIds.has(imcLeadUser.id), true, 'IMC Lead / Convenor must receive intake alert');
    assert.equal(notifiedUserIds.has(imcMemberUser.id), false, 'Regular IMC Member must NOT receive intake alert');

    // 2. Reviewer submits feedback -> Convenor notified, regular IMC Member STILL has zero notifications
    await request(app)
      .post(`/api/incidents/${incId}/hod-feedback`)
      .set('Authorization', `Bearer ${reviewerToken}`)
      .send({ feedbackText: `Department feedback ${tag}` })
      .expect(200);

    const afterFbMemberNotifs = await query(
      `SELECT id FROM notifications WHERE incident_id = $1 AND user_id = $2`,
      [incId, imcMemberUser.id]
    );
    assert.equal(afterFbMemberNotifs.rows.length, 0, 'Regular IMC Member must remain silent after dept feedback');

    // 3. Priority Escalation notifies Management & Convenors, NOT regular IMC Member (F2.2 A)
    await request(app)
      .post(`/api/incidents/${incId}/escalate-priority`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .expect(200);

    const afterEscMemberNotifs = await query(
      `SELECT id FROM notifications WHERE incident_id = $1 AND user_id = $2`,
      [incId, imcMemberUser.id]
    );
    assert.equal(afterEscMemberNotifs.rows.length, 0, 'Regular IMC Member must remain silent on priority escalation');

    // 4. Privileged read vs Employee block on /api/imc-meetings
    await request(app)
      .get('/api/imc-meetings')
      .set('Authorization', `Bearer ${reporterToken}`)
      .expect(403);

    await request(app)
      .get('/api/imc-meetings/upcoming')
      .set('Authorization', `Bearer ${reporterToken}`)
      .expect(403);

    await request(app)
      .get('/api/imc-meetings')
      .set('Authorization', `Bearer ${mgmtToken}`)
      .expect(200);

    await request(app)
      .get('/api/imc-meetings')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    // 5. Strict Convenor-only write enforcement: Admin, Management, Regular IMC Member & Employee rejected with 403
    for (const token of [adminToken, mgmtToken, imcMemberToken, reporterToken]) {
      await request(app)
        .post('/api/imc-meetings')
        .set('Authorization', `Bearer ${token}`)
        .send({
          title: 'Unauthorized attempt',
          meetingDate: tomorrowIst,
          startTime: '11:00',
          venue: 'Board Room',
          agenda: 'Blocked'
        })
        .expect(403);
    }

    // 6. Validation: missing title, past date, and endTime <= startTime rejected (400)
    await request(app)
      .post('/api/imc-meetings')
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({ title: '', meetingDate: tomorrowIst, startTime: '11:00', venue: 'Board Room', agenda: 'No title' })
      .expect(400);

    await request(app)
      .post('/api/imc-meetings')
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({ title: 'Past meeting', meetingDate: yesterdayIst, startTime: '11:00', venue: 'Board Room', agenda: 'Past' })
      .expect(400);

    await request(app)
      .post('/api/imc-meetings')
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({ title: 'Bad end time', meetingDate: tomorrowIst, startTime: '11:00', endTime: '10:30', venue: 'Board Room', agenda: 'Bad time' })
      .expect(400);

    // 7. Convenor schedules General Meeting #1 -> IMC/MTG/YYYY/NNN auto-assigned & Regular IMC Member notified!
    const sched1 = await request(app)
      .post('/api/imc-meetings')
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({
        title: `Monthly IMC Quality Review ${tag}`,
        meetingDate: dayAfterIst,
        startTime: '10:30',
        endTime: '11:30',
        venue: 'Board Room 3F',
        agenda: `Initial committee agenda ${tag}`
      })
      .expect(201);

    const mtg1Id = sched1.body.meeting.id;
    createdMeetingIds.push(mtg1Id);
    assert.match(sched1.body.meeting.meeting_ref, /^IMC\/MTG\/\d{4}\/\d{3,}$/);
    assert.equal(sched1.body.meeting.status, 'scheduled');

    const memberMeetingNotif1 = await query(
      `SELECT id, incident_id, title FROM notifications WHERE incident_id IS NULL AND user_id = $1 AND type = 'imc_meeting'`,
      [imcMemberUser.id]
    );
    assert.equal(memberMeetingNotif1.rows.length, 1, 'Regular IMC Member must receive standalone imc_meeting notification');

    // 8. Schedule General Meeting #2 overlapping same date/time -> allowed with non-blocking overlappingMeetings notice
    const sched2 = await request(app)
      .post('/api/imc-meetings')
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({
        title: `Emergency Safety Brief ${tag}`,
        meetingDate: dayAfterIst,
        startTime: '11:00',
        endTime: '12:00',
        venue: 'Seminar Hall',
        agenda: `Overlap check ${tag}`
      })
      .expect(201);
    const mtg2Id = sched2.body.meeting.id;
    createdMeetingIds.push(mtg2Id);
    assert.ok(
      Array.isArray(sched2.body.overlappingMeetings) &&
      sched2.body.overlappingMeetings.some((o) => o.id === mtg1Id),
      'Overlapping active meeting must be flagged as non-blocking warning'
    );

    // 9. Edit ONLY Title/Agenda on Meeting #1 -> keeps status 'scheduled', scheduleChanged=false, still notifies IMC members
    const editTitleRes = await request(app)
      .put(`/api/imc-meetings/${mtg1Id}`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({
        title: `Monthly IMC Quality Review (Revised) ${tag}`,
        meetingDate: dayAfterIst,
        startTime: '10:30',
        endTime: '11:30',
        venue: 'Board Room 3F',
        agenda: `Updated agenda items ${tag}`
      })
      .expect(200);
    assert.equal(editTitleRes.body.scheduleChanged, false);
    assert.equal(editTitleRes.body.meeting.status, 'scheduled');

    // 10. Reschedule Date/Time/Venue on Meeting #1 to tomorrow -> status becomes 'rescheduled', resets 1-day reminder
    const reschedRes = await request(app)
      .put(`/api/imc-meetings/${mtg1Id}`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({
        title: `Monthly IMC Quality Review (Revised) ${tag}`,
        meetingDate: tomorrowIst,
        startTime: '14:00',
        endTime: '15:00',
        venue: 'Conference Hall B',
        agenda: `Updated agenda items ${tag}`,
        reason: 'Room conflict'
      })
      .expect(200);
    assert.equal(reschedRes.body.scheduleChanged, true);
    assert.equal(reschedRes.body.meeting.status, 'rescheduled');

    // Upcoming meetings endpoint lists Meeting #1
    const upcomingRes = await request(app)
      .get('/api/imc-meetings/upcoming')
      .set('Authorization', `Bearer ${imcMemberToken}`)
      .expect(200);
    assert.ok(upcomingRes.body.some((m) => m.id === mtg1Id && m.status === 'rescheduled'));

    // Run 1-day-before 08:00 AM reminder cron (fires once, idempotent on 2nd run)
    const rem1Run = await processImcMeetingReminders();
    assert.ok(rem1Run.remindedCount >= 1);
    const mtg1AfterRem = await query('SELECT reminder_1d_sent_at FROM imc_meetings WHERE id = $1', [mtg1Id]);
    assert.ok(mtg1AfterRem.rows[0].reminder_1d_sent_at);

    // Count notifications for Regular IMC Member right before completion
    const notifCountBeforeCompleteRes = await query(
      `SELECT COUNT(*)::int AS cnt FROM notifications WHERE user_id = $1 AND type = 'imc_meeting'`,
      [imcMemberUser.id]
    );
    const notifCountBeforeComplete = notifCountBeforeCompleteRes.rows[0].cnt;

    // 11. Complete Meeting #1 with notes & 1 PDF file -> ZERO new notification sent
    const compRes = await request(app)
      .post(`/api/imc-meetings/${mtg1Id}/complete`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .field('meetingNotes', `Confidential committee minutes ${tag}`)
      .attach('attachments', VALID_PDF_BUFFER, { filename: 'minutes_1.pdf', contentType: 'application/pdf' })
      .expect(200);
    assert.equal(compRes.body.meeting.status, 'completed');
    assert.equal(compRes.body.meeting.attachments.length, 1);

    // 12. Post-completion minutes update: edit notes & add a 2nd minutes PDF (still ZERO new notification!)
    const updMinRes = await request(app)
      .put(`/api/imc-meetings/${mtg1Id}/minutes`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .field('meetingNotes', `Updated signed committee minutes ${tag}`)
      .attach('attachments', VALID_PDF_BUFFER, { filename: 'minutes_2.pdf', contentType: 'application/pdf' })
      .expect(200);
    assert.equal(updMinRes.body.meeting.attachments.length, 2);

    // Enforces 5-file cap (2 existing + 4 new = 6 -> 400)
    await request(app)
      .put(`/api/imc-meetings/${mtg1Id}/minutes`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .attach('attachments', VALID_PDF_BUFFER, { filename: 'extra1.pdf', contentType: 'application/pdf' })
      .attach('attachments', VALID_PDF_BUFFER, { filename: 'extra2.pdf', contentType: 'application/pdf' })
      .attach('attachments', VALID_PDF_BUFFER, { filename: 'extra3.pdf', contentType: 'application/pdf' })
      .attach('attachments', VALID_PDF_BUFFER, { filename: 'extra4.pdf', contentType: 'application/pdf' })
      .expect(400);

    // Remove mistaken minutes file: Admin blocked (403), Convenor succeeds (200)
    const attToDelete = updMinRes.body.meeting.attachments[1];
    const remainingAtt = updMinRes.body.meeting.attachments[0];

    await request(app)
      .delete(`/api/imc-meetings/${mtg1Id}/minutes/${attToDelete.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(403);

    const delAttRes = await request(app)
      .delete(`/api/imc-meetings/${mtg1Id}/minutes/${attToDelete.id}`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .expect(200);
    assert.equal(delAttRes.body.meeting.attachments.length, 1);

    // Verify ZERO notifications were sent during completion, minutes update, or file removal
    const notifCountAfterMinutesRes = await query(
      `SELECT COUNT(*)::int AS cnt FROM notifications WHERE user_id = $1 AND type = 'imc_meeting'`,
      [imcMemberUser.id]
    );
    assert.equal(
      notifCountAfterMinutesRes.rows[0].cnt,
      notifCountBeforeComplete,
      'Completing a meeting or editing/uploading/removing minutes must NOT send any notifications'
    );

    // Completed meeting cannot be cancelled
    await request(app)
      .post(`/api/imc-meetings/${mtg1Id}/cancel`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({ reason: 'Too late' })
      .expect(400);

    // 13. Cancel Meeting #2 (mandatory reason; notifies IMC members)
    await request(app)
      .post(`/api/imc-meetings/${mtg2Id}/cancel`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({ reason: '' })
      .expect(400);

    await request(app)
      .post(`/api/imc-meetings/${mtg2Id}/cancel`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({ reason: 'Merged with monthly review' })
      .expect(200);

    const notifCountAfterCancelRes = await query(
      `SELECT COUNT(*)::int AS cnt FROM notifications WHERE user_id = $1 AND type = 'imc_meeting'`,
      [imcMemberUser.id]
    );
    assert.equal(
      notifCountAfterCancelRes.rows[0].cnt,
      notifCountBeforeComplete + 1,
      'Cancelling a meeting must notify active IMC members'
    );

    // 14. Privacy check: Reporter blocked (403) from downloading standalone meeting minutes; Admin Attachments lists it
    await request(app)
      .get(`/api/attachments/${remainingAtt.id}/download`)
      .set('Authorization', `Bearer ${reporterToken}`)
      .expect(403);

    const adminAttList = await request(app)
      .get('/api/admin/attachments')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    assert.ok(
      adminAttList.body.some((a) => a.id === remainingAtt.id && a.reference_id === sched1.body.meeting.meeting_ref),
      'Admin Attachments registry must include standalone meeting minutes under meeting_ref'
    );
  });

  test('F3 (Formal Letters & Trainer Follow-Up): Mandatory days, Lockdown-safe employee-only submission, Convenor-only deadline modify & timer reset, 08:00 AM R1/R2 Management Office Email ONLY, rework fresh days & Management closure', async () => {
    const todayIst = getIstDateString();
    const mgmtOfficeEmail = `mgmt_office_${tag}@test.jphrc.local`;

    // 1. Configure System Settings (validation rejects bad email; accepts valid comma list & grace days)
    await request(app)
      .put('/api/admin/config')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ management_office_emails: 'not-an-email' })
      .expect(400);

    await request(app)
      .put('/api/admin/config')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        followup_escalation_grace_days: '2',
        management_office_emails: mgmtOfficeEmail,
        email_notifications_enabled: 'true'
      })
      .expect(200);

    // 2. Create incident -> Reviewer feedback -> IMC assessment -> Management orders Letter + Training (Dual Track)
    const createRes = await request(app)
      .post('/api/incidents')
      .set('Authorization', `Bearer ${reporterToken}`)
      .send({
        incidentDate: todayIst,
        incidentTime: '10:00',
        mainLocationId,
        subLocationText: 'ICU',
        occurredTo: 'Hospital Employee',
        incidentCategories: [testCat.name],
        categoryTypeMap: { [testCat.name]: 'Others' },
        description: `F3 follow-up test ${tag}`
      })
      .expect(201);
    const incId = createRes.body.incident.id;
    createdIncidentIds.push(incId);

    await request(app)
      .post(`/api/incidents/${incId}/hod-feedback`)
      .set('Authorization', `Bearer ${reviewerToken}`)
      .send({ feedbackText: `Dept review ${tag}` })
      .expect(200);

    await request(app)
      .post(`/api/incidents/${incId}/imc-feedback`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({
        feedbackText: `IMC review ${tag}`,
        forwardToMd: true,
        severity: 'Major',
        proposedOutcome: 'Issue a Warning Letter, Counselling / Education / Training',
        responsibleEmployees: JSON.stringify([
          {
            employee_id: recipientUser.id,
            full_name: recipientUser.full_name,
            outcomes: ['Issue a Warning Letter', 'Counselling / Education / Training'],
            needs_training: true
          }
        ])
      })
      .expect(200);

    await request(app)
      .post(`/api/incidents/${incId}/management-action`)
      .set('Authorization', `Bearer ${mgmtToken}`)
      .send({
        decision: 'AGREE',
        notes: `Mgmt approval ${tag}`,
        responsibleEmployees: JSON.stringify([
          {
            employee_id: recipientUser.id,
            full_name: recipientUser.full_name,
            outcomes: ['Issue a Warning Letter', 'Counselling / Education / Training'],
            needs_training: true
          }
        ])
      })
      .expect(200);

    // 3. IMC drafts Formal Letter with Follow-Up Required = TRUE (rejects invalid days; accepts valid)
    await request(app)
      .post(`/api/incidents/${incId}/letters/draft`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({
        employeeId: recipientUser.id,
        subject: `CONFIDENTIAL SUBJECT ${tag}`,
        bodyContent: `CONFIDENTIAL BODY ${tag}`,
        requiresFollowup: true
      })
      .expect(400);

    const draftRes = await request(app)
      .post(`/api/incidents/${incId}/letters/draft`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({
        employeeId: recipientUser.id,
        subject: `CONFIDENTIAL SUBJECT ${tag}`,
        bodyContent: `CONFIDENTIAL BODY ${tag}`,
        requiresFollowup: true,
        followupAllowedDays: 5,
        followupInstructions: `Upload compliance checklist proof ${tag}`
      })
      .expect(200);
    const letterId = draftRes.body.letter.id;

    // Submit & Approve letters by Management
    await request(app)
      .post(`/api/incidents/${incId}/letters/submit-to-management`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .expect(200);

    const approveRes = await request(app)
      .post(`/api/incidents/${incId}/letters/management-decision`)
      .set('Authorization', `Bearer ${mgmtToken}`)
      .send({ action: 'APPROVE' })
      .expect(200);
    assert.notEqual(approveRes.body.nextStatus, 'closed', 'Incident with follow-up letter must NOT auto-close');

    // 4. Verify Portal Letter Lockdown for primary recipient (F3.4 A): letters=[], PDF=403, myLetterFollowups has safe fields ONLY
    const recipInc = await request(app)
      .get(`/api/incidents/${incId}`)
      .set('Authorization', `Bearer ${recipientToken}`)
      .expect(200);
    assert.deepEqual(recipInc.body.letters, []);
    assert.equal(recipInc.body.myLetterFollowups.length, 1);
    const fuItem = recipInc.body.myLetterFollowups[0];
    assert.equal(fuItem.followup_id, letterId);
    assert.equal(fuItem.followup_allowed_days, 5);
    assert.equal(fuItem.followup_instructions, `Upload compliance checklist proof ${tag}`);
    assert.equal(fuItem.subject, undefined);
    assert.equal(fuItem.reference_number, undefined);
    assert.equal(fuItem.body_text, undefined);
    assert.equal(JSON.stringify(recipInc.body).includes(`CONFIDENTIAL SUBJECT ${tag}`), false);
    assert.equal(JSON.stringify(recipInc.body).includes(`CONFIDENTIAL BODY ${tag}`), false);

    await request(app)
      .get(`/api/incidents/${incId}/letters/${letterId}/pdf`)
      .set('Authorization', `Bearer ${recipientToken}`)
      .expect(403);

    // 5. Strictly employee-only submission (F3.8 C): Convenor & Admin blocked with 403
    await request(app)
      .post(`/api/incidents/${incId}/letters/${letterId}/followup/submit`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .field('responseText', 'Convenor trying on behalf')
      .attach('attachments', VALID_PDF_BUFFER, { filename: 'proof.pdf', contentType: 'application/pdf' })
      .expect(403);

    await request(app)
      .post(`/api/incidents/${incId}/letters/${letterId}/followup/submit`)
      .set('Authorization', `Bearer ${adminToken}`)
      .field('responseText', 'Admin trying on behalf')
      .attach('attachments', VALID_PDF_BUFFER, { filename: 'proof.pdf', contentType: 'application/pdf' })
      .expect(403);

    // 6. Test 08:00 AM Reminder 1 & Reminder 2 Escalation on the Follow-Up Letter (F3.5 A & F3.6 B)
    const twoDaysAgo = addDaysToIsoDate(todayIst, -2);
    await query(
      `UPDATE incident_letters SET followup_due_date = $1::date WHERE id = $2`,
      [twoDaysAgo, letterId]
    );
    const r1Res = await processFollowupReminders();
    assert.ok(r1Res.reminder1Count >= 1);

    const afterR1 = await query(
      `SELECT followup_reminder_1_sent_at, followup_reminder_2_sent_at FROM incident_letters WHERE id = $1`,
      [letterId]
    );
    assert.ok(afterR1.rows[0].followup_reminder_1_sent_at, 'Reminder 1 should be stamped');
    assert.equal(afterR1.rows[0].followup_reminder_2_sent_at, null, 'Reminder 2 must wait for grace days');

    // Backdate Reminder 1 by 3 days (>= graceDays=2) -> Reminder 2 fires to Employee + Management Office email ONLY + Convenor In-App
    await query(
      `UPDATE incident_letters SET followup_reminder_1_sent_at = NOW() - INTERVAL '3 days' WHERE id = $1`,
      [letterId]
    );
    const mgmtNotifsBeforeR2 = await query(
      `SELECT COUNT(*)::int AS cnt FROM notifications WHERE incident_id = $1 AND user_id = $2`,
      [incId, mgmtUser.id]
    );

    const r2Res = await processFollowupReminders();
    assert.ok(r2Res.reminder2Count >= 1);

    const afterR2 = await query(
      `SELECT followup_reminder_2_sent_at FROM incident_letters WHERE id = $1`,
      [letterId]
    );
    assert.ok(afterR2.rows[0].followup_reminder_2_sent_at, 'Reminder 2 should be stamped');

    // Verify Management Office Email was logged in communication_logs AND zero In-App notification sent to Management role users (F3.6 B)
    const mgmtEmailLog = await query(
      `SELECT id FROM communication_logs WHERE recipient_contact = $1 AND type = 'EMAIL'`,
      [mgmtOfficeEmail]
    );
    assert.ok(mgmtEmailLog.rows.length >= 1, 'Management Office email must receive Reminder 2 escalation');

    const mgmtNotifsAfterR2 = await query(
      `SELECT COUNT(*)::int AS cnt FROM notifications WHERE incident_id = $1 AND user_id = $2`,
      [incId, mgmtUser.id]
    );
    assert.equal(
      mgmtNotifsAfterR2.rows[0].cnt,
      mgmtNotifsBeforeR2.rows[0].cnt,
      'F3.6 B: Reminder 2 must NOT send In-App notification to Management role users'
    );

    const convR2Notif = await query(
      `SELECT id FROM notifications WHERE incident_id = $1 AND user_id = $2 AND title LIKE '%Escalated to Management Office%'`,
      [incId, imcLeadUser.id]
    );
    assert.ok(convR2Notif.rows.length >= 1, 'F3.5 A: Convenor must receive In-App alert on Reminder 2');

    // 7. Strictly Convenor-only Modify Days Limit (F3.7 A): Admin rejected (403); Convenor extending resets R1 & R2!
    await request(app)
      .put(`/api/incidents/${incId}/letters/${letterId}/followup/deadline`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ allowedDays: 10, reason: 'Admin attempt' })
      .expect(403);

    await request(app)
      .put(`/api/incidents/${incId}/letters/${letterId}/followup/deadline`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({ allowedDays: 10, reason: 'Employee on medical leave' })
      .expect(200);

    const afterExt = await query(
      `SELECT followup_allowed_days, followup_reminder_1_sent_at, followup_reminder_2_sent_at FROM incident_letters WHERE id = $1`,
      [letterId]
    );
    assert.equal(afterExt.rows[0].followup_allowed_days, 10);
    assert.equal(afterExt.rows[0].followup_reminder_1_sent_at, null, 'Extending overdue deadline must reset Reminder 1');
    assert.equal(afterExt.rows[0].followup_reminder_2_sent_at, null, 'Extending overdue deadline must reset Reminder 2');

    // 8. Trainer Assignment requires mandatory allowedDays (F3.1 A) & Convenor-only deadline modify (F3.7 A)
    await request(app)
      .post(`/api/incidents/${incId}/trainers/assign`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({
        trainerId: trainerUser.id,
        trainingTopic: `Safety Training ${tag}`,
        letterSubject: `Trainer Appt ${tag}`,
        letterBody: `Dear Trainer,\nConduct session.`,
        traineeIds: [recipientUser.id]
      })
      .expect(400);

    const trAssignRes = await request(app)
      .post(`/api/incidents/${incId}/trainers/assign`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({
        trainerId: trainerUser.id,
        trainingTopic: `Safety Training ${tag}`,
        allowedDays: 5,
        letterSubject: `Trainer Appt ${tag}`,
        letterBody: `Dear Trainer,\nConduct session.`,
        traineeIds: [recipientUser.id]
      })
      .expect(200);
    const assignmentId = trAssignRes.body.assignment.id;
    assert.equal(trAssignRes.body.assignment.allowed_days, 5);

    // Strictly Convenor-only modify trainer deadline
    await request(app)
      .put(`/api/incidents/${incId}/trainers/${assignmentId}/deadline`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ allowedDays: 9, reason: 'Admin attempt' })
      .expect(403);

    await request(app)
      .put(`/api/incidents/${incId}/trainers/${assignmentId}/deadline`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({ allowedDays: 9, reason: 'Training hall schedule shift' })
      .expect(200);

    // 9. Trainer submits report -> IMC verifies training -> Dual-track stays open because Follow-Up Letter is still pending!
    await request(app)
      .post(`/api/incidents/${incId}/trainers/submit-report`)
      .set('Authorization', `Bearer ${trainerToken}`)
      .field('assignmentId', assignmentId)
      .field('summary', `Training done ${tag}`)
      .attach('attachments', VALID_PDF_BUFFER, { filename: 'attendance.pdf', contentType: 'application/pdf' })
      .expect(200);

    await request(app)
      .post(`/api/incidents/${incId}/trainers/imc-verify`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({ assignmentId, action: 'VERIFY', reviewNotes: 'Looks good' })
      .expect(200);

    const incAfterTrVerify = await query('SELECT status FROM incidents WHERE id = $1', [incId]);
    assert.equal(
      incAfterTrVerify.rows[0].status,
      'pending_letter_followup',
      'Dual-track incident must wait in pending_letter_followup until formal letter follow-up is also verified'
    );

    // 10. Primary recipient submits follow-up evidence -> IMC requests Rework with fresh 4 days (F3.9 A) -> Employee resubmits -> IMC Verifies -> Management Closes!
    await request(app)
      .post(`/api/incidents/${incId}/letters/${letterId}/followup/submit`)
      .set('Authorization', `Bearer ${recipientToken}`)
      .field('responseText', `Initial compliance proof ${tag}`)
      .attach('attachments', VALID_PDF_BUFFER, { filename: 'followup1.pdf', contentType: 'application/pdf' })
      .expect(200);

    await request(app)
      .post(`/api/incidents/${incId}/letters/${letterId}/followup/verify`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({ action: 'REWORK', reviewNotes: 'Please attach signed supervisor copy', newAllowedDays: 4 })
      .expect(200);

    const afterRework = await query(
      `SELECT followup_status, followup_allowed_days, followup_due_date FROM incident_letters WHERE id = $1`,
      [letterId]
    );
    assert.equal(afterRework.rows[0].followup_status, 'rework_requested');
    assert.equal(afterRework.rows[0].followup_allowed_days, 4);
    assert.equal(
      String(afterRework.rows[0].followup_due_date).slice(0, 10),
      addDaysToIsoDate(todayIst, 4)
    );

    await request(app)
      .post(`/api/incidents/${incId}/letters/${letterId}/followup/submit`)
      .set('Authorization', `Bearer ${recipientToken}`)
      .field('responseText', `Signed compliance proof ${tag}`)
      .attach('attachments', VALID_PDF_BUFFER, { filename: 'followup2.pdf', contentType: 'application/pdf' })
      .expect(200);

    await request(app)
      .post(`/api/incidents/${incId}/letters/${letterId}/followup/verify`)
      .set('Authorization', `Bearer ${imcLeadToken}`)
      .send({ action: 'VERIFY', reviewNotes: 'Verified' })
      .expect(200);

    const incReadyForMgmt = await query('SELECT status FROM incidents WHERE id = $1', [incId]);
    assert.equal(incReadyForMgmt.rows[0].status, 'with_head_management');

    // Executive Management officially closes incident
    await request(app)
      .post(`/api/incidents/${incId}/letters/followup/management-close`)
      .set('Authorization', `Bearer ${mgmtToken}`)
      .send({ closureNotes: 'All actions verified and closed' })
      .expect(200);

    const finalInc = await query('SELECT status FROM incidents WHERE id = $1', [incId]);
    assert.equal(finalInc.rows[0].status, 'closed');
  });
});
