const { query } = require('../config/database');
const { resolveSuoMotoAccessForUser } = require('../utils/suoMotoEligibility');
const { getReviewerScope } = require('../utils/accessControl');
const { getRuntimeSystemConfig } = require('../utils/systemConfigCache');

/**
 * Compute live IMS pending-action badge count cleanly (read-only) for the Hub card.
 */
async function getImsPendingCountForUser(userRow, reviewerScope) {
  const empCode = String(userRow.employee_id || '').trim().toUpperCase();
  const isRoot = empCode === '00000';
  const ent = userRow.entitlements || userRow;

  try {
    if (ent.is_management_member) {
      const res = await query(
        `SELECT COUNT(*)::int AS cnt
         FROM incidents
         WHERE status IN ('with_head_management', 'pending_management_letter_approval')`
      );
      return res.rows[0]?.cnt || 0;
    }

    if (ent.is_imc_member || ent.is_imc_lead) {
      const res = await query(
        `SELECT COUNT(*)::int AS cnt
         FROM incidents
         WHERE status IN (
           'with_imc', 'redirect_requested', 'with_imc_review',
           'pending_letter_generation', 'pending_trainer_assignment',
           'pending_imc_training_review', 'pending_imc_followup_review'
         )`
      );
      return res.rows[0]?.cnt || 0;
    }

    if (isRoot || ent.is_system_admin) {
      const res = await query(
        `SELECT COUNT(*)::int AS cnt
         FROM incidents
         WHERE status NOT IN ('resolved', 'closed', 'withdrawn', 'locked')`
      );
      return res.rows[0]?.cnt || 0;
    }

    // Standard employee / category reviewer: open reported incidents + pending category reviews
    let pending = 0;
    const ownRes = await query(
      `SELECT COUNT(*)::int AS cnt
       FROM incidents
       WHERE reporter_id = $1
         AND status NOT IN ('resolved', 'closed', 'withdrawn', 'locked')`,
      [userRow.id]
    );
    pending += ownRes.rows[0]?.cnt || 0;

    if (reviewerScope?.isReviewer && Array.isArray(reviewerScope.assignedCategories) && reviewerScope.assignedCategories.length > 0) {
      const catIds = reviewerScope.assignedCategories.map((c) => c.id);
      const revRes = await query(
        `SELECT COUNT(DISTINCT icl.incident_id)::int AS cnt
         FROM incident_category_links icl
         JOIN incidents i ON i.id = icl.incident_id
         WHERE icl.category_id = ANY($1::int[])
           AND icl.feedback_submitted = FALSE
           AND i.status IN ('submitted', 'with_hod', 'with_hod_and_imc')`,
        [catIds]
      );
      pending += revRes.rows[0]?.cnt || 0;
    }
    return pending;
  } catch (_) {
    return 0;
  }
}

/**
 * Determine the best landing path inside IMS for this user based on their permanent IMS entitlements.
 */
function getImsEntryRoute(userRow) {
  const empCode = String(userRow.employee_id || '').trim().toUpperCase();
  if (empCode === '00000') return '/admin/dashboard';
  const ent = userRow.entitlements || userRow;
  if (userRow.role === 'system_admin' && ent.is_system_admin) return '/admin/dashboard';
  if (userRow.role === 'head_management' && ent.is_management_member) return '/management/dashboard';
  if (userRow.role === 'imc' && (ent.is_imc_member || ent.is_imc_lead)) return '/imc/dashboard';
  if (userRow.role === 'employee') return '/dashboard';
  if (ent.is_management_member) return '/management/dashboard';
  if (ent.is_imc_member || ent.is_imc_lead) return '/imc/dashboard';
  if (ent.is_system_admin) return '/admin/dashboard';
  return '/dashboard';
}

