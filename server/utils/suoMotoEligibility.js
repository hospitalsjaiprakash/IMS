const { query: defaultQuery } = require('../config/database');
const { createNotification } = require('./notifications');

function normalizeDesignationKey(raw) {
  return String(raw || '').trim().toUpperCase().replace(/\s+/g, ' ');
}

/**
 * Determine a user's Suo Moto visibility & filing eligibility:
 * - Checked strictly against Admin-managed `suo_moto_designation_eligibility`
 *   with optional per-employee `suo_moto_eligibility_override` (TRUE / FALSE / NULL).
 * - Below-In-Charge staff only see a restricted "My Suo Moto Actions" card when
 *   assigned an active task (Phase 2 wires task lookup; Phase 1 returns false cleanly).
 */
async function resolveSuoMotoAccessForUser(userRow, queryRunner = defaultQuery) {
  if (!userRow) {
    return {
      canSeeSuoMoto: false,
      canRaiseSuoMoto: false,
      hasAssignedTasks: false,
      accessMode: 'none',
      eligibilitySource: 'none',
      effectiveDesignation: ''
    };
  }

  const empCode = String(userRow.employee_id || userRow.employeeId || '').trim().toUpperCase();
  const isRootAdmin = empCode === '00000';

  // Read permanent DB entitlements if present (supports both raw DB rows and auth-projected req.user)
  const ent = userRow.entitlements || userRow;
  const isSystemAdmin = isRootAdmin || Boolean(ent.is_system_admin);
  const isManagement = Boolean(ent.is_management_member);
  const isSmc = Boolean(ent.is_suo_moto_member || ent.is_suo_moto_lead || ent.is_suo_moto_chairperson);

  // Pull live HR designation + override from DB if not already hydrated
  let effectiveDesignation = String(userRow.hrms_designation || userRow.designation || '').trim();
  let override =
    userRow.suo_moto_eligibility_override !== undefined
      ? userRow.suo_moto_eligibility_override
      : undefined;

  if (!isRootAdmin && (override === undefined || !effectiveDesignation)) {
    const infoRes = await queryRunner(
      `SELECT u.designation AS user_designation,
              u.suo_moto_eligibility_override,
              me.designation AS hrms_designation
       FROM users u
       LEFT JOIN master_employees me ON me.employee_id = u.employee_id
       WHERE u.id = $1
       LIMIT 1`,
      [userRow.id]
    ).catch(() => ({ rows: [] }));

    if (infoRes.rows.length > 0) {
      const r = infoRes.rows[0];
      effectiveDesignation = String(r.hrms_designation || r.user_designation || '').trim();
      override = r.suo_moto_eligibility_override;
    }
  }

  let canRaiseSuoMoto = false;
  let eligibilitySource = 'designation_not_eligible';

  if (isRootAdmin) {
    // Root System Admin (00000) is governance-only and does not file cases as staff
    canRaiseSuoMoto = false;
    eligibilitySource = 'root_admin_oversight';
  } else if (override === true) {
    canRaiseSuoMoto = true;
    eligibilitySource = 'admin_override_granted';
  } else if (override === false) {
    canRaiseSuoMoto = false;
    eligibilitySource = 'admin_override_denied';
  } else {
    const desigKey = normalizeDesignationKey(effectiveDesignation);
    if (desigKey) {
      const eligRes = await queryRunner(
        `SELECT is_eligible
         FROM suo_moto_designation_eligibility
         WHERE designation_key = $1
         LIMIT 1`,
        [desigKey]
      ).catch(() => ({ rows: [] }));
      if (eligRes.rows[0]?.is_eligible === true) {
        canRaiseSuoMoto = true;
        eligibilitySource = 'designation_checklist';
      }
    }
  }

  // Phase 2 hook: check if below-In-Charge staff member has any assigned Suo Moto tasks
  // (Secondary Investigator, Assigned Trainer, or Follow-Up Letter Primary Recipient).
  // Kept safely false in Phase 1 before suo_moto_* case tables exist.
  const hasAssignedTasks = false;

  const isPrivilegedSuoMoto = isSystemAdmin || isManagement || isSmc;
  const canSeeSuoMoto = isPrivilegedSuoMoto || canRaiseSuoMoto || hasAssignedTasks;

  let accessMode = 'none';
  if (isPrivilegedSuoMoto) {
    accessMode = 'privileged';
  } else if (canRaiseSuoMoto) {
    accessMode = 'initiator';
  } else if (hasAssignedTasks) {
    accessMode = 'assigned_tasks_only';
  }

  return {
    canSeeSuoMoto,
    canRaiseSuoMoto,
    hasAssignedTasks,
    accessMode,
    eligibilitySource,
    effectiveDesignation
  };
}

/**
 * Sync newly observed OfficePortal HR designations into `suo_moto_designation_eligibility`
 * defaulting to is_eligible = FALSE and flagging `is_new_from_sync = TRUE` for Admin review.
 */
async function syncNewDesignationsFromHr(clientOrPool, entries = []) {
  if (!Array.isArray(entries) || entries.length === 0) return { addedCount: 0, addedNames: [] };
  const runner = clientOrPool && clientOrPool.query ? clientOrPool : { query: defaultQuery };

  const dedup = new Map();
  for (const item of entries) {
    const rawName = typeof item === 'string' ? item : (item?.name || item?.designation || '');
    const cleanName = String(rawName || '').trim();
    const key = normalizeDesignationKey(cleanName);
    if (!key) continue;
    const jtId = typeof item === 'object' && item?.jobTitleId ? Number(item.jobTitleId) : null;
    if (!dedup.has(key)) {
      dedup.set(key, { name: cleanName, jobTitleId: Number.isInteger(jtId) && jtId > 0 ? jtId : null });
    }
  }

  const addedNames = [];
  for (const [key, info] of dedup.entries()) {
    const res = await runner.query(
      `INSERT INTO suo_moto_designation_eligibility (designation_key, designation_name, job_title_id, is_eligible, is_new_from_sync)
       VALUES ($1, $2, $3, FALSE, TRUE)
       ON CONFLICT (designation_key) DO UPDATE SET
         job_title_id = COALESCE(suo_moto_designation_eligibility.job_title_id, EXCLUDED.job_title_id)
       RETURNING (xmax = 0) AS inserted`,
      [key, info.name, info.jobTitleId]
    ).catch(() => ({ rows: [] }));

    if (res.rows[0]?.inserted) {
      addedNames.push(info.name);
    }
  }

  // Alert active System Admins if HR sync introduced brand-new job titles to review
  if (addedNames.length > 0) {
    try {
      const adminsRes = await defaultQuery(
        `SELECT id FROM users WHERE is_active = TRUE AND is_system_admin = TRUE`
      );
      const preview = addedNames.slice(0, 5).join(', ') + (addedNames.length > 5 ? ` (+${addedNames.length - 5} more)` : '');
      for (const adm of adminsRes.rows) {
        await createNotification(
          adm.id,
          null,
          'New HR Designations Need Suo Moto Eligibility Review',
          `OfficePortal HR sync discovered ${addedNames.length} new designation(s): ${preview}. They default to Not Eligible for Suo Moto — please review under Users & Mappings → Suo Moto Eligibility.`,
          'system_alert',
          null,
          null,
          { module: 'platform' }
        ).catch(() => {});
      }
    } catch (_) {
      // non-blocking
    }
  }

  return { addedCount: addedNames.length, addedNames };
}

module.exports = {
  normalizeDesignationKey,
  resolveSuoMotoAccessForUser,
  syncNewDesignationsFromHr
};
