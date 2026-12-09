const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const request = require('supertest');

process.env.NODE_ENV = 'test';
process.env.EMAIL_SAFE_MODE = 'mock';

const { app } = require('../index');
const { query, pool } = require('../config/database');
const { createNotification } = require('../utils/notifications');
const { syncNewDesignationsFromHr, normalizeDesignationKey } = require('../utils/suoMotoEligibility');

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

describe('Phase 1: Shared Platform Foundation (Hub, Suo Moto Designation Gate, Module Tags)', () => {
  const tag = `p1_${Date.now().toString(36)}`;
  const createdUserIds = [];
  const createdMasterIds = [];
  const createdDesigKeys = [];

  const juniorDesig = `P1 STAFF NURSE ${tag.toUpperCase()}`;
  const inchargeDesig = `P1 WARD INCHARGE ${tag.toUpperCase()}`;
  const newSyncDesig = `P1 NEW HR TITLE ${tag.toUpperCase()}`;

  let adminUser;
  let juniorUser;
  let inchargeUser;
  let rootUser;

  let adminToken;
  let juniorToken;
  let inchargeToken;
  let rootToken;

  async function createStaff(suffix, role, opts = {}) {
    const empCode = `${tag}_${suffix}`.toUpperCase().slice(0, 30);
    const email = `${tag}_${suffix}@test.jphrc.local`;
    const dept = opts.department || 'NURSING';
    const desig = opts.designation || juniorDesig;
    const fullName = opts.fullName || `Phase1 ${suffix}`;

    const mRes = await query(
      `INSERT INTO master_employees (employee_id, name, department, designation, email, phone, status)
       VALUES ($1, $2, $3, $4, $5, '9999944444', 'active')
       RETURNING id`,
      [empCode, fullName, dept, desig, email]
    );
    createdMasterIds.push(mRes.rows[0].id);

    const uRes = await query(
      `INSERT INTO users (
         employee_id, full_name, email, password_hash, role, department, designation,
         is_active, is_system_admin, is_management_member, is_imc_member, is_imc_lead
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
        Boolean(opts.isSystemAdmin),
        Boolean(opts.isManagementMember),
        Boolean(opts.isImcMember),
        Boolean(opts.isImcLead)
      ]
    );
    const user = uRes.rows[0];
    createdUserIds.push(user.id);
    return user;
  }

  before(async () => {
    createdDesigKeys.push(
      normalizeDesignationKey(juniorDesig),
      normalizeDesignationKey(inchargeDesig),
      normalizeDesignationKey(newSyncDesig)
    );

    adminUser = await createStaff('admin', 'system_admin', {
      designation: 'IT MANAGER',
      isSystemAdmin: true
    });
    juniorUser = await createStaff('junior', 'employee', {
      designation: juniorDesig
    });
    inchargeUser = await createStaff('incharge', 'employee', {
      designation: inchargeDesig
    });

    adminToken = signTestJwt(adminUser, 'system_admin');
    juniorToken = signTestJwt(juniorUser, 'employee');
    inchargeToken = signTestJwt(inchargeUser, 'employee');

    const rootRes = await query(`SELECT * FROM users WHERE employee_id = '00000' LIMIT 1`);
    if (rootRes.rows.length > 0) {
      rootUser = rootRes.rows[0];
      rootToken = signTestJwt(rootUser, 'system_admin');
    }
  });

  after(async () => {
    if (createdUserIds.length > 0) {
      await query('DELETE FROM notifications WHERE user_id = ANY($1::uuid[])', [createdUserIds]);
      await query('DELETE FROM audit_logs WHERE user_id = ANY($1::uuid[])', [createdUserIds]);
      await query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUserIds]);
    }
    if (createdMasterIds.length > 0) {
      await query('DELETE FROM master_employees WHERE id = ANY($1::int[])', [createdMasterIds]);
    }
    if (createdDesigKeys.length > 0) {
      await query(
        'DELETE FROM suo_moto_designation_eligibility WHERE designation_key = ANY($1::text[])',
        [createdDesigKeys]
      );
    }
    await pool.end();
  });

  test('1. Below-In-Charge staff cannot see Suo Moto on Hub, /auth/me, or direct access endpoint (403)', async () => {
    const meRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${juniorToken}`);
    assert.equal(meRes.status, 200);
    assert.equal(meRes.body.suoMotoAccess.canSeeSuoMoto, false);
    assert.equal(meRes.body.suoMotoAccess.canRaiseSuoMoto, false);

    const hubRes = await request(app)
      .get('/api/platform/hub-summary')
      .set('Authorization', `Bearer ${juniorToken}`);
    assert.equal(hubRes.status, 200);
    const imsMod = hubRes.body.modules.find((m) => m.key === 'ims');
    const smMod = hubRes.body.modules.find((m) => m.key === 'suo_moto');
    const grvMod = hubRes.body.modules.find((m) => m.key === 'grievance');
    const adminMod = hubRes.body.modules.find((m) => m.key === 'platform_admin');

    assert.equal(imsMod.visible, true);
    assert.equal(imsMod.status, 'active');
    assert.equal(smMod.visible, false);
    assert.equal(grvMod.visible, true);
    assert.equal(grvMod.status, 'coming_soon');
    assert.equal(adminMod, undefined);

    const gateRes = await request(app)
      .get('/api/platform/suo-moto-access')
      .set('Authorization', `Bearer ${juniorToken}`);
    assert.equal(gateRes.status, 403);
    assert.equal(gateRes.body.code, 'SUO_MOTO_ACCESS_DENIED');
  });

  test('2. Non-admin users are blocked (403) from Suo Moto designation checklist admin endpoints', async () => {
    const listRes = await request(app)
      .get('/api/admin/suo-moto-designations')
      .set('Authorization', `Bearer ${juniorToken}`);
    assert.equal(listRes.status, 403);

    const putRes = await request(app)
      .put('/api/admin/suo-moto-designations')
      .set('Authorization', `Bearer ${juniorToken}`)
      .send({ updates: [{ id: 1, isEligible: true }] });
    assert.equal(putRes.status, 403);

    const ovRes = await request(app)
      .put(`/api/admin/users/${juniorUser.id}/suo-moto-eligibility`)
      .set('Authorization', `Bearer ${juniorToken}`)
      .send({ override: true, reason: 'Unauthorized attempt' });
    assert.equal(ovRes.status, 403);
  });

  test('3. Admin enables In-Charge designation -> In-Charge staff gets Suo Moto access while junior stays hidden', async () => {
    const listRes = await request(app)
      .get('/api/admin/suo-moto-designations')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(listRes.status, 200);
    assert.ok(Array.isArray(listRes.body.designations));

    const targetRow = listRes.body.designations.find(
      (d) => d.designation_key === normalizeDesignationKey(inchargeDesig)
    );
    assert.ok(targetRow, 'In-Charge test designation should be synced into eligibility table');
    assert.equal(targetRow.is_eligible, false);
    assert.equal(targetRow.active_staff_count, 1);

    const updateRes = await request(app)
      .put('/api/admin/suo-moto-designations')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ updates: [{ id: targetRow.id, isEligible: true }] });
    assert.equal(updateRes.status, 200);
    assert.equal(updateRes.body.success, true);

    // In-Charge user now sees Suo Moto cleanly
    const inchargeHub = await request(app)
      .get('/api/platform/hub-summary')
      .set('Authorization', `Bearer ${inchargeToken}`);
    assert.equal(inchargeHub.status, 200);
    const smCard = inchargeHub.body.modules.find((m) => m.key === 'suo_moto');
    assert.equal(smCard.visible, true);
    assert.equal(smCard.canRaise, true);
    assert.equal(smCard.accessMode, 'initiator');

    const inchargeGate = await request(app)
      .get('/api/platform/suo-moto-access')
      .set('Authorization', `Bearer ${inchargeToken}`);
    assert.equal(inchargeGate.status, 200);
    assert.equal(inchargeGate.body.allowed, true);
    assert.equal(inchargeGate.body.eligibilitySource, 'designation_checklist');

    // Junior user remains strictly hidden & blocked
    const juniorGate = await request(app)
      .get('/api/platform/suo-moto-access')
      .set('Authorization', `Bearer ${juniorToken}`);
    assert.equal(juniorGate.status, 403);
  });

  test('4. Individual per-employee overrides (Grant, Deny, Reset) enforce mandatory reason and override HR default', async () => {
    // Missing reason rejected with 400
    const missingReason = await request(app)
      .put(`/api/admin/users/${juniorUser.id}/suo-moto-eligibility`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ override: true, reason: '' });
    assert.equal(missingReason.status, 400);

    // Grant override to junior staff (Acting In-Charge)
    const grantRes = await request(app)
      .put(`/api/admin/users/${juniorUser.id}/suo-moto-eligibility`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ override: true, reason: 'Acting Ward In-Charge during leave' });
    assert.equal(grantRes.status, 200);

    const juniorGateGranted = await request(app)
      .get('/api/platform/suo-moto-access')
      .set('Authorization', `Bearer ${juniorToken}`);
    assert.equal(juniorGateGranted.status, 200);
    assert.equal(juniorGateGranted.body.allowed, true);
    assert.equal(juniorGateGranted.body.eligibilitySource, 'admin_override_granted');

    // Deny override on normally-eligible In-Charge employee
    const denyRes = await request(app)
      .put(`/api/admin/users/${inchargeUser.employee_id}/suo-moto-eligibility`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ override: false, reason: 'Temporary administrative restriction' });
    assert.equal(denyRes.status, 200);

    const inchargeGateDenied = await request(app)
      .get('/api/platform/suo-moto-access')
      .set('Authorization', `Bearer ${inchargeToken}`);
    assert.equal(inchargeGateDenied.status, 403);

    // Reset both back to HR defaults
    const resetJunior = await request(app)
      .put(`/api/admin/users/${juniorUser.id}/suo-moto-eligibility`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ override: null, reason: '' });
    assert.equal(resetJunior.status, 200);

    const resetIncharge = await request(app)
      .put(`/api/admin/users/${inchargeUser.id}/suo-moto-eligibility`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ override: null, reason: '' });
    assert.equal(resetIncharge.status, 200);

    const juniorAfterReset = await request(app)
      .get('/api/platform/suo-moto-access')
      .set('Authorization', `Bearer ${juniorToken}`);
    assert.equal(juniorAfterReset.status, 403);

    const inchargeAfterReset = await request(app)
      .get('/api/platform/suo-moto-access')
      .set('Authorization', `Bearer ${inchargeToken}`);
    assert.equal(inchargeAfterReset.status, 200);
  });

  test('5. HR Sync auto-flags newly discovered designations as Not Eligible & alerts System Admins', async () => {
    const syncRes = await syncNewDesignationsFromHr(null, [{ name: newSyncDesig, jobTitleId: 999901 }]);
    assert.equal(syncRes.addedCount, 1);

    const listRes = await request(app)
      .get('/api/admin/suo-moto-designations')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(listRes.status, 200);

    const newRow = listRes.body.designations.find(
      (d) => d.designation_key === normalizeDesignationKey(newSyncDesig)
    );
    assert.ok(newRow);
    assert.equal(newRow.is_eligible, false);
    assert.equal(newRow.is_new_from_sync, true);
    assert.ok(listRes.body.summary.newUnreviewedCount >= 1);
  });

  test('6. System Admin / Root Admin Hub summary, module-filtered notifications & module-filtered audit logs', async () => {
    // Add one IMS notification + one Platform notification for adminUser
    await createNotification(
      adminUser.id,
      null,
      'Phase 1 IMS Test Alert',
      'IMS module test notification',
      'info',
      null,
      null,
      { module: 'ims' }
    );
    await createNotification(
      adminUser.id,
      null,
      'Phase 1 Platform Test Alert',
      'Platform module test notification',
      'system_alert',
      null,
      null,
      { module: 'platform' }
    );

    const platNotifs = await request(app)
      .get('/api/notifications?module=platform')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(platNotifs.status, 200);
    assert.ok(platNotifs.body.notifications.length >= 1);
    assert.ok(platNotifs.body.notifications.every((n) => n.module === 'platform'));
    assert.ok(platNotifs.body.unreadByModule.platform >= 1);
    assert.ok(platNotifs.body.unreadByModule.ims >= 1);

    const imsNotifs = await request(app)
      .get('/api/notifications?module=ims')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(imsNotifs.status, 200);
    assert.ok(imsNotifs.body.notifications.every((n) => n.module === 'ims'));

    // Platform Audit Logs filter + CSV export
    const auditRes = await request(app)
      .get('/api/admin/audit-logs?module=platform')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(auditRes.status, 200);
    assert.ok(auditRes.body.logs.length >= 2);
    assert.ok(auditRes.body.logs.every((l) => l.module === 'platform'));
    const actionsSeen = auditRes.body.logs.map((l) => l.action);
    assert.ok(actionsSeen.includes('SUO_MOTO_DESIGNATION_ELIGIBILITY_UPDATED'));
    assert.ok(actionsSeen.includes('SUO_MOTO_USER_ELIGIBILITY_OVERRIDE'));

    const csvRes = await request(app)
      .get('/api/admin/audit-logs/export?module=platform')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(csvRes.status, 200);
    assert.ok(csvRes.text.startsWith('Timestamp (IST),User,Employee ID,Action,Incident Ref,IP Address,Details'));
    assert.ok(csvRes.text.includes('SUO_MOTO_DESIGNATION_ELIGIBILITY_UPDATED'));

    // Root Admin (00000) oversight check
    if (rootUser && rootToken) {
      const rootHub = await request(app)
        .get('/api/platform/hub-summary')
        .set('Authorization', `Bearer ${rootToken}`);
      assert.equal(rootHub.status, 200);
      const rootAdminCard = rootHub.body.modules.find((m) => m.key === 'platform_admin');
      const rootSmCard = rootHub.body.modules.find((m) => m.key === 'suo_moto');
      assert.ok(rootAdminCard && rootAdminCard.visible);
      assert.equal(rootSmCard.visible, true);
      assert.equal(rootSmCard.canRaise, false);
      assert.equal(rootSmCard.accessMode, 'privileged');

      // Cannot set staff override on 00000
      const rootOvBlock = await request(app)
        .put('/api/admin/users/00000/suo-moto-eligibility')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ override: true, reason: 'Should fail' });
      assert.equal(rootOvBlock.status, 400);
    }
  });
});