// =============================================
// GET /api/platform/hub-summary
// Returns authorized modules, live unread counts, pending badges & Suo Moto access gate
// =============================================
exports.getHubSummary = async (req, res) => {
  try {
    const userRes = await query(
      `SELECT u.id, u.employee_id, u.full_name, u.email, u.department, u.designation, u.role,
              u.is_imc_lead, u.is_imc_member, u.is_management_member, u.is_system_admin,
              u.is_suo_moto_member, u.is_suo_moto_lead, u.is_suo_moto_chairperson,
              u.suo_moto_eligibility_override,
              u.is_grievance_officer, u.is_egmc_member, u.is_egmc_lead, u.is_egmc_chairperson,
              u.is_icc_member, u.is_icc_lead, u.is_icc_chairperson,
              me.designation AS hrms_designation
       FROM users u
       LEFT JOIN master_employees me ON me.employee_id = u.employee_id
       WHERE u.id = $1
       LIMIT 1`,
      [req.user.id]
    );
    if (!userRes.rows.length) {
      return res.status(404).json({ error: 'User not found.' });
    }
    const dbUser = userRes.rows[0];
    const isRootAdmin = String(dbUser.employee_id || '').trim() === '00000';

    const [suoMotoAccess, reviewerScope, runtimeConfig, unreadByModRes, newDesigRes] = await Promise.all([
      resolveSuoMotoAccessForUser(dbUser, query),
      getReviewerScope(dbUser.id),
      getRuntimeSystemConfig(),
      query(
        `SELECT COALESCE(module, 'ims') AS module, COUNT(*)::int AS cnt
         FROM notifications
         WHERE user_id = $1 AND is_read = FALSE
         GROUP BY COALESCE(module, 'ims')`,
        [dbUser.id]
      ),
      dbUser.is_system_admin
        ? query(`SELECT COUNT(*)::int AS cnt FROM suo_moto_designation_eligibility WHERE is_new_from_sync = TRUE`)
        : Promise.resolve({ rows: [{ cnt: 0 }] })
    ]);

    const imsPending = await getImsPendingCountForUser(dbUser, reviewerScope);

    const unreadCounts = { ims: 0, suo_moto: 0, grievance: 0, platform: 0 };
    for (const row of unreadByModRes.rows) {
      if (Object.prototype.hasOwnProperty.call(unreadCounts, row.module)) {
        unreadCounts[row.module] = row.cnt;
      }
    }

    const modules = [
      {
        key: 'ims',
        title: 'Incident Management (IMS)',
        subtitle: 'Report, review, investigate, and resolve hospital clinical & operational incidents.',
        status: 'active',
        visible: true,
        entryPath: getImsEntryRoute(dbUser),
        unreadCount: unreadCounts.ims,
        pendingCount: imsPending,
        roleSummary: dbUser.is_imc_lead
          ? 'IMC Lead / Convenor'
          : dbUser.is_imc_member
            ? 'IMC Member'
            : dbUser.is_management_member
              ? 'Executive Management'
              : dbUser.is_system_admin
                ? 'System Administrator'
                : reviewerScope.isReviewer
                  ? 'Category Reviewer'
                  : 'Hospital Staff'
      },
      {
        key: 'suo_moto',
        title: suoMotoAccess.accessMode === 'assigned_tasks_only' ? 'My Suo Moto Actions' : 'Suo Moto',
        subtitle:
          suoMotoAccess.accessMode === 'assigned_tasks_only'
            ? 'View and submit evidence for Suo Moto actions assigned directly to you.'
            : 'Proactive leadership-initiated compliance & policy violation reviews (In-Charge & Above).',
        status: 'coming_soon', // Activates in Phase 2
        visible: suoMotoAccess.canSeeSuoMoto,
        accessMode: suoMotoAccess.accessMode,
        canRaise: suoMotoAccess.canRaiseSuoMoto,
        entryPath: '/suo-moto',
        unreadCount: unreadCounts.suo_moto,
        pendingCount: 0,
        roleSummary: dbUser.is_suo_moto_lead
          ? 'SMC Convenor'
          : dbUser.is_suo_moto_chairperson
            ? 'SMC Chairperson'
            : dbUser.is_suo_moto_member
              ? 'SMC Member'
              : dbUser.is_management_member
                ? 'Executive Management'
                : dbUser.is_system_admin
                  ? 'System Administrator (Read-Only)'
                  : suoMotoAccess.canRaiseSuoMoto
                    ? 'Eligible Leader (In-Charge+)'
                    : suoMotoAccess.hasAssignedTasks
                      ? 'Assigned Action Only'
                      : 'Restricted'
      },
      {
        key: 'grievance',
        title: 'Grievance',
        subtitle: 'Confidential individual employee workplace grievance resolution via Officer, EGMC & ICC.',
        status: 'coming_soon', // Activates in Phase 3
        visible: true,
        entryPath: '/grievance',
        unreadCount: unreadCounts.grievance,
        pendingCount: 0,
        roleSummary: dbUser.is_grievance_officer
          ? 'Grievance Officer / EGMC Convenor'
          : dbUser.is_egmc_chairperson
            ? 'EGMC Chairperson'
            : dbUser.is_egmc_member
              ? 'EGMC Member'
              : dbUser.is_icc_lead
                ? 'ICC Convenor'
                : dbUser.is_icc_chairperson
                  ? 'ICC Chairperson'
                  : dbUser.is_icc_member
                    ? 'ICC Member'
                    : dbUser.is_management_member
                      ? 'Executive Management'
                      : dbUser.is_system_admin
                        ? 'System Administrator (Read-Only)'
                        : 'Hospital Staff'
      }
    ];

    if (isRootAdmin || dbUser.is_system_admin) {
      const pendingNew = newDesigRes.rows[0]?.cnt || 0;
      modules.push({
        key: 'platform_admin',
        title: 'Platform Administration',
        subtitle: 'Manage HR sync, committee rosters, Suo Moto designation eligibility, settings, broadcasts & audit logs.',
        status: 'active',
        visible: true,
        entryPath: '/admin/users',
        unreadCount: unreadCounts.platform,
        pendingCount: pendingNew,
        pendingNewDesignations: pendingNew,
        roleSummary: isRootAdmin ? 'Root System Administrator (00000)' : 'System Administrator'
      });
    }

    res.json({
      platformName: 'JPHRC Governance Portal',
      platformSubtitle: 'Incident · Suo Moto · Grievance Management',
      maintenanceMode: Boolean(runtimeConfig.maintenance_mode),
      isRootAdmin,
      user: {
        fullName: dbUser.full_name,
        employeeId: dbUser.employee_id,
        department: dbUser.department || '',
        designation: suoMotoAccess.effectiveDesignation || dbUser.designation || '',
        isRootAdmin
      },
      suoMotoAccess,
      unreadCounts,
      totalUnread: unreadCounts.ims + unreadCounts.suo_moto + unreadCounts.grievance + unreadCounts.platform,
      modules
    });
  } catch (error) {
    console.error('[GET /platform/hub-summary] error:', error);
    res.status(500).json({ error: 'Failed to load Governance Hub summary.' });
  }
};

// =============================================
// GET /api/platform/suo-moto-access
// Strict server-side visibility check for direct /suo-moto route navigation
// =============================================
exports.checkSuoMotoAccess = async (req, res) => {
  try {
    const access = await resolveSuoMotoAccessForUser(req.user, query);
    if (!access.canSeeSuoMoto) {
      return res.status(403).json({
        error: 'Access denied: The Suo Moto module is restricted to authorized hospital leaders (In-Charge & Above) and committee members.',
        code: 'SUO_MOTO_ACCESS_DENIED',
        access
      });
    }
    res.json({
      allowed: true,
      accessMode: access.accessMode,
      effectiveDesignation: access.effectiveDesignation,
      eligibilitySource: access.eligibilitySource,
      access
    });
  } catch (error) {
    console.error('[GET /platform/suo-moto-access] error:', error);
    res.status(500).json({ error: 'Failed to verify Suo Moto module access.' });
  }
};
