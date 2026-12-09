const { query, getClient } = require('../config/database');
const { auditLog, bumpUserTokenVersion } = require('../middleware/auth');
const bcrypt = require('bcryptjs');
const { isEmployeeLockedOut, extractCalendarDate, getTodayDateString } = require('../services/officePortalService');
const { SECRET_CONFIG_KEYS, encryptSecret, assertAllowedOfficePortalUrl } = require('../utils/secretCrypto');
const { isPrivilegedRole } = require('../utils/accessControl');
const { escapeCsvField } = require('../utils/csvSanitizer');
const { invalidateSystemConfigCache } = require('../utils/systemConfigCache');
const { listDepartmentGroupsWithStats } = require('../utils/departmentGroups');
const { isValidEmail } = require('../utils/emailService');

const SYSTEM_SETTING_SPECS = {
  hod_reminder_1_days: { type: 'number', default: '5', min: 1, max: 30, label: 'Department Feedback 1st Reminder (Days)' },
  hod_reminder_2_days: { type: 'number', default: '7', min: 1, max: 30, label: 'Department Feedback Final Deadline (Days)' },
  hod_escalation_1_days: { type: 'number', default: '14', min: 1, max: 60, label: 'Department Feedback Overdue Reminder (Days)' },
  hod_escalation_2_days: { type: 'number', default: '21', min: 1, max: 60, label: 'Department Feedback Escalation to IMC (Days)' },
  hod_escalation_3_days: { type: 'number', default: '28', min: 1, max: 90, label: 'Department Feedback Escalation to Mgmt & IMC (Days)' },
  imc_feedback_days: { type: 'number', default: '7', min: 1, max: 30, label: 'IMC Feedback Time Limit (Days)' },
  mgmt_feedback_days: { type: 'number', default: '7', min: 1, max: 30, label: 'Management Feedback Time Limit (Days)' },
  auto_reminder_days: { type: 'number', default: '2', min: 1, max: 14, label: 'Auto-Reminder Frequency (Days)' },
  otp_validity_minutes: { type: 'number', default: '10', min: 1, max: 60, label: 'OTP Validity Duration (Minutes)' },
  followup_escalation_grace_days: { type: 'number', default: '3', min: 1, max: 30, label: 'Follow-Up Escalation Grace Period (Days after Reminder 1)' },
  management_office_emails: { type: 'email_list', default: '', label: 'Management Office Escalation Email(s)' },
  email_notifications_enabled: { type: 'boolean', default: 'true', label: 'Email Notifications' },
  maintenance_mode: { type: 'boolean', default: 'false', label: 'Maintenance Mode' }
};

exports.getSystemConfig = async (req, res) => {
  try {
    const result = await query('SELECT * FROM system_config ORDER BY key');
    const config = {};
    result.rows.forEach(row => {
      if (SECRET_CONFIG_KEYS.has(row.key)) {
        const hasVal = Boolean(row.value && String(row.value).trim());
        if (row.key === 'officeportal_client_secret') {
          config.has_client_secret = hasVal;
          config.client_secret_masked = hasVal ? '••••••••' : '';
        } else if (row.key === 'officeportal_webhook_secret') {
          config.has_webhook_secret = hasVal;
          config.webhook_secret_masked = hasVal ? '••••••••' : '';
        } else if (row.key === 'officeportal_webhook_secret_previous') {
          config.has_webhook_secret_previous = hasVal;
          config.webhook_secret_previous_masked = hasVal ? '••••••••' : '';
        }
      } else {
        config[row.key] = row.value;
      }
    });
    for (const [key, spec] of Object.entries(SYSTEM_SETTING_SPECS)) {
      if (config[key] === undefined || config[key] === null || String(config[key]).trim() === '') {
        config[key] = spec.default;
      }
    }
    res.json(config);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch config' });
  }
};

exports.updateSystemConfig = async (req, res) => {
  try {
    const updates = req.body || {};
    const sanitizedForAudit = {};
    const validatedEntries = [];
    let touchedOfficePortal = false;

    // Validate all submitted settings & URLs upfront before writing any config rows
    for (const [key, value] of Object.entries(updates)) {
      // Ignore synthetic masked indicator fields sent back from settings forms
      if (key.startsWith('has_') || key.endsWith('_masked')) continue;

      if (SECRET_CONFIG_KEYS.has(key)) {
        // Never overwrite an existing secret with the UI mask placeholder
        if (value === '••••••••' || value === undefined) continue;
        const plainVal = value === null ? '' : String(value).trim();
        sanitizedForAudit[key] = plainVal ? '[REDACTED]' : '[CLEARED]';
        const storedVal = plainVal ? encryptSecret(plainVal) : '';
        validatedEntries.push([key, storedVal]);
      } else if (Object.prototype.hasOwnProperty.call(SYSTEM_SETTING_SPECS, key)) {
        const spec = SYSTEM_SETTING_SPECS[key];
        if (spec.type === 'number') {
          const raw = value === null || value === undefined ? '' : String(value).trim();
          const parsed = /^-?\d+$/.test(raw) ? parseInt(raw, 10) : NaN;
          if (Number.isNaN(parsed) || parsed < spec.min || parsed > spec.max) {
            const err = new Error(`${spec.label} must be between ${spec.min} and ${spec.max}.`);
            err.statusCode = 400;
            err.code = 'INVALID_CONFIG_VALUE';
            throw err;
          }
          const canonical = String(parsed);
          sanitizedForAudit[key] = canonical;
          validatedEntries.push([key, canonical]);
        } else if (spec.type === 'email_list') {
          const raw = value === null || value === undefined ? '' : String(value).trim();
          if (!raw) {
            sanitizedForAudit[key] = '';
            validatedEntries.push([key, '']);
          } else {
            const parts = [...new Set(raw.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean))];
            const invalid = parts.filter((em) => !isValidEmail(em));
            if (invalid.length > 0) {
              const err = new Error(`${spec.label} contains invalid email address(es): ${invalid.join(', ')}`);
              err.statusCode = 400;
              err.code = 'INVALID_CONFIG_VALUE';
              throw err;
            }
            const canonical = parts.join(', ');
            sanitizedForAudit[key] = canonical;
            validatedEntries.push([key, canonical]);
          }
        } else if (spec.type === 'boolean') {
          let canonical = null;
          if (value === true || value === 1) {
            canonical = 'true';
          } else if (value === false || value === 0) {
            canonical = 'false';
          } else if (typeof value === 'string') {
            const lower = value.trim().toLowerCase();
            if (lower === 'true' || lower === '1') canonical = 'true';
            else if (lower === 'false' || lower === '0') canonical = 'false';
          }
          if (canonical === null) {
            const err = new Error(`${spec.label} must be a boolean value.`);
            err.statusCode = 400;
            err.code = 'INVALID_CONFIG_VALUE';
            throw err;
          }
          sanitizedForAudit[key] = canonical;
          validatedEntries.push([key, canonical]);
        } else if (spec.type === 'email_list') {
          const raw = value === null || value === undefined ? '' : String(value).trim();
          if (!raw) {
            sanitizedForAudit[key] = '';
            validatedEntries.push([key, '']);
          } else {
            const parts = [...new Set(raw.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean))];
            const invalid = parts.filter((em) => !isValidEmail(em));
            if (invalid.length > 0) {
              const err = new Error(`${spec.label} contains invalid email address(es): ${invalid.join(', ')}`);
              err.statusCode = 400;
              err.code = 'INVALID_CONFIG_VALUE';
              throw err;
            }
            const canonical = parts.join(', ');
            sanitizedForAudit[key] = canonical;
            validatedEntries.push([key, canonical]);
          }
        }
      } else {
        let normalizedVal = value === null || value === undefined ? '' : String(value);
        if (key === 'officeportal_auth_url' && normalizedVal.trim()) {
          normalizedVal = assertAllowedOfficePortalUrl(normalizedVal.trim(), 'auth');
        } else if (key === 'officeportal_base_url' && normalizedVal.trim()) {
          normalizedVal = assertAllowedOfficePortalUrl(normalizedVal.trim().replace(/\/+$/, ''), 'api');
        }
        sanitizedForAudit[key] = normalizedVal;
        validatedEntries.push([key, normalizedVal]);
      }

      if (key.startsWith('officeportal_')) {
        touchedOfficePortal = true;
      }
    }

    for (const [key, storedValue] of validatedEntries) {
      await query(
        `INSERT INTO system_config (key, value, updated_by, updated_at) VALUES ($1, $2, $3, NOW())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
        [key, storedValue, req.user.id]
      );
    }

    invalidateSystemConfigCache();

    if (touchedOfficePortal) {
      const officePortalService = require('../services/officePortalService');
      officePortalService.clearCaches();
    }

    await auditLog(req.user.id, 'CONFIG_UPDATED', null, sanitizedForAudit, req.ip);
    res.json({ success: true });
  } catch (error) {
    if (error.code === 'INVALID_OFFICEPORTAL_URL' || error.statusCode === 400) {
      return res.status(400).json({
        error: error.message,
        code: error.code || 'INVALID_OFFICEPORTAL_URL'
      });
    }
    res.status(500).json({ error: 'Failed to update config' });
  }
};

exports.getImcMembers = async (req, res) => {
  try {
    const result = await query(
      `SELECT id, employee_id, full_name, email, department, designation, role, is_imc_lead, is_imc_member, last_sync
       FROM users WHERE role = 'imc' OR is_imc_member = TRUE ORDER BY full_name`
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch IMC members' });
  }
};

const getEmployeeBaseRole = async () => 'employee';

const revokeCommitteeAccess = async (req, res, targetId, roleType) => {
  try {
    if (!targetId) {
      return res.status(400).json({ error: 'Target user ID or Employee ID is required.' });
    }

    const userResult = await query(
      'SELECT * FROM users WHERE id::text = $1 OR employee_id = $1',
      [String(targetId).trim()]
    );
    if (!userResult.rows.length) {
      return res.status(404).json({ error: 'Employee not found.' });
    }

    const user = userResult.rows[0];
    if (String(user.employee_id).trim() === '00000' && roleType === 'system_admin') {
      return res.status(400).json({ error: 'The root System Administrator account (00000) cannot be revoked.' });
    }

    const prevRole = user.role;
    const baseRole = await getEmployeeBaseRole(user);
    let newRole = user.role;
    let updateSql = '';
    let auditLabel = '';
    let actionName = '';

    if (roleType === 'imc') {
      newRole = user.role === 'imc' ? baseRole : user.role;
      updateSql = `UPDATE users SET role = $1, is_imc_lead = FALSE, is_imc_member = FALSE, updated_at = NOW() WHERE id = $2`;
      auditLabel = `${newRole} (Revoked IMC Access)`;
      actionName = 'IMC_ACCESS_STOPPED';
    } else if (roleType === 'head_management') {
      newRole = user.role === 'head_management' ? baseRole : user.role;
      updateSql = `UPDATE users SET role = $1, is_management_member = FALSE, updated_at = NOW() WHERE id = $2`;
      auditLabel = `${newRole} (Revoked Management Access)`;
      actionName = 'MANAGEMENT_ACCESS_STOPPED';
    } else if (roleType === 'system_admin') {
      newRole = user.role === 'system_admin' ? baseRole : user.role;
      updateSql = `UPDATE users SET role = $1, is_system_admin = FALSE, updated_at = NOW() WHERE id = $2`;
      auditLabel = `${newRole} (Revoked System Admin Access)`;
      actionName = 'SYSTEM_ADMIN_ACCESS_STOPPED';
    } else {
      return res.status(400).json({ error: 'Invalid role access revocation requested.' });
    }

    await query(updateSql, [newRole, user.id]);
    // Immediately invalidate active JWTs for the user whose privileged role was revoked
    await bumpUserTokenVersion(user.id);
    await query(`UPDATE master_employees SET role = $1 WHERE employee_id = $2`, [newRole, user.employee_id]);

    await query(
      `INSERT INTO role_audit (employee_id, previous_role, new_role, changed_by)
       VALUES ($1, $2, $3, $4)`,
      [user.id, prevRole, auditLabel, req.user.id]
    );

    await auditLog(req.user.id, actionName, null, {
      targetEmployee: user.employee_id,
      prevRole,
      newRole
    }, req.ip);

    const roleDisplayName = roleType === 'imc' ? 'IMC' : roleType === 'head_management' ? 'Management' : 'System Admin';
    return res.json({
      success: true,
      message: `Successfully revoked ${roleDisplayName} access for ${user.full_name} (${user.employee_id}).`
    });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to revoke committee access.' });
  }
};

async function getOrCreateUserFromMaster(employeeId, initialRole = 'employee') {
  const empIdStr = String(employeeId).trim();
  const userResult = await query(
    'SELECT * FROM users WHERE UPPER(employee_id) = UPPER($1) OR id::text = $1',
    [empIdStr]
  );
  if (userResult.rows.length > 0) {
    return userResult.rows[0];
  }

  // Not found in users table, check master_employees (by employee_id case-insensitively or UUID)
  const masterRes = await query(
    'SELECT * FROM master_employees WHERE UPPER(employee_id) = UPPER($1) OR id::text = $1',
    [empIdStr]
  );
  if (!masterRes.rows.length) {
    return null;
  }

  const masterEmp = masterRes.rows[0];
  const shouldBeActive = !isEmployeeLockedOut(masterEmp.status, masterEmp.portal_access_disable_date);

  // Provision skeleton account with password_hash = NULL so the employee must complete
  // OTP self-registration before logging in (never assign a default/hardcoded password).
  const inserted = await query(
    `INSERT INTO users (employee_id, full_name, email, department, designation, role, is_active, password_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7, NULL)
     ON CONFLICT (employee_id) DO UPDATE SET
       full_name = EXCLUDED.full_name,
       department = EXCLUDED.department,
       designation = EXCLUDED.designation
     RETURNING *`,
    [
      masterEmp.employee_id,
      masterEmp.name,
      masterEmp.email || `${masterEmp.employee_id}@jphrc.org`,
      masterEmp.department,
      masterEmp.designation,
      initialRole,
      shouldBeActive
    ]
  );
  return inserted.rows[0];
}

exports.assignImcRole = async (req, res) => {
  try {
    const { employeeId, isImcLead } = req.body;
    if (!employeeId) {
      return res.status(400).json({ error: 'Employee ID is required.' });
    }

    const user = await getOrCreateUserFromMaster(employeeId, 'imc');
    if (!user) {
      return res.status(404).json({ error: 'Employee not found in hospital directory.' });
    }

    const prevRole = user.role;

    await query(
      `UPDATE users SET role = 'imc', is_imc_lead = $1, is_imc_member = TRUE, updated_at = NOW() WHERE id = $2`,
      [Boolean(isImcLead), user.id]
    );

    await query(`UPDATE master_employees SET role = 'imc' WHERE employee_id = $1`, [user.employee_id]);

    await query(
      `INSERT INTO role_audit (employee_id, previous_role, new_role, changed_by)
       VALUES ($1, $2, 'imc', $3)`,
      [user.id, prevRole, req.user.id]
    );

    await auditLog(req.user.id, 'ROLE_ASSIGNED_IMC', null, {
      targetEmployee: user.employee_id, prevRole, newRole: 'imc'
    }, req.ip);

    res.json({ success: true });
  } catch (error) {
    console.error('Failed to assign IMC role:', error);
    res.status(500).json({ error: 'Failed to assign IMC role.' });
  }
};

exports.removeImcRole = async (req, res) => {
  return revokeCommitteeAccess(req, res, req.params.id || req.body.employeeId || req.body.id, 'imc');
};

exports.stopImcAccess = async (req, res) => {
  return revokeCommitteeAccess(req, res, req.body.employeeId || req.body.id || req.params.id, 'imc');
};

exports.removeSystemAdminRole = async (req, res) => {
  return revokeCommitteeAccess(req, res, req.params.id || req.body.employeeId || req.body.id, 'system_admin');
};

exports.assignUserRole = async (req, res) => {
  try {
    const { employeeId, targetRole, departmentId } = req.body;
    if (!employeeId || !targetRole) {
      return res.status(400).json({ error: 'Employee ID and Role are required.' });
    }

    const VALID_ASSIGNABLE_ROLES = ['employee', 'imc', 'imc_convenor', 'head_management', 'system_admin'];
    if (!VALID_ASSIGNABLE_ROLES.includes(targetRole)) {
      return res.status(400).json({ error: 'Invalid target role.' });
    }

    if (String(employeeId).trim() === '00000' && targetRole !== 'system_admin') {
      return res.status(400).json({ error: 'The root System Administrator account (00000) role cannot be changed.' });
    }

    const initialMasterRole = ['imc_convenor', 'imc'].includes(targetRole)
      ? 'imc'
      : targetRole === 'system_admin'
      ? 'employee'
      : targetRole;

    const user = await getOrCreateUserFromMaster(employeeId, initialMasterRole);
    if (!user) {
      return res.status(404).json({ error: 'Employee not found in hospital directory.' });
    }

    if (String(user.employee_id).trim() === '00000' && targetRole !== 'system_admin') {
      return res.status(400).json({ error: 'The root System Administrator account (00000) role cannot be changed.' });
    }

    const prevRole = user.role;
    const baseRole = await getEmployeeBaseRole(user);

    let updateSql = `UPDATE users SET role = $1, is_system_admin = FALSE, is_imc_member = FALSE, is_imc_lead = FALSE, is_management_member = FALSE, updated_at = NOW() WHERE id = $2`;
    let actualRole = targetRole;
    let auditNewRole = targetRole;

    if (targetRole === 'imc') {
      updateSql = `UPDATE users SET role = $1, is_imc_member = TRUE, is_imc_lead = FALSE, updated_at = NOW() WHERE id = $2`;
    } else if (targetRole === 'imc_convenor') {
      actualRole = 'imc';
      auditNewRole = 'imc_convenor';
      updateSql = `UPDATE users SET role = $1, is_imc_member = TRUE, is_imc_lead = TRUE, updated_at = NOW() WHERE id = $2`;
    } else if (targetRole === 'head_management') {
      updateSql = `UPDATE users SET role = $1, is_management_member = TRUE, updated_at = NOW() WHERE id = $2`;
    } else if (targetRole === 'system_admin') {
      if (String(user.employee_id).trim() === '00000') {
        actualRole = 'system_admin';
      } else {
        // Hospital employees assigned as Admin keep their personal Employee/Reviewer base role
        // while gaining is_system_admin = TRUE so they have both Employee and Admin dashboards.
        actualRole = ['imc', 'head_management'].includes(user.role) ? user.role : baseRole;
      }
      auditNewRole = 'system_admin';
      updateSql = `UPDATE users SET role = $1, is_system_admin = TRUE, updated_at = NOW() WHERE id = $2`;
    }
    await query(updateSql, [actualRole, user.id]);

    // Immediately invalidate existing JWTs when privileged access is actually downgraded/revoked
    const isRoleDowngrade =
      ((user.is_system_admin || user.is_imc_member || user.is_imc_lead || user.is_management_member) && targetRole === 'employee') ||
      (user.is_imc_lead && targetRole === 'imc') ||
      (targetRole === 'employee' && ['system_admin', 'imc', 'head_management'].includes(prevRole));
    if (isRoleDowngrade) {
      await bumpUserTokenVersion(user.id);
    }

    // Also sync role in master_employees table
    await query(`UPDATE master_employees SET role = $1 WHERE employee_id = $2`, [actualRole, user.employee_id]);

    await query(
      `INSERT INTO role_audit (employee_id, previous_role, new_role, changed_by)
       VALUES ($1, $2, $3, $4)`,
      [user.id, prevRole, auditNewRole, req.user.id]
    );

    await auditLog(req.user.id, 'ROLE_ASSIGNED', null, {
      targetEmployee: user.employee_id, prevRole, newRole: auditNewRole, targetRoleRequested: targetRole, departmentId
    }, req.ip);

    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to assign role.' });
  }
};

exports.getAuditActions = async (req, res) => {
  try {
    const result = await query(`SELECT DISTINCT action FROM audit_logs WHERE action IS NOT NULL ORDER BY action ASC`);
    res.json(result.rows.map(r => r.action));
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch audit actions' });
  }
};

function formatIstAuditTimestamp(dateVal) {
  if (!dateVal) return '';
  const d = dateVal instanceof Date ? dateVal : new Date(dateVal);
  if (Number.isNaN(d.getTime())) return String(dateVal);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  }).formatToParts(d);
  const get = (type) => parts.find((p) => p.type === type)?.value || '';
  const period = get('dayPeriod').toUpperCase();
  return `${get('day')}-${get('month')}-${get('year')}, ${get('hour')}:${get('minute')} ${period} IST`;
}

function formatIstIsoDate(dateVal = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(dateVal);
  const get = (type) => parts.find((p) => p.type === type)?.value || '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

exports.getAuditLogs = async (req, res) => {
  try {
    const { page = 1, limit = 50, action, dateFrom, dateTo, module: moduleFilter } = req.query;
    const offset = (page - 1) * limit;

    let where = '1=1';
    const params = [];
    let idx = 1;

    if (action) { where += ` AND al.action = $${idx++}`; params.push(action); }
    if (moduleFilter && ['ims', 'suo_moto', 'grievance', 'platform'].includes(String(moduleFilter).toLowerCase())) {
      where += ` AND COALESCE(al.module, 'ims') = $${idx++}`;
      params.push(String(moduleFilter).toLowerCase());
    }
    if (dateFrom) { where += ` AND al.created_at >= $${idx++}::date`; params.push(dateFrom); }
    if (dateTo) { where += ` AND al.created_at < ($${idx++}::date + INTERVAL '1 day')`; params.push(dateTo); }

    const result = await query(
      `SELECT al.id, al.user_id, al.incident_id, al.module, al.entity_id, al.action, al.details, al.ip_address,
              (al.created_at AT TIME ZONE 'Asia/Kolkata') AS created_at,
              u.full_name, u.employee_id, i.reference_id
       FROM audit_logs al
       LEFT JOIN users u ON u.id = al.user_id
       LEFT JOIN incidents i ON i.id = al.incident_id
       WHERE ${where}
       ORDER BY al.created_at DESC
       LIMIT $${idx++} OFFSET $${idx++}`,
      [...params, limit, offset]
    );

    const countResult = await query(
      `SELECT COUNT(*) FROM audit_logs al WHERE ${where}`,
      params
    );

    res.json({
      logs: result.rows,
      total: parseInt(countResult.rows[0].count),
      page: parseInt(page),
      totalPages: Math.ceil(parseInt(countResult.rows[0].count) / limit)
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch audit logs' });
  }
};

exports.exportAuditLogs = async (req, res) => {
  try {
    const { action, dateFrom, dateTo, module: moduleFilter } = req.query;

    let where = '1=1';
    const params = [];
    let idx = 1;

    if (action) { where += ` AND al.action = $${idx++}`; params.push(action); }
    if (dateFrom) { where += ` AND al.created_at >= $${idx++}::date`; params.push(dateFrom); }
    if (dateTo) { where += ` AND al.created_at < ($${idx++}::date + INTERVAL '1 day')`; params.push(dateTo); }
    if (moduleFilter && ['ims', 'suo_moto', 'grievance', 'platform'].includes(String(moduleFilter).toLowerCase())) {
      where += ` AND COALESCE(al.module, 'ims') = $${idx++}`;
      params.push(String(moduleFilter).toLowerCase());
    }

    const result = await query(
      `SELECT al.id, al.user_id, al.incident_id, COALESCE(al.module, 'ims') AS module, al.action, al.details, al.ip_address,
              (al.created_at AT TIME ZONE 'Asia/Kolkata') AS created_at,
              u.full_name, u.employee_id, i.reference_id
       FROM audit_logs al
       LEFT JOIN users u ON u.id = al.user_id
       LEFT JOIN incidents i ON i.id = al.incident_id
       WHERE ${where}
       ORDER BY al.created_at DESC`
      , params
    );

    const logs = result.rows;

    let csvContent = 'Timestamp (IST),User,Employee ID,Action,Incident Ref,IP Address,Details\n';
    
    logs.forEach(log => {
      const timestampIst = formatIstAuditTimestamp(log.created_at);
      const user = log.full_name || 'System';
      const empId = log.employee_id || 'N/A';
      const actionStr = log.action || 'UNKNOWN';
      const refId = log.reference_id || 'N/A';
      const ip = log.ip_address || 'N/A';
      const details = log.details ? JSON.stringify(log.details) : '';

      csvContent += [
        escapeCsvField(timestampIst),
        escapeCsvField(user),
        escapeCsvField(empId),
        escapeCsvField(actionStr),
        escapeCsvField(refId),
        escapeCsvField(ip),
        escapeCsvField(details)
      ].join(',') + '\n';
    });

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="audit_logs_${formatIstIsoDate()}.csv"`);
    res.send(csvContent);
  } catch (error) {
    console.error('Failed to export audit logs:', error);
    res.status(500).json({ error: 'Failed to export audit logs' });
  }
};

exports.getSystemAnalytics = async (req, res) => {
  try {
    const { dateFrom, dateTo } = req.query;
    const dateParams = [];
    const iDateClauses = [];
    const plainDateClauses = [];

    if (dateFrom) {
      dateParams.push(dateFrom);
      iDateClauses.push(`i.incident_date >= $${dateParams.length}::date`);
      plainDateClauses.push(`incident_date >= $${dateParams.length}::date`);
    }
    if (dateTo) {
      dateParams.push(dateTo);
      iDateClauses.push(`i.incident_date <= $${dateParams.length}::date`);
      plainDateClauses.push(`incident_date <= $${dateParams.length}::date`);
    }

    const iDateFilter = iDateClauses.length ? `AND ${iDateClauses.join(' AND ')}` : '';
    const plainDateFilter = plainDateClauses.length ? `AND ${plainDateClauses.join(' AND ')}` : '';
    const i2DateFilter = iDateFilter.replace(/\bi\.incident_date\b/g, 'i2.incident_date');
    const defaultTrendWindow = plainDateClauses.length ? plainDateFilter : `AND created_at >= NOW() - INTERVAL '12 months'`;

    const [
      incidentsByMonth, avgResolutionTime, byDepartment, byCategory,
      slaBreach, stalledIncidents, claimStats, kbCount,
      hodFeedbackStats
    ] = await Promise.all([
      query(`SELECT TO_CHAR(DATE_TRUNC('month', created_at), 'Mon YYYY') as month,
        DATE_TRUNC('month', created_at) as month_date, COUNT(*) as count
        FROM incidents WHERE status != 'withdrawn' ${defaultTrendWindow}
        GROUP BY DATE_TRUNC('month', created_at) ORDER BY month_date`, dateParams),

      query(`SELECT AVG(GREATEST(0, EXTRACT(EPOCH FROM (COALESCE(resolved_at, updated_at) - created_at)) / 3600.0)) as avg_hours,
        COUNT(*) as completed_count
        FROM incidents WHERE status IN ('resolved', 'closed') ${plainDateFilter}`, dateParams),

      query(`SELECT d.name, COUNT(DISTINCT i.id) as count
        FROM departments d
        JOIN incident_departments id ON id.department_id = d.id
        JOIN incidents i ON i.id = id.incident_id
        WHERE i.status != 'withdrawn' ${iDateFilter}
        GROUP BY d.name ORDER BY count DESC LIMIT 15`, dateParams),

      query(`SELECT COALESCE(ic.name, NULLIF(TRIM(i.incident_category), ''), 'Others') as name, COUNT(DISTINCT i.id) as count
        FROM incidents i
        LEFT JOIN incident_category_links icl ON icl.incident_id = i.id
        LEFT JOIN incident_categories ic ON ic.id = icl.category_id
        WHERE i.status != 'withdrawn' ${iDateFilter}
        GROUP BY 1 ORDER BY count DESC LIMIT 15`, dateParams),

      query(`SELECT COUNT(*) as sla_breach_count FROM incidents
        WHERE status NOT IN ('resolved', 'closed', 'withdrawn')
        AND created_at < NOW() - INTERVAL '7 days' ${plainDateFilter}`, dateParams),

      query(`SELECT status, COUNT(*) as count FROM incidents
        WHERE status NOT IN ('resolved', 'closed', 'withdrawn')
        AND updated_at < NOW() - INTERVAL '7 days' ${plainDateFilter}
        GROUP BY status`, dateParams),

      query(`SELECT COUNT(*) FILTER (WHERE is_active=TRUE) as active_claims,
        MAX(EXTRACT(EPOCH FROM (NOW()-claimed_at))/3600) FILTER (WHERE is_active=TRUE) as oldest_claim_hours
        FROM imc_claims`),

      query(`SELECT COUNT(*) as count FROM knowledge_base`),

      query(`
        SELECT
          COUNT(DISTINCT f.incident_id) FILTER (WHERE i.status != 'withdrawn') as given,
          (SELECT COUNT(*) FROM incidents i2
           WHERE i2.status NOT IN ('resolved', 'closed', 'withdrawn') ${i2DateFilter}
           AND NOT EXISTS (SELECT 1 FROM feedbacks f2 WHERE f2.incident_id = i2.id AND f2.role = 'hod')
          ) as pending
        FROM feedbacks f
        JOIN incidents i ON i.id = f.incident_id
        WHERE f.role = 'hod' ${iDateFilter}
      `, dateParams)
    ]);

    const completedCount = parseInt(avgResolutionTime.rows[0]?.completed_count || 0, 10);
    const rawAvgHours = avgResolutionTime.rows[0]?.avg_hours;
    const avgResolutionHours = completedCount > 0 && rawAvgHours !== null ? parseFloat(rawAvgHours).toFixed(1) : null;
    const rawOldestClaim = claimStats.rows[0]?.oldest_claim_hours;

    res.json({
      incidentsByMonth: incidentsByMonth.rows.map(r => ({ ...r, count: parseInt(r.count, 10) || 0 })),
      avgResolutionHours,
      byDepartment: byDepartment.rows.map(r => ({ ...r, count: parseInt(r.count, 10) || 0 })),
      byCategory: byCategory.rows.map(r => ({ ...r, count: parseInt(r.count, 10) || 0 })),
      slaBreach: parseInt(slaBreach.rows[0]?.sla_breach_count || 0, 10),
      stalledIncidents: stalledIncidents.rows.map(r => ({ ...r, count: parseInt(r.count, 10) || 0 })),
      activeClaims: parseInt(claimStats.rows[0]?.active_claims || 0, 10),
      oldestClaimHours: rawOldestClaim !== null && rawOldestClaim !== undefined ? parseFloat(rawOldestClaim).toFixed(1) : null,
      knowledgeBaseCount: parseInt(kbCount.rows[0]?.count || 0, 10),
      hodFeedbackPending: parseInt(hodFeedbackStats.rows[0]?.pending || 0, 10),
      hodFeedbackGiven: parseInt(hodFeedbackStats.rows[0]?.given || 0, 10)
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch analytics' });
  }
};

exports.getAllUsers = async (req, res) => {
  try {
    const { search, role, page = 1, limit = 20 } = req.query;
    const offset = (page - 1) * limit;
    let where = '1=1';
    const params = [];
    let idx = 1;

    if (search) {
      where += ` AND (full_name ILIKE $${idx} OR employee_id ILIKE $${idx})`;
      params.push(`%${search}%`);
      idx++;
    }
    if (role) {
      if (role === 'imc') {
        where += ` AND (role = 'imc' OR is_imc_member = TRUE)`;
      } else if (role === 'reviewer' || role === 'hod') {
        where += ` AND EXISTS (
          SELECT 1 FROM category_feedback_assignees cfa
          JOIN incident_categories ic ON ic.id = cfa.category_id
          WHERE cfa.user_id = users.id AND cfa.is_active = TRUE AND ic.is_active = TRUE
        )`;
      } else {
        where += ` AND role = $${idx++}`;
        params.push(role);
      }
    }

    const result = await query(
      `SELECT id, employee_id, full_name, email, phone, department, designation, role,
              is_imc_lead, is_imc_member, is_management_member, is_system_admin, last_sync, is_active,
              EXISTS (
                SELECT 1 FROM category_feedback_assignees cfa
                JOIN incident_categories ic ON ic.id = cfa.category_id
                WHERE cfa.user_id = users.id AND cfa.is_active = TRUE AND ic.is_active = TRUE
              ) AS is_reviewer
       FROM users WHERE ${where} ORDER BY full_name LIMIT $${idx++} OFFSET $${idx++}`,
      [...params, limit, offset]
    );

    const countResult = await query(
      `SELECT COUNT(*) FROM users WHERE ${where}`, params
    );

    res.json({
      users: result.rows,
      total: parseInt(countResult.rows[0].count),
      page: parseInt(page),
      totalPages: Math.ceil(parseInt(countResult.rows[0].count) / limit)
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch users' });
  }
};

exports.toggleUserActiveStatus = async (req, res) => {
  try {
    const { id } = req.params;
    if (!id) return res.status(400).json({ error: 'User ID is required' });

    const userRes = await query('SELECT id, employee_id, is_active FROM users WHERE id = $1', [id]);
    if (!userRes.rows.length) return res.status(404).json({ error: 'User not found' });

    if (String(userRes.rows[0].employee_id).trim() === '00000') {
      return res.status(400).json({ error: 'The root System Administrator account (00000) cannot be deactivated.' });
    }

    const newStatus = !userRes.rows[0].is_active;

    if (newStatus === true) {
      const hrmsRes = await query(
        `SELECT status, portal_access_disable_date FROM master_employees WHERE employee_id = $1 LIMIT 1`,
        [userRes.rows[0].employee_id]
      );
      if (hrmsRes.rows.length > 0) {
        const { status, portal_access_disable_date } = hrmsRes.rows[0];
        const disableDateStr = extractCalendarDate(portal_access_disable_date);
        if (['terminated', 'inactive', 'deleted'].includes(status)) {
          return res.status(400).json({
            error: `Cannot activate user: HRMS status is currently "${status}". Update employment status in OfficePortal first.`
          });
        }
        if (disableDateStr && disableDateStr <= getTodayDateString()) {
          return res.status(400).json({
            error: `Cannot activate user: OfficePortal portal access was disabled on ${disableDateStr}.`
          });
        }
      }
    }

    await query('UPDATE users SET is_active = $1, updated_at = NOW() WHERE id = $2', [newStatus, id]);

    if (newStatus === false) {
      await bumpUserTokenVersion(id);
    }

    await auditLog(req.user.id, 'USER_STATUS_TOGGLED', null, { targetUser: id, newStatus }, req.ip);

    res.json({ success: true, is_active: newStatus });
  } catch (error) {
    console.error('[POST /admin/users/:id/toggle-status] error:', error);
    res.status(500).json({ error: 'Failed to toggle status' });
  }
};

exports.getUserProfile = async (req, res) => {
  try {
    const { id } = req.params;
    
    // Validate user exists
    const userRes = await query('SELECT * FROM users WHERE id = $1', [id]);
    if (!userRes.rows.length) {
      return res.status(404).json({ error: 'User not found' });
    }
    const user = userRes.rows[0];

    // Fetch reported incidents
    const reportedRes = await query(
      `SELECT id, reference_id, incident_date, status, severity, incident_type, created_at 
       FROM incidents WHERE reporter_id = $1 ORDER BY created_at DESC`,
      [id]
    );

    // Fetch responsible incidents (investigator or training required)
    const responsibleRes = await query(
      `SELECT i.id, i.reference_id, i.incident_date, i.status, i.severity, i.incident_type, 'Investigator' as role_type, i.created_at
       FROM incidents i JOIN investigators inv ON inv.incident_id = i.id WHERE inv.investigator_id = $1
       UNION
       SELECT i.id, i.reference_id, i.incident_date, i.status, i.severity, i.incident_type, 'Training Required' as role_type, i.created_at
       FROM incidents i JOIN training_records tr ON tr.incident_id = i.id WHERE tr.employee_id = $1
       ORDER BY created_at DESC`,
      [id]
    );

    // Fetch category-mapped incidents strictly for assigned Reviewers
    let departmentIncidents = [];
    let assignedCategories = [];

    const assignedCatRes = await query(
      `SELECT ic.id, ic.name
       FROM category_feedback_assignees cfa
       JOIN incident_categories ic ON ic.id = cfa.category_id
       WHERE cfa.user_id = $1 AND cfa.is_active = TRUE AND ic.is_active = TRUE
       ORDER BY ic.name ASC`,
      [id]
    );
    assignedCategories = assignedCatRes.rows.map(r => r.name);

    if (assignedCategories.length > 0) {
      const deptRes = await query(
        `SELECT DISTINCT i.id, i.reference_id, i.incident_date, i.status, i.severity, i.incident_type,
                ic.name as dept_name, i.created_at
         FROM incidents i
         JOIN incident_category_links icl ON icl.incident_id = i.id
         JOIN incident_categories ic ON ic.id = icl.category_id
         JOIN category_feedback_assignees cfa ON cfa.category_id = icl.category_id AND cfa.user_id = $1 AND cfa.is_active = TRUE
         WHERE ic.is_active = TRUE
         ORDER BY i.created_at DESC`,
        [id]
      );
      departmentIncidents = deptRes.rows;
    }

    res.json({
      reportedIncidents: reportedRes.rows,
      responsibleIncidents: responsibleRes.rows,
      departmentIncidents,
      managedDepartments: assignedCategories,
      assignedCategories
    });
  } catch (error) {
    console.error('[GET /admin/users/:id/profile] error:', error);
    res.status(500).json({ error: 'Failed to fetch user profile' });
  }
};

exports.getSystemAdmins = async (req, res) => {
  try {
    const result = await query(
      `SELECT id, employee_id, full_name, email, department, designation, role, is_system_admin, last_sync
       FROM users WHERE role = 'system_admin' OR is_system_admin = TRUE ORDER BY full_name`
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch system admins' });
  }
};

exports.getRoleAudit = async (req, res) => {
  try {
    const hasPageParam = req.query.page !== undefined || req.query.limit !== undefined;
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.max(1, Math.min(200, parseInt(req.query.limit, 10) || (hasPageParam ? 20 : 100)));
    const offset = (page - 1) * limit;

    const [result, countResult] = await Promise.all([
      query(
        `SELECT ra.id, ra.previous_role, ra.new_role, ra.changed_by,
                (ra.created_at AT TIME ZONE 'Asia/Kolkata') AS created_at,
                u.full_name as employee_name, u.employee_id,
                c.full_name as changed_by_name
         FROM role_audit ra
         JOIN users u ON u.id = ra.employee_id
         JOIN users c ON c.id = ra.changed_by
         ORDER BY ra.created_at DESC
         LIMIT $1 OFFSET $2`,
        [limit, offset]
      ),
      query(
        `SELECT COUNT(*) FROM role_audit ra
         JOIN users u ON u.id = ra.employee_id
         JOIN users c ON c.id = ra.changed_by`
      )
    ]);

    if (!hasPageParam) {
      return res.json(result.rows);
    }

    const total = parseInt(countResult.rows[0]?.count || '0', 10);
    return res.json({
      logs: result.rows,
      total,
      page,
      totalPages: Math.max(1, Math.ceil(total / limit))
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch role audit' });
  }
};

const SHARED_LOGIN_RETIRED_RESPONSE = {
  error: 'Shared committee logins have been retired. Please sign in with your individual Employee ID and switch roles.',
  code: 'SHARED_LOGIN_RETIRED'
};

exports.requestPasswordChangeOtp = async (req, res) => {
  return res.status(410).json(SHARED_LOGIN_RETIRED_RESPONSE);
};

exports.updateRoleCredentials = async (req, res) => {
  return res.status(410).json(SHARED_LOGIN_RETIRED_RESPONSE);
};

exports.getManagementMembers = async (req, res) => {
  try {
    const result = await query(
      `SELECT id, employee_id, full_name, email, department, designation, role, is_management_member, last_sync
       FROM users WHERE role = 'head_management' OR is_management_member = TRUE ORDER BY full_name`
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch management members' });
  }
};

exports.removeManagementRole = async (req, res) => {
  return revokeCommitteeAccess(req, res, req.params.id || req.body.employeeId || req.body.id, 'head_management');
};

// =============================================
// INCIDENT CATEGORY -> CONCERNED STAFF MAPPING
// =============================================
const normalizeCategoryTypes = (rawTypes = []) => {
  const inputList = Array.isArray(rawTypes) ? rawTypes : [];
  const seen = new Set();
  const ordered = [];
  for (const raw of inputList) {
    const clean = String(raw || '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (key === 'others' || seen.has(key)) continue;
    seen.add(key);
    ordered.push(clean);
  }
  ordered.push('Others');
  return ordered;
};

exports.getCategoryMappings = async (req, res) => {
  try {
    const includeArchived = ['true', '1', 'yes'].includes(String(req.query.includeArchived || '').toLowerCase());
    const whereClause = includeArchived ? '' : 'WHERE ic.is_active = TRUE';

    const result = await query(`
      SELECT
        ic.id,
        ic.name,
        ic.is_active,
        ic.created_at,
        COALESCE(
          (SELECT ARRAY_AGG(ict.name ORDER BY ict.sort_order ASC, ict.name ASC)
           FROM incident_category_types ict WHERE ict.category_id = ic.id),
          ARRAY['Others']::varchar[]
        ) AS incident_types,
        (
          SELECT COUNT(DISTINCT inc_ref.inc_id)::int
          FROM (
            SELECT icl.incident_id AS inc_id FROM incident_category_links icl WHERE icl.category_id = ic.id
            UNION
            SELECT f.incident_id AS inc_id FROM feedbacks f WHERE f.category_id = ic.id
            UNION
            SELECT i.id AS inc_id FROM incidents i WHERE LOWER(TRIM(COALESCE(i.incident_category, ''))) = LOWER(TRIM(ic.name))
          ) inc_ref
        ) AS incident_count,
        COALESCE(
          (SELECT json_agg(
            json_build_object(
              'mapping_id', cfa.id,
              'user_id', u.id,
              'employee_id', u.employee_id,
              'full_name', u.full_name,
              'designation', u.designation,
              'department', u.department,
              'email', u.email,
              'phone', u.phone,
              'is_active', u.is_active
            ) ORDER BY cfa.created_at ASC
          )
          FROM category_feedback_assignees cfa
          JOIN users u ON u.id = cfa.user_id
          WHERE cfa.category_id = ic.id AND cfa.is_active = TRUE),
          '[]'::json
        ) AS assignees
      FROM incident_categories ic
      ${whereClause}
      ORDER BY ic.is_active DESC, ic.name ASC
    `);

    const rows = result.rows.map(row => {
      const primary = Array.isArray(row.assignees) && row.assignees.length > 0 ? row.assignees[0] : null;
      return {
        ...row,
        assigned_user_id: primary?.user_id || null,
        assigned_staff_name: primary?.full_name || null,
        assigned_employee_id: primary?.employee_id || null,
        assigned_designation: primary?.designation || null,
        assigned_department: primary?.department || null,
        assigned_email: primary?.email || null,
        assigned_phone: primary?.phone || null,
        mapping_id: primary?.mapping_id || null
      };
    });

    res.json(rows);
  } catch (error) {
    console.error('Error fetching category mappings:', error);
    res.status(500).json({ error: 'Failed to fetch incident category mappings.' });
  }
};

exports.createCategory = async (req, res) => {
  const client = await getClient();
  try {
    const cleanName = String(req.body?.name || '').trim();
    if (!cleanName || cleanName.length > 120) {
      return res.status(400).json({ error: 'Category name is required and must be at most 120 characters.' });
    }

    const existing = await query(
      `SELECT id, name, is_active FROM incident_categories WHERE LOWER(TRIM(name)) = LOWER($1) LIMIT 1`,
      [cleanName]
    );
    if (existing.rows.length > 0) {
      const match = existing.rows[0];
      if (!match.is_active) {
        return res.status(409).json({
          error: `An archived category named "${match.name}" already exists. Filter by Archived to restore it instead.`
        });
      }
      return res.status(409).json({ error: `Category "${match.name}" already exists.` });
    }

    const types = normalizeCategoryTypes(req.body?.incidentTypes || req.body?.incident_types);

    await client.query('BEGIN');
    const catRes = await client.query(
      `INSERT INTO incident_categories (name, is_active) VALUES ($1, TRUE) RETURNING id, name, is_active`,
      [cleanName]
    );
    const category = catRes.rows[0];

    for (let i = 0; i < types.length; i++) {
      const sortOrder = types[i] === 'Others' ? 999 : i + 1;
      await client.query(
        `INSERT INTO incident_category_types (category_id, name, sort_order) VALUES ($1, $2, $3)
         ON CONFLICT (category_id, name) DO NOTHING`,
        [category.id, types[i], sortOrder]
      );
    }
    await client.query('COMMIT');

    await auditLog(req.user.id, 'CATEGORY_CREATED', null, {
      categoryId: category.id,
      name: category.name,
      incidentTypes: types
    }, req.ip);

    res.status(201).json({
      success: true,
      category: { ...category, incident_types: types, incident_count: 0, assignees: [] },
      message: `Category "${category.name}" created with ${types.length} incident type(s).`
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Error in createCategory:', error);
    res.status(500).json({ error: 'Failed to create incident category.' });
  } finally {
    client.release();
  }
};

exports.updateCategory = async (req, res) => {
  const client = await getClient();
  try {
    const categoryId = parseInt(req.params.id, 10);
    if (!Number.isInteger(categoryId) || categoryId <= 0) {
      return res.status(400).json({ error: 'Invalid category ID.' });
    }

    const existingRes = await query(`SELECT id, name, is_active FROM incident_categories WHERE id = $1`, [categoryId]);
    if (!existingRes.rows.length) {
      return res.status(404).json({ error: 'Incident category not found.' });
    }
    const oldCategory = existingRes.rows[0];

    const cleanName = req.body?.name !== undefined ? String(req.body.name || '').trim() : oldCategory.name;
    if (!cleanName || cleanName.length > 120) {
      return res.status(400).json({ error: 'Category name is required and must be at most 120 characters.' });
    }

    const duplicateRes = await query(
      `SELECT id, name FROM incident_categories WHERE LOWER(TRIM(name)) = LOWER($1) AND id != $2 LIMIT 1`,
      [cleanName, categoryId]
    );
    if (duplicateRes.rows.length > 0) {
      return res.status(409).json({ error: `Another category named "${duplicateRes.rows[0].name}" already exists.` });
    }

    const hasTypesInput = Array.isArray(req.body?.incidentTypes) || Array.isArray(req.body?.incident_types);
    const types = hasTypesInput
      ? normalizeCategoryTypes(req.body.incidentTypes || req.body.incident_types)
      : null;

    await client.query('BEGIN');

    if (cleanName !== oldCategory.name) {
      await client.query(`UPDATE incident_categories SET name = $1 WHERE id = $2`, [cleanName, categoryId]);

      // Sync stored summary category string across linked historical incidents
      await client.query(
        `UPDATE incidents i
         SET incident_category = sub.cat_str, updated_at = NOW()
         FROM (
           SELECT icl.incident_id, STRING_AGG(ic.name, ', ' ORDER BY ic.name ASC) AS cat_str
           FROM incident_category_links icl
           JOIN incident_categories ic ON ic.id = icl.category_id
           WHERE icl.incident_id IN (SELECT incident_id FROM incident_category_links WHERE category_id = $1)
           GROUP BY icl.incident_id
         ) sub
         WHERE i.id = sub.incident_id`,
        [categoryId]
      );

      // Also sync any legacy unlinked rows matching exact old category name
      await client.query(
        `UPDATE incidents SET incident_category = $1, updated_at = NOW()
         WHERE LOWER(TRIM(COALESCE(incident_category, ''))) = LOWER(TRIM($2))
           AND NOT EXISTS (SELECT 1 FROM incident_category_links icl WHERE icl.incident_id = incidents.id)`,
        [cleanName, oldCategory.name]
      );
    }

    if (types) {
      await client.query(`DELETE FROM incident_category_types WHERE category_id = $1`, [categoryId]);
      for (let i = 0; i < types.length; i++) {
        const sortOrder = types[i] === 'Others' ? 999 : i + 1;
        await client.query(
          `INSERT INTO incident_category_types (category_id, name, sort_order) VALUES ($1, $2, $3)`,
          [categoryId, types[i], sortOrder]
        );
      }
    }

    await client.query('COMMIT');

    await auditLog(req.user.id, 'CATEGORY_UPDATED', null, {
      categoryId,
      oldName: oldCategory.name,
      newName: cleanName,
      ...(types ? { incidentTypes: types } : {})
    }, req.ip);

    res.json({
      success: true,
      message: cleanName !== oldCategory.name
        ? `Category renamed to "${cleanName}" and synced across historical incidents.`
        : `Updated "${cleanName}" successfully.`
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Error in updateCategory:', error);
    res.status(500).json({ error: 'Failed to update incident category.' });
  } finally {
    client.release();
  }
};

exports.deleteOrArchiveCategory = async (req, res) => {
  const client = await getClient();
  try {
    const categoryId = parseInt(req.params.id, 10);
    if (!Number.isInteger(categoryId) || categoryId <= 0) {
      return res.status(400).json({ error: 'Invalid category ID.' });
    }

    const existingRes = await query(`SELECT id, name, is_active FROM incident_categories WHERE id = $1`, [categoryId]);
    if (!existingRes.rows.length) {
      return res.status(404).json({ error: 'Incident category not found.' });
    }
    const category = existingRes.rows[0];

    const countRes = await query(
      `SELECT COUNT(DISTINCT inc_ref.inc_id)::int AS cnt
       FROM (
         SELECT icl.incident_id AS inc_id FROM incident_category_links icl WHERE icl.category_id = $1
         UNION
         SELECT f.incident_id AS inc_id FROM feedbacks f WHERE f.category_id = $1
         UNION
         SELECT i.id AS inc_id FROM incidents i WHERE LOWER(TRIM(COALESCE(i.incident_category, ''))) = LOWER(TRIM($2))
       ) inc_ref`,
      [categoryId, category.name]
    );
    const incidentCount = countRes.rows[0]?.cnt || 0;

    await client.query('BEGIN');

    if (incidentCount === 0) {
      await client.query(`DELETE FROM incident_categories WHERE id = $1`, [categoryId]);
      await client.query('COMMIT');

      await auditLog(req.user.id, 'CATEGORY_DELETED', null, {
        categoryId,
        name: category.name
      }, req.ip);

      return res.json({
        success: true,
        action: 'deleted',
        incidentCount: 0,
        message: `Category "${category.name}" had zero linked incidents and was permanently deleted.`
      });
    }

    await client.query(`UPDATE incident_categories SET is_active = FALSE WHERE id = $1`, [categoryId]);
    await client.query(
      `UPDATE category_feedback_assignees SET is_active = FALSE, updated_at = NOW() WHERE category_id = $1 AND is_active = TRUE`,
      [categoryId]
    );
    await client.query('COMMIT');

    await auditLog(req.user.id, 'CATEGORY_ARCHIVED', null, {
      categoryId,
      name: category.name,
      incidentCount
    }, req.ip);

    res.json({
      success: true,
      action: 'archived',
      incidentCount,
      message: `Category "${category.name}" is linked to ${incidentCount} incident(s), so it was archived and its reviewers were unassigned (historical data preserved).`
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Error in deleteOrArchiveCategory:', error);
    res.status(500).json({ error: 'Failed to remove incident category.' });
  } finally {
    client.release();
  }
};

exports.restoreCategory = async (req, res) => {
  try {
    const categoryId = parseInt(req.params.id, 10);
    if (!Number.isInteger(categoryId) || categoryId <= 0) {
      return res.status(400).json({ error: 'Invalid category ID.' });
    }

    const resUpdate = await query(
      `UPDATE incident_categories SET is_active = TRUE WHERE id = $1 RETURNING id, name`,
      [categoryId]
    );
    if (!resUpdate.rows.length) {
      return res.status(404).json({ error: 'Incident category not found.' });
    }

    const cat = resUpdate.rows[0];
    await auditLog(req.user.id, 'CATEGORY_RESTORED', null, {
      categoryId: cat.id,
      name: cat.name
    }, req.ip);

    res.json({
      success: true,
      message: `Category "${cat.name}" restored to active status.`
    });
  } catch (error) {
    console.error('Error in restoreCategory:', error);
    res.status(500).json({ error: 'Failed to restore incident category.' });
  }
};

exports.mapCategoryFeedbackStaff = async (req, res) => {
  const client = await getClient();
  try {
    const { categoryId, categoryName, employeeId, replaceExisting = true } = req.body || {};
    if ((!categoryId && !categoryName) || !employeeId) {
      return res.status(400).json({ error: 'Incident category and Employee ID are required.' });
    }

    // Verify employee exists and is NOT terminated/inactive/deleted in HRMS
    const masterCheck = await query(
      `SELECT employee_id, name, status, portal_access_disable_date
       FROM master_employees
       WHERE UPPER(employee_id) = UPPER($1) OR id::text = $1
       LIMIT 1`,
      [String(employeeId).trim()]
    );
    if (masterCheck.rows.length > 0) {
      const m = masterCheck.rows[0];
      if (isEmployeeLockedOut(m.status, m.portal_access_disable_date)) {
        return res.status(400).json({
          error: `Cannot assign ${m.name} (${m.employee_id}): employment or portal access is marked inactive/terminated in HRMS.`
        });
      }
    }

    // Provision skeleton user if needed WITHOUT forcing role = 'hod' (any active staff can review)
    const user = await getOrCreateUserFromMaster(employeeId, 'employee');
    if (!user) {
      return res.status(404).json({ error: 'Employee not found in hospital directory. Please verify the Employee ID.' });
    }
    if (user.is_active === false) {
      return res.status(400).json({ error: `Cannot assign ${user.full_name} (${user.employee_id}): account is deactivated.` });
    }

    const catRes = categoryId
      ? await query(`SELECT id, name FROM incident_categories WHERE id = $1 AND is_active = TRUE`, [categoryId])
      : await query(`SELECT id, name FROM incident_categories WHERE LOWER(TRIM(name)) = LOWER(TRIM($1)) AND is_active = TRUE`, [categoryName]);
    if (!catRes.rows.length) {
      return res.status(404).json({ error: 'Incident category not found.' });
    }
    const category = catRes.rows[0];

    await client.query('BEGIN');

    if (replaceExisting !== false) {
      await client.query(
        `UPDATE category_feedback_assignees
         SET is_active = FALSE, updated_at = NOW()
         WHERE category_id = $1 AND user_id != $2 AND is_active = TRUE`,
        [category.id, user.id]
      );
    }

    const upsertRes = await client.query(
      `INSERT INTO category_feedback_assignees (category_id, user_id, assigned_by, is_active, updated_at)
       VALUES ($1, $2, $3, TRUE, NOW())
       ON CONFLICT (category_id, user_id)
       DO UPDATE SET is_active = TRUE, assigned_by = EXCLUDED.assigned_by, updated_at = NOW()
       RETURNING id`,
      [category.id, user.id, req.user.id]
    );

    await client.query('COMMIT');

    await auditLog(req.user.id, 'CATEGORY_FEEDBACK_STAFF_MAPPED', null, {
      categoryId: category.id,
      categoryName: category.name,
      mappingId: upsertRes.rows[0]?.id,
      targetEmployee: user.employee_id,
      targetName: user.full_name,
      replaceExisting: replaceExisting !== false
    }, req.ip);

    res.json({
      success: true,
      mappingId: upsertRes.rows[0]?.id,
      message: `Assigned ${user.full_name} (${user.employee_id}) to handle feedback for "${category.name}".`
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Error in mapCategoryFeedbackStaff:', error);
    res.status(500).json({ error: 'Failed to assign feedback staff for incident category.' });
  } finally {
    client.release();
  }
};

exports.removeCategoryFeedbackStaff = async (req, res) => {
  try {
    const { id } = req.params;
    const { categoryId, userId } = req.query;

    let deletedRows = [];
    if (id && id !== 'by-category') {
      const delRes = await query(
        `DELETE FROM category_feedback_assignees WHERE id = $1 RETURNING id, category_id, user_id`,
        [id]
      );
      deletedRows = delRes.rows;
    } else if (categoryId && userId) {
      const delRes = await query(
        `DELETE FROM category_feedback_assignees WHERE category_id = $1 AND user_id = $2 RETURNING id, category_id, user_id`,
        [categoryId, userId]
      );
      deletedRows = delRes.rows;
    } else if (categoryId) {
      const delRes = await query(
        `DELETE FROM category_feedback_assignees WHERE category_id = $1 RETURNING id, category_id, user_id`,
        [categoryId]
      );
      deletedRows = delRes.rows;
    } else {
      return res.status(400).json({ error: 'Mapping ID or categoryId is required.' });
    }

    if (!deletedRows.length) {
      return res.status(404).json({ error: 'Category staff mapping not found.' });
    }

    await auditLog(req.user.id, 'CATEGORY_FEEDBACK_STAFF_REMOVED', null, {
      mappingId: id,
      categoryId: deletedRows[0].category_id,
      removedCount: deletedRows.length
    }, req.ip);

    res.json({ success: true, message: 'Removed assigned feedback staff from incident category.' });
  } catch (error) {
    console.error('Error in removeCategoryFeedbackStaff:', error);
    res.status(500).json({ error: 'Failed to remove feedback staff from incident category.' });
  }
};

exports.mapDepartmentLeader = async (req, res) => {
  const client = await getClient();
  try {
    const { departmentId, employeeId } = req.body;
    if (!departmentId || !employeeId) {
      return res.status(400).json({ error: 'Department and Employee ID are required.' });
    }

    const user = await getOrCreateUserFromMaster(employeeId, 'employee');
    if (!user) {
      return res.status(404).json({ error: 'Employee not found in hospital directory. Please verify the Employee ID.' });
    }

    const deptRes = await query(`SELECT id, name FROM departments WHERE id = $1`, [departmentId]);
    if (!deptRes.rows.length) {
      return res.status(404).json({ error: 'Department not found.' });
    }
    const deptName = deptRes.rows[0].name;

    await client.query('BEGIN');

    await client.query(
      `UPDATE departments
       SET assigned_user_id = $1, hod_user_id = $1, incharge_user_id = NULL, asst_coo_user_id = NULL
       WHERE id = $2`,
      [user.id, departmentId]
    );

    // Deactivate previous ghost department reviewers for this department before assigning the new one
    await client.query(
      `UPDATE department_reviewers
       SET is_active = FALSE, updated_at = NOW()
       WHERE department_id = $1 AND user_id != $2 AND is_active = TRUE`,
      [departmentId, user.id]
    );

    await client.query(`
      INSERT INTO department_reviewers (user_id, department_id, reviewer_role, is_active, assigned_by, updated_at)
      VALUES ($1, $2, 'Department Reviewer', true, $3, NOW())
      ON CONFLICT (user_id, department_id, reviewer_role)
      DO UPDATE SET is_active = true, updated_at = NOW()
    `, [user.id, departmentId, req.user.id]);

    await client.query('COMMIT');

    await auditLog(req.user.id, 'DEPARTMENT_FEEDBACK_STAFF_MAPPED', null, {
      departmentId, deptName, targetEmployee: user.employee_id, targetName: user.full_name
    }, req.ip);

    res.json({
      success: true,
      message: `Successfully assigned ${user.full_name} (${user.employee_id}) as department reviewer for ${deptName}.`
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Error in mapDepartmentLeader:', error);
    res.status(500).json({ error: 'Failed to assign department feedback staff.' });
  } finally {
    client.release();
  }
};

exports.removeDepartmentLeader = async (req, res) => {
  const client = await getClient();
  try {
    const { departmentId } = req.body;
    if (!departmentId) {
      return res.status(400).json({ error: 'Department ID is required.' });
    }

    const deptRes = await query(
      `SELECT id, name, COALESCE(assigned_user_id, hod_user_id) as current_leader_id
       FROM departments WHERE id = $1`,
      [departmentId]
    );
    if (!deptRes.rows.length) {
      return res.status(404).json({ error: 'Department not found.' });
    }

    const deptName = deptRes.rows[0].name;
    const currentLeaderId = deptRes.rows[0].current_leader_id;

    if (!currentLeaderId) {
      return res.status(400).json({ error: `No staff member is currently mapped for ${deptName}.` });
    }

    await client.query('BEGIN');

    await client.query(
      `UPDATE departments
       SET assigned_user_id = NULL, hod_user_id = NULL, incharge_user_id = NULL, asst_coo_user_id = NULL
       WHERE id = $1`,
      [departmentId]
    );

    await client.query(
      `UPDATE department_reviewers
       SET is_active = FALSE, updated_at = NOW()
       WHERE department_id = $1 AND is_active = TRUE`,
      [departmentId]
    );

    await client.query('COMMIT');

    await auditLog(req.user.id, 'DEPARTMENT_FEEDBACK_STAFF_REMOVED', null, {
      departmentId, deptName
    }, req.ip);

    res.json({ success: true, message: `Successfully unassigned feedback staff from ${deptName}.` });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Error in removeDepartmentLeader:', error);
    res.status(500).json({ error: 'Failed to remove department feedback staff.' });
  } finally {
    client.release();
  }
};

exports.createDepartment = async (req, res) => {
  return res.status(405).json({
    error: 'Manual department creation is disabled. Departments are synchronized exclusively from OfficePortal HRMS API.',
    code: 'HRMS_MANAGED_READ_ONLY'
  });
};

exports.deleteDepartment = async (req, res) => {
  try {
    const departmentId = req.params.id;
    if (!departmentId) {
      return res.status(400).json({ error: 'Department ID is required.' });
    }

    const deptRes = await query(`SELECT id, name, is_hrms_synced FROM departments WHERE id = $1`, [departmentId]);
    if (!deptRes.rows.length) {
      return res.status(404).json({ error: 'Department not found.' });
    }
    if (deptRes.rows[0].is_hrms_synced) {
      return res.status(405).json({
        error: 'Departments synchronized from OfficePortal HRMS cannot be deleted manually. Manage departments in OfficePortal HRMS.',
        code: 'HRMS_MANAGED_READ_ONLY'
      });
    }
    const deptName = deptRes.rows[0].name;

    // Check references across incidents, feedbacks, responsible persons, knowledge base
    const refCheck = await query(
      `SELECT 
         (SELECT COUNT(*) FROM incident_departments WHERE department_id = $1) as incident_count,
         (SELECT COUNT(*) FROM feedbacks WHERE department_id = $1) as feedback_count,
         (SELECT COUNT(*) FROM incident_responsible_employees WHERE department_id = $1) as resp_count,
         (SELECT COUNT(*) FROM knowledge_base WHERE department_id = $1) as kb_count`,
      [departmentId]
    );
    const incidentCount = parseInt(refCheck.rows[0]?.incident_count || 0, 10);
    const feedbackCount = parseInt(refCheck.rows[0]?.feedback_count || 0, 10);
    const respCount = parseInt(refCheck.rows[0]?.resp_count || 0, 10);
    const kbCount = parseInt(refCheck.rows[0]?.kb_count || 0, 10);
    const totalRefs = incidentCount + feedbackCount + respCount + kbCount;

    if (totalRefs > 0) {
      return res.status(400).json({
        error: `Cannot delete department "${deptName}" because it is linked to ${totalRefs} historical incident record(s). You can unassign its feedback staff instead to prevent future feedback authorization.`
      });
    }

    await query(`DELETE FROM departments WHERE id = $1`, [departmentId]);

    await auditLog(req.user.id, 'DEPARTMENT_DELETED', null, {
      departmentId,
      departmentName: deptName
    }, req.ip);

    res.json({
      success: true,
      message: `Department "${deptName}" has been successfully deleted.`
    });
  } catch (error) {
    console.error('Error in deleteDepartment:', error);
    res.status(500).json({ error: 'Failed to delete department.' });
  }
};

exports.getSystemHealth = async (req, res) => {
  try {
    const dbStart = Date.now();
    await query('SELECT 1');
    const dbLatency = Date.now() - dbStart;

    res.json({
      status: 'healthy',
      timestamp: new Date().toISOString(),
      services: {
        database: { status: 'up', latencyMs: dbLatency },
        storage: { status: 'up', provider: 'Local / R2 Ready' },
        email: { status: process.env.SMTP_HOST ? 'configured' : 'mocked/console' },
        redis: { status: 'optional/fallback' }
      },
      system: {
        uptimeSeconds: Math.floor(process.uptime()),
        memoryUsageMb: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
        nodeVersion: process.version
      }
    });
  } catch (error) {
    res.status(500).json({ status: 'degraded', error: error.message });
  }
};

exports.getMasterData = async (req, res) => {
  try {
    const [depts, mainLocs, subLocs, desigs, empTypes] = await Promise.all([
      query('SELECT * FROM departments WHERE is_hrms_synced = TRUE ORDER BY name'),
      query('SELECT * FROM main_locations ORDER BY name'),
      query('SELECT * FROM sub_locations ORDER BY name'),
      query(`
        SELECT DISTINCT name AS title
        FROM (
          SELECT TRIM(name) AS name FROM hrms_job_titles WHERE name IS NOT NULL AND TRIM(name) != ''
          UNION
          SELECT TRIM(designation) AS name FROM master_employees WHERE designation IS NOT NULL AND TRIM(designation) != '' AND office_portal_id IS NOT NULL
        ) t
        ORDER BY title ASC
      `),
      query('SELECT employment_type_id, name FROM hrms_employment_types WHERE name IS NOT NULL ORDER BY name ASC')
    ]);
    res.json({
      departments: depts.rows,
      mainLocations: mainLocs.rows,
      subLocations: subLocs.rows,
      designations: desigs.rows,
      employmentTypes: empTypes.rows
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch master data' });
  }
};

exports.searchEmployeeProfile = async (req, res) => {
  try {
    const term = (req.query.q || req.query.query || '').trim();
    if (!term) {
      return res.status(400).json({ error: 'Search query is required' });
    }

    const isPrivileged = isPrivilegedRole(req.user);
    // Strict least-privilege: only privileged governance/admin roles may query terminated staff
    const includeTerminated = isPrivileged && req.query.include_terminated === 'true';
    const statusCondition = includeTerminated
      ? ''
      : "AND COALESCE(m.status, 'active') NOT IN ('terminated', 'inactive', 'deleted')";

    // Search both master_employees and users using pg_trgm and indexes, prioritizing exact employee_id match
    const userResult = await query(
      `SELECT * FROM (
         SELECT DISTINCT ON (COALESCE(u.employee_id, m.employee_id))
           COALESCE(u.id::text, m.id::text) as id,
           COALESCE(u.employee_id, m.employee_id) as employee_id,
           COALESCE(u.full_name, m.name) as full_name,
           COALESCE(u.email, m.email) as email,
           COALESCE(u.phone, m.phone) as phone,
           COALESCE(u.department, m.department) as department,
           COALESCE(u.designation, m.designation) as designation,
           COALESCE(u.role, m.role, 'employee') as role,
           COALESCE(m.status, 'active') as status,
           m.office_location,
           m.employment_type_name,
           m.manager_id,
           mgr.name as manager_name,
           mgr.employee_id as manager_employee_id,
           m.notice_period_end_date,
           m.portal_access_disable_date,
           COALESCE(u.is_imc_member, false) as is_imc_member,
           COALESCE(u.is_imc_lead, false) as is_imc_lead,
           CASE WHEN u.id IS NOT NULL THEN true ELSE false END as is_registered
         FROM master_employees m
         FULL OUTER JOIN users u ON u.employee_id = m.employee_id
         LEFT JOIN master_employees mgr ON m.manager_id IS NOT NULL AND mgr.office_portal_id = m.manager_id::text
         WHERE (
           COALESCE(u.employee_id, m.employee_id) ILIKE $1 
           OR COALESCE(u.full_name, m.name) ILIKE $2
           OR COALESCE(u.department, m.department) ILIKE $3
           OR COALESCE(u.designation, m.designation) ILIKE $3
         )
         ${statusCondition}
         ORDER BY COALESCE(u.employee_id, m.employee_id), COALESCE(u.full_name, m.name) ASC
       ) sub
       ORDER BY (LOWER(sub.employee_id) = LOWER($4)) DESC, sub.full_name ASC
       LIMIT 20`,
      [`%${term}%`, `%${term}%`, `%${term}%`, term]
    );

    if (userResult.rows.length === 0) {
      if (req.query.strict === 'true') {
        return res.status(404).json({ error: 'Employee not found' });
      }
      return res.json({ employees: [], selectedEmployee: null });
    }

    // Regular employees and HODs receive minimal directory fields only (no PII or incident history)
    if (!isPrivileged) {
      const minimalEmployees = userResult.rows.map((row) => ({
        id: row.id,
        employee_id: row.employee_id,
        full_name: row.full_name,
        department: row.department,
        designation: row.designation,
        status: row.status
      }));

      return res.json({
        employees: minimalEmployees,
        selectedEmployee: minimalEmployees[0] || null
      });
    }

    const user = userResult.rows[0];

    // Fetch reported incidents if user exists in users table (privileged roles only)
    let recentIncidents = [];
    let totalIncidents = 0;
    if (user.id && user.is_registered) {
      const incPage = Math.max(1, parseInt(req.query.incidents_page, 10) || 1);
      const incLimit = Math.max(1, Math.min(100, parseInt(req.query.incidents_limit, 10) || 50));
      const incOffset = (incPage - 1) * incLimit;

      const incidentsResult = await query(
        `SELECT id, reference_id, incident_date, incident_category, incident_type, severity, status, created_at 
         FROM incidents 
         WHERE reporter_id = $1 
         ORDER BY created_at DESC 
         LIMIT $2 OFFSET $3`,
        [user.id, incLimit, incOffset]
      );
      recentIncidents = incidentsResult.rows;

      const countResult = await query(
        `SELECT COUNT(*) FROM incidents WHERE reporter_id = $1`,
        [user.id]
      );
      totalIncidents = parseInt(countResult.rows[0]?.count || 0);
    }

    res.json({
      employees: userResult.rows,
      selectedEmployee: {
        ...user,
        totalIncidentsReported: totalIncidents,
        recentIncidents
      }
    });
  } catch (error) {
    console.error('Error searching employee:', error);
    res.status(500).json({ error: 'Failed to search employee' });
  }
};


exports.getAllAttachments = async (req, res) => {
  try {
    const queryStr = `
      SELECT a.id, a.incident_id, a.meeting_id, a.uploader_id, a.stage, a.original_filename, a.stored_filename, a.file_size, a.mime_type, a.created_at,
             COALESCE(i.reference_id, m.meeting_ref, 'GENERAL') AS reference_id,
             COALESCE(i.incident_date, m.meeting_date) AS incident_date,
             u.full_name AS uploader_name
      FROM attachments a
      LEFT JOIN incidents i ON a.incident_id = i.id
      LEFT JOIN imc_meetings m ON a.meeting_id = m.id
      LEFT JOIN users u ON a.uploader_id = u.id
      ORDER BY a.created_at DESC
    `;
    const result = await query(queryStr);
    res.json(result.rows);
  } catch (error) {
    console.error('Error fetching attachments:', error);
    res.status(500).json({ error: 'Failed to fetch attachments' });
  }
};

exports.getCommunicationLogs = async (req, res) => {
  try {
    const { page = 1, limit = 50, type, status, search } = req.query;
    const offset = (page - 1) * limit;

    let where = '1=1';
    const params = [];
    let idx = 1;

    if (type) { where += ` AND cl.type = $${idx++}`; params.push(type); }
    if (status) { where += ` AND cl.status = $${idx++}`; params.push(status); }
    if (search) { 
      where += ` AND (cl.recipient_contact ILIKE $${idx} OR cl.subject ILIKE $${idx})`;
      params.push(`%${search}%`);
      idx++;
    }

    const result = await query(
      `SELECT cl.*, u.full_name, u.employee_id
       FROM communication_logs cl
       LEFT JOIN users u ON u.id = cl.user_id
       WHERE ${where}
       ORDER BY cl.created_at DESC
       LIMIT $${idx++} OFFSET $${idx++}`,
      [...params, limit, offset]
    );

    const countResult = await query(
      `SELECT COUNT(*) FROM communication_logs cl WHERE ${where}`,
      params
    );

    res.json({
      logs: result.rows,
      total: parseInt(countResult.rows[0].count),
      page: parseInt(page),
      totalPages: Math.ceil(parseInt(countResult.rows[0].count) / limit)
    });
  } catch (error) {
    console.error('Failed to fetch communication logs:', error);
    res.status(500).json({ error: 'Failed to fetch communication logs' });
  }
};

exports.broadcastNotification = async (req, res) => {
  try {
    const { title, message, targetRole, targetDepartment } = req.body;
    if (!title || !message) {
      return res.status(400).json({ error: 'Title and message are required.' });
    }

    let attachmentUrl = null;
    let attachmentName = null;

    if (req.file) {
      attachmentUrl = req.file.key || req.file.filename;
      attachmentName = req.file.originalname;
    }

    const cleanRole = targetRole && String(targetRole).trim() !== 'all' ? String(targetRole).trim() : '';
    const cleanDept = targetDepartment && String(targetDepartment).trim() !== 'all' ? String(targetDepartment).trim() : '';

    const params = [title, message, attachmentUrl, attachmentName];
    let whereSql = 'is_active = TRUE';

    if (cleanRole) {
      if (cleanRole === 'imc') {
        whereSql += ` AND (role = 'imc' OR is_imc_member = TRUE OR is_imc_lead = TRUE)`;
      } else if (cleanRole === 'head_management') {
        whereSql += ` AND (role = 'head_management' OR is_management_member = TRUE)`;
      } else if (cleanRole === 'system_admin') {
        whereSql += ` AND (role = 'system_admin' OR is_system_admin = TRUE)`;
      } else if (cleanRole === 'reviewer' || cleanRole === 'hod') {
        whereSql += ` AND EXISTS (
          SELECT 1 FROM category_feedback_assignees cfa
          JOIN incident_categories ic ON ic.id = cfa.category_id
          WHERE cfa.user_id = users.id AND cfa.is_active = TRUE AND ic.is_active = TRUE
        )`;
      } else {
        params.push(cleanRole);
        whereSql += ` AND role = $${params.length}`;
      }
    }

    if (cleanDept) {
      params.push(cleanDept);
      whereSql += ` AND LOWER(TRIM(COALESCE(department, ''))) = LOWER(TRIM($${params.length}))`;
    }

    const result = await query(
      `INSERT INTO notifications (user_id, title, message, type, attachment_url, attachment_name)
       SELECT id, $1, $2, 'broadcast', $3, $4 FROM users WHERE ${whereSql}
       RETURNING user_id`,
      params
    );

    const ROLE_LABELS = {
      employee: 'Employees',
      reviewer: 'Reviewers',
      hod: 'Reviewers',
      imc: 'IMC Committee',
      head_management: 'Executive Management',
      system_admin: 'System Admins'
    };
    const audienceParts = [];
    if (cleanRole) audienceParts.push(`Role: ${ROLE_LABELS[cleanRole] || cleanRole}`);
    if (cleanDept) audienceParts.push(`Dept: ${cleanDept}`);
    const recipientContactLabel = audienceParts.length > 0 ? audienceParts.join(' · ') : 'All Active Users';

    // Also log to communication_logs so it shows up in past broadcasts
    try {
      await query(
        `INSERT INTO communication_logs (user_id, recipient_contact, type, subject, content, status, details)
         VALUES ($1, $2, 'BROADCAST', $3, $4, 'SENT', $5)`,
        [
          req.user.id,
          recipientContactLabel,
          title,
          message,
          JSON.stringify({
            attachmentName,
            attachmentUrl,
            count: result.rowCount,
            targetRole: cleanRole || 'all',
            targetDepartment: cleanDept || 'all',
            recipientLabel: recipientContactLabel
          })
        ]
      );
    } catch (_) {
      await query(
        `INSERT INTO communication_logs (user_id, recipient_contact, type, subject, content, status)
         VALUES ($1, $2, 'BROADCAST', $3, $4, 'SENT')`,
        [req.user.id, recipientContactLabel, title, message]
      ).catch(() => {});
    }

    try {
      const { io } = require('../index');
      if (io) {
        const socketPayload = {
          title,
          message,
          type: 'broadcast',
          attachment_url: attachmentUrl,
          attachment_name: attachmentName,
          created_at: new Date()
        };
        if (cleanRole || cleanDept) {
          for (const row of result.rows) {
            io.to(`user_${row.user_id}`).emit('new_notification', socketPayload);
          }
        } else {
          io.emit('new_notification', socketPayload);
        }
      }
    } catch (socketErr) {
      console.warn('[Socket] Failed to emit broadcast notification:', socketErr.message);
    }

    await auditLog(req.user.id, 'BROADCAST_NOTIFICATION_SENT', null, {
      title,
      attachmentName,
      count: result.rowCount,
      targetRole: cleanRole || 'all',
      targetDepartment: cleanDept || 'all'
    }, req.ip);

    res.json({ success: true, count: result.rowCount, recipientLabel: recipientContactLabel });
  } catch (error) {
    console.error('Error broadcasting notification:', error);
    res.status(500).json({ error: 'Failed to broadcast notification.' });
  }
};

exports.downloadBroadcastAttachment = async (req, res) => {
  try {
    const rawKey = req.query.key;
    if (typeof rawKey !== 'string' || !rawKey.trim()) {
      return res.status(400).json({ error: 'Key is required' });
    }

    const key = rawKey.trim();

    // Strict R2 key allowlist: broadcast/ or pending/broadcast/ (with optional staging/ prefix) only, zero path traversal or control chars
    if (
      key.includes('..') ||
      key.includes('\\') ||
      key.startsWith('/') ||
      /[\x00-\x1f\x7f]/.test(key) ||
      !/^(?:staging\/)?(?:pending\/)?broadcast\/[a-zA-Z0-9._-]+$/.test(key)
    ) {
      return res.status(400).json({ error: 'Invalid broadcast attachment key.' });
    }

    // Verify the requested key actually belongs to a recorded broadcast notification
    const broadcastCheck = await query(
      `SELECT attachment_name FROM notifications
       WHERE type = 'broadcast' AND attachment_url = $1
       LIMIT 1`,
      [key]
    );
    if (broadcastCheck.rows.length === 0) {
      return res.status(404).json({ error: 'Broadcast attachment not found.' });
    }

    const { s3Client, isR2Configured } = require('../config/s3');
    if (!isR2Configured() || !s3Client || !process.env.S3_BUCKET_NAME) {
      return res.status(503).json({ error: 'Cloudflare R2 storage is not configured.' });
    }

    const ext = key.split('.').pop()?.toLowerCase() || '';
    const mimeByExt = {
      pdf: 'application/pdf',
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      webp: 'image/webp',
      gif: 'image/gif'
    };
    const inferredMimeType = mimeByExt[ext];
    const dispositionType = req.query.download === 'true' ? 'attachment' : 'inline';
    const originalName = broadcastCheck.rows[0]?.attachment_name || key.split('/').pop();

    const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
    const { GetObjectCommand } = require('@aws-sdk/client-s3');
    const signedUrl = await getSignedUrl(s3Client, new GetObjectCommand({
      Bucket: process.env.S3_BUCKET_NAME,
      Key: key,
      ResponseContentDisposition: `${dispositionType}; filename="${encodeURIComponent(originalName)}"`,
      ...(inferredMimeType ? { ResponseContentType: inferredMimeType } : {}),
    }), { expiresIn: 300 });
    return res.json({ url: signedUrl, mimeType: inferredMimeType || null, filename: originalName });
  } catch (error) {
    console.error('Failed to get broadcast attachment url:', error);
    res.status(500).json({ error: 'Failed to generate download link' });
  }
};

// =============================================
// SENIOR STAFF MULTI-DEPARTMENT REVIEWERS
// =============================================
exports.getDepartmentReviewers = async (req, res) => {
  try {
    const reviewersQuery = `
      SELECT 
        dr.id,
        dr.user_id,
        dr.department_id,
        dr.reviewer_role,
        dr.is_active,
        dr.created_at,
        u.employee_id,
        u.full_name,
        u.email,
        u.phone,
        u.designation,
        d.name as department_name
      FROM department_reviewers dr
      JOIN users u ON dr.user_id = u.id
      JOIN departments d ON dr.department_id = d.id
      WHERE dr.is_active = true
      ORDER BY u.full_name ASC, d.name ASC
    `;
    const result = await query(reviewersQuery);

    // Group by user for clean UI presentation
    const grouped = {};
    for (const row of result.rows) {
      if (!grouped[row.user_id]) {
        grouped[row.user_id] = {
          userId: row.user_id,
          employeeId: row.employee_id,
          fullName: row.full_name,
          email: row.email,
          phone: row.phone,
          designation: row.designation,
          reviewerRole: row.reviewer_role,
          departments: []
        };
      }
      grouped[row.user_id].departments.push({
        id: row.id,
        departmentId: row.department_id,
        departmentName: row.department_name,
        reviewerRole: row.reviewer_role,
        createdAt: row.created_at
      });
    }

    res.json({
      success: true,
      reviewers: Object.values(grouped),
      rawAssignments: result.rows
    });
  } catch (error) {
    console.error('Error fetching department reviewers:', error);
    res.status(500).json({ error: 'Failed to retrieve department reviewers.' });
  }
};

exports.assignDepartmentReviewer = async (req, res) => {
  try {
    const { employeeId, departmentIds, reviewerRole = 'Department Reviewer' } = req.body;
    if (!employeeId || !departmentIds || !Array.isArray(departmentIds) || departmentIds.length === 0) {
      return res.status(400).json({ error: 'Employee ID and at least one department ID are required.' });
    }

    const user = await getOrCreateUserFromMaster(employeeId, 'employee');
    if (!user) {
      return res.status(404).json({ error: 'Employee not found in hospital directory.' });
    }

    const assigned = [];
    for (const deptId of departmentIds) {
      const insRes = await query(`
        INSERT INTO department_reviewers (user_id, department_id, reviewer_role, is_active, assigned_by, updated_at)
        VALUES ($1, $2, $3, true, $4, NOW())
        ON CONFLICT (user_id, department_id, reviewer_role) 
        DO UPDATE SET is_active = true, updated_at = NOW()
        RETURNING id, department_id
      `, [user.id, deptId, reviewerRole, req.user.id]);

      // Backwards compatibility sync for primary department
      await query(`
        UPDATE departments 
        SET assigned_user_id = COALESCE(assigned_user_id, $1),
            hod_user_id = COALESCE(hod_user_id, $1)
        WHERE id = $2
      `, [user.id, deptId]).catch(() => {});

      assigned.push(insRes.rows[0]);
    }

    await auditLog(req.user.id, 'DEPARTMENT_REVIEWER_MAPPED', null, {
      userId: user.id,
      employeeId: user.employee_id,
      fullName: user.full_name,
      departmentIds,
      reviewerRole
    }, req.ip);

    res.json({
      success: true,
      message: `Successfully mapped ${user.full_name} (${user.employee_id}) as ${reviewerRole} across ${assigned.length} department(s).`,
      assigned
    });
  } catch (error) {
    console.error('Error assigning department reviewer:', error);
    res.status(500).json({ error: 'Failed to assign department reviewer.' });
  }
};

exports.removeDepartmentReviewer = async (req, res) => {
  try {
    const { id } = req.params;
    const { departmentId, userId } = req.query;

    if (id && id !== 'by-dept') {
      await query(`DELETE FROM department_reviewers WHERE id = $1`, [id]);
    } else if (userId && departmentId) {
      await query(`DELETE FROM department_reviewers WHERE user_id = $1 AND department_id = $2`, [userId, departmentId]);
    } else {
      return res.status(400).json({ error: 'Mapping ID or both userId and departmentId required.' });
    }

    await auditLog(req.user.id, 'DEPARTMENT_REVIEWER_REMOVED', null, { id, userId, departmentId }, req.ip);

    res.json({ success: true, message: 'Department reviewer mapping removed.' });
  } catch (error) {
    console.error('Error removing department reviewer:', error);
    res.status(500).json({ error: 'Failed to remove department reviewer mapping.' });
  }
};

// =============================================
// HRMS WEBHOOK INGESTION LOGS
// =============================================
exports.getWebhookLogs = async (req, res) => {
  try {
    const limit = parseInt(req.query.limit || '50', 10);
    const offset = parseInt(req.query.offset || '0', 10);

    const result = await query(`
      SELECT id, event_id, delivery_id, event_type, signature_verified, status, error_message, processed_at, received_at,
             COALESCE(occurred_at, (payload->>'occurredAt')::timestamptz, (payload->'events'->0->>'occurredAt')::timestamptz) as occurred_at,
             COALESCE(payload->'data'->>'employeeCode', payload->'events'->0->'data'->>'employeeCode') as employee_code,
             COALESCE(payload->'data'->>'fullName', payload->'events'->0->'data'->>'fullName') as full_name
      FROM hrms_webhook_events
      ORDER BY received_at DESC
      LIMIT $1 OFFSET $2
    `, [limit, offset]);

    const countRes = await query(`SELECT COUNT(*) as total FROM hrms_webhook_events`);
    const total = parseInt(countRes.rows[0]?.total || '0', 10);

    res.json({
      success: true,
      logs: result.rows,
      total,
      limit,
      offset
    });
  } catch (error) {
    console.error('Error fetching webhook logs:', error);
    res.status(500).json({ error: 'Failed to retrieve webhook logs.' });
  }
};

// =============================================
// DEPARTMENT GROUPS MANAGEMENT (SMART MY TEAM)
// =============================================
function sanitizeGroupDepartments(rawDepartments) {
  if (!Array.isArray(rawDepartments)) return [];
  const seen = new Set();
  const clean = [];
  for (const item of rawDepartments) {
    const name = typeof item === 'string' ? item.trim() : '';
    if (!name) continue;
    const key = name.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      clean.push(name);
    }
  }
  return clean;
}

exports.getDepartmentGroups = async (req, res) => {
  try {
    const data = await listDepartmentGroupsWithStats();
    res.json({
      success: true,
      groups: data.groups,
      availableDepartments: data.availableDepartments
    });
  } catch (error) {
    console.error('Error fetching department groups:', error);
    res.status(500).json({ error: 'Failed to fetch department groups.' });
  }
};

exports.createDepartmentGroup = async (req, res) => {
  const client = await getClient();
  try {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
    const departments = sanitizeGroupDepartments(req.body?.departments);

    if (!name || name.length > 120) {
      return res.status(400).json({ error: 'Group name is required and must be 120 characters or fewer.' });
    }
    if (departments.length === 0) {
      return res.status(400).json({ error: 'Please select at least one HR department for this group.' });
    }

    await client.query('BEGIN');

    const dupCheck = await client.query(
      `SELECT id FROM department_groups WHERE LOWER(TRIM(name)) = LOWER(TRIM($1)) LIMIT 1`,
      [name]
    );
    if (dupCheck.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: `A department group named "${name}" already exists.` });
    }

    const groupRes = await client.query(
      `INSERT INTO department_groups (name, description, is_active, created_by)
       VALUES ($1, $2, TRUE, $3)
       RETURNING id, name, description, is_active, created_at, updated_at`,
      [name, description || null, req.user.id]
    );
    const createdGroup = groupRes.rows[0];

    for (const deptName of departments) {
      await client.query(
        `INSERT INTO department_group_members (group_id, department_name)
         VALUES ($1, $2)
         ON CONFLICT DO NOTHING`,
        [createdGroup.id, deptName]
      );
    }

    await client.query('COMMIT');

    await auditLog(req.user.id, 'DEPT_GROUP_CREATED', null, {
      groupId: createdGroup.id,
      name: createdGroup.name,
      departments
    }, req.ip);

    const { groups } = await listDepartmentGroupsWithStats();
    const hydrated = groups.find((g) => g.id === createdGroup.id) || {
      ...createdGroup,
      departments: departments.map((d) => ({ name: d, activeStaffCount: 0 })),
      departmentNames: departments,
      totalActiveStaff: 0
    };

    res.status(201).json({
      success: true,
      group: hydrated,
      message: `Department group "${createdGroup.name}" created with ${departments.length} department(s).`
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (error?.code === '23505') {
      return res.status(409).json({ error: 'A department group with that name already exists.' });
    }
    console.error('Error creating department group:', error);
    res.status(500).json({ error: 'Failed to create department group.' });
  } finally {
    client.release();
  }
};

exports.updateDepartmentGroup = async (req, res) => {
  const client = await getClient();
  try {
    const groupId = parseInt(req.params.id, 10);
    if (!Number.isInteger(groupId) || groupId <= 0) {
      return res.status(400).json({ error: 'Invalid department group ID.' });
    }

    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
    const departments = sanitizeGroupDepartments(req.body?.departments);

    if (!name || name.length > 120) {
      return res.status(400).json({ error: 'Group name is required and must be 120 characters or fewer.' });
    }
    if (departments.length === 0) {
      return res.status(400).json({ error: 'Please keep at least one HR department in the group (or delete the group to make all departments standalone).' });
    }

    await client.query('BEGIN');

    const existingRes = await client.query(
      `SELECT id, name, description FROM department_groups WHERE id = $1`,
      [groupId]
    );
    if (existingRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Department group not found.' });
    }

    const dupCheck = await client.query(
      `SELECT id FROM department_groups WHERE LOWER(TRIM(name)) = LOWER(TRIM($1)) AND id <> $2 LIMIT 1`,
      [name, groupId]
    );
    if (dupCheck.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: `Another department group named "${name}" already exists.` });
    }

    const prevMembersRes = await client.query(
      `SELECT department_name FROM department_group_members WHERE group_id = $1 ORDER BY department_name ASC`,
      [groupId]
    );
    const previousDepartments = prevMembersRes.rows.map((r) => r.department_name);

    await client.query(
      `UPDATE department_groups
       SET name = $1, description = $2, updated_at = NOW()
       WHERE id = $3`,
      [name, description || null, groupId]
    );

    await client.query(`DELETE FROM department_group_members WHERE group_id = $1`, [groupId]);
    for (const deptName of departments) {
      await client.query(
        `INSERT INTO department_group_members (group_id, department_name)
         VALUES ($1, $2)
         ON CONFLICT DO NOTHING`,
        [groupId, deptName]
      );
    }

    await client.query('COMMIT');

    await auditLog(req.user.id, 'DEPT_GROUP_UPDATED', null, {
      groupId,
      previousName: existingRes.rows[0].name,
      name,
      previousDepartments,
      departments
    }, req.ip);

    const { groups } = await listDepartmentGroupsWithStats();
    const hydrated = groups.find((g) => g.id === groupId);

    res.json({
      success: true,
      group: hydrated,
      message: `Department group "${name}" updated with ${departments.length} department(s).`
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (error?.code === '23505') {
      return res.status(409).json({ error: 'Another department group with that name already exists.' });
    }
    console.error('Error updating department group:', error);
    res.status(500).json({ error: 'Failed to update department group.' });
  } finally {
    client.release();
  }
};

exports.deleteDepartmentGroup = async (req, res) => {
  try {
    const groupId = parseInt(req.params.id, 10);
    if (!Number.isInteger(groupId) || groupId <= 0) {
      return res.status(400).json({ error: 'Invalid department group ID.' });
    }

    const existingRes = await query(
      `SELECT id, name FROM department_groups WHERE id = $1`,
      [groupId]
    );
    if (existingRes.rows.length === 0) {
      return res.status(404).json({ error: 'Department group not found.' });
    }
    const membersRes = await query(
      `SELECT department_name FROM department_group_members WHERE group_id = $1 ORDER BY department_name ASC`,
      [groupId]
    );

    await query(`DELETE FROM department_groups WHERE id = $1`, [groupId]);

    await auditLog(req.user.id, 'DEPT_GROUP_DELETED', null, {
      groupId,
      name: existingRes.rows[0].name,
      departments: membersRes.rows.map((r) => r.department_name)
    }, req.ip);

    res.json({
      success: true,
      message: `Department group "${existingRes.rows[0].name}" deleted. Its departments are now standalone.`
    });
  } catch (error) {
    console.error('Error deleting department group:', error);
    res.status(500).json({ error: 'Failed to delete department group.' });
  }
};

// =============================================
// SUO MOTO DESIGNATION ELIGIBILITY CHECKLIST & PER-EMPLOYEE OVERRIDE (Phase 1)
// =============================================
exports.getSuoMotoDesignations = async (req, res) => {
  try {
    // Ensure any newly synced designations from master_employees / hrms_job_titles are present
    await query(
      `INSERT INTO suo_moto_designation_eligibility (designation_key, designation_name, job_title_id, is_eligible, is_new_from_sync)
       SELECT DISTINCT ON (UPPER(TRIM(src.designation_name)))
              UPPER(TRIM(src.designation_name)) AS designation_key,
              TRIM(src.designation_name) AS designation_name,
              src.job_title_id,
              FALSE,
              FALSE
       FROM (
         SELECT name AS designation_name, job_title_id FROM hrms_job_titles WHERE name IS NOT NULL AND TRIM(name) <> ''
         UNION ALL
         SELECT designation AS designation_name, job_title_id FROM master_employees WHERE designation IS NOT NULL AND TRIM(designation) <> ''
       ) src
       ORDER BY UPPER(TRIM(src.designation_name)), src.job_title_id NULLS LAST
       ON CONFLICT (designation_key) DO NOTHING`
    );

    const [desigRes, overridesRes] = await Promise.all([
      query(
        `SELECT e.id, e.designation_key, e.designation_name, e.job_title_id,
                e.is_eligible, e.is_new_from_sync, e.updated_at,
                u_upd.full_name AS updated_by_name,
                COALESCE(cnt.active_staff_count, 0)::int AS active_staff_count
         FROM suo_moto_designation_eligibility e
         LEFT JOIN users u_upd ON u_upd.id = e.updated_by
         LEFT JOIN (
           SELECT UPPER(TRIM(designation)) AS dkey, COUNT(*)::int AS active_staff_count
           FROM master_employees
           WHERE designation IS NOT NULL
             AND TRIM(designation) <> ''
             AND COALESCE(status, 'active') NOT IN ('inactive', 'terminated', 'deleted')
           GROUP BY UPPER(TRIM(designation))
         ) cnt ON cnt.dkey = e.designation_key
         ORDER BY e.is_new_from_sync DESC, e.is_eligible DESC, cnt.active_staff_count DESC NULLS LAST, e.designation_name ASC`
      ),
      query(
        `SELECT u.id, u.employee_id, u.full_name, u.department,
                COALESCE(me.designation, u.designation) AS designation,
                u.suo_moto_eligibility_override,
                u.suo_moto_eligibility_override_reason,
                u.suo_moto_eligibility_override_at,
                u_by.full_name AS override_by_name
         FROM users u
         LEFT JOIN master_employees me ON me.employee_id = u.employee_id
         LEFT JOIN users u_by ON u_by.id = u.suo_moto_eligibility_override_by
         WHERE u.suo_moto_eligibility_override IS NOT NULL
         ORDER BY u.suo_moto_eligibility_override_at DESC NULLS LAST, u.full_name ASC`
      )
    ]);

    const designations = desigRes.rows;
    const summary = {
      totalDesignations: designations.length,
      eligibleDesignations: designations.filter((d) => d.is_eligible).length,
      newUnreviewedCount: designations.filter((d) => d.is_new_from_sync).length,
      eligibleStaffCount: designations.filter((d) => d.is_eligible).reduce((acc, d) => acc + (d.active_staff_count || 0), 0),
      overrideCount: overridesRes.rows.length
    };

    res.json({
      designations,
      overrides: overridesRes.rows,
      summary
    });
  } catch (error) {
    console.error('[GET /admin/suo-moto-designations] error:', error);
    res.status(500).json({ error: 'Failed to load Suo Moto designation eligibility checklist.' });
  }
};

exports.updateSuoMotoDesignations = async (req, res) => {
  const client = await getClient();
  try {
    const updates = Array.isArray(req.body?.updates) ? req.body.updates : [];
    if (updates.length === 0) {
      return res.status(400).json({ error: 'Please provide at least one designation update.' });
    }

    await client.query('BEGIN');
    const changed = [];

    for (const item of updates) {
      const id = Number(item?.id);
      const isEligible = Boolean(item?.isEligible ?? item?.is_eligible);
      if (!Number.isInteger(id) || id <= 0) continue;

      const prevRes = await client.query(
        'SELECT id, designation_name, is_eligible, is_new_from_sync FROM suo_moto_designation_eligibility WHERE id = $1 FOR UPDATE',
        [id]
      );
      if (!prevRes.rows.length) continue;
      const prev = prevRes.rows[0];

      await client.query(
        `UPDATE suo_moto_designation_eligibility
         SET is_eligible = $1,
             is_new_from_sync = FALSE,
             updated_by = $2,
             updated_at = NOW()
         WHERE id = $3`,
        [isEligible, req.user.id, id]
      );

      if (prev.is_eligible !== isEligible || prev.is_new_from_sync) {
        changed.push({
          id,
          designation: prev.designation_name,
          from: prev.is_eligible,
          to: isEligible
        });
      }
    }

    await client.query('COMMIT');

    await auditLog(
      req.user.id,
      'SUO_MOTO_DESIGNATION_ELIGIBILITY_UPDATED',
      null,
      { changedCount: changed.length, changes: changed },
      req.ip,
      { module: 'platform' }
    );

    res.json({
      success: true,
      message: `Updated Suo Moto eligibility for ${changed.length} designation(s).`,
      changed
    });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('[PUT /admin/suo-moto-designations] error:', error);
    res.status(500).json({ error: 'Failed to update Suo Moto designation eligibility.' });
  } finally {
    client.release();
  }
};

exports.setUserSuoMotoEligibilityOverride = async (req, res) => {
  try {
    const targetParam = String(req.params.id || '').trim();
    const rawOverride = req.body?.override;
    const reason = String(req.body?.reason || '').trim();

    if (rawOverride !== null && rawOverride !== true && rawOverride !== false) {
      return res.status(400).json({ error: 'Override must be true (Grant), false (Deny), or null (Reset to HR Designation Default).' });
    }
    if (rawOverride !== null && !reason) {
      return res.status(400).json({ error: 'A reason is required when setting an individual Suo Moto eligibility override.' });
    }

    // Lookup user by UUID or employee_id
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetParam);
    const userRes = await query(
      isUuid
        ? 'SELECT id, employee_id, full_name, designation, suo_moto_eligibility_override FROM users WHERE id = $1 LIMIT 1'
        : 'SELECT id, employee_id, full_name, designation, suo_moto_eligibility_override FROM users WHERE UPPER(employee_id) = UPPER($1) LIMIT 1',
      [targetParam]
    );
    if (!userRes.rows.length) {
      return res.status(404).json({ error: 'Registered user account not found for this employee. The employee must activate their account first.' });
    }
    const target = userRes.rows[0];
    if (String(target.employee_id || '').trim() === '00000') {
      return res.status(400).json({ error: 'Cannot set staff Suo Moto override on Root System Admin (00000).' });
    }

    await query(
      `UPDATE users
       SET suo_moto_eligibility_override = $1,
           suo_moto_eligibility_override_reason = $2,
           suo_moto_eligibility_override_by = $3,
           suo_moto_eligibility_override_at = CASE WHEN $1::boolean IS NULL THEN NULL ELSE NOW() END,
           updated_at = NOW()
       WHERE id = $4`,
      [rawOverride, rawOverride === null ? null : reason, rawOverride === null ? null : req.user.id, target.id]
    );

    await auditLog(
      req.user.id,
      'SUO_MOTO_USER_ELIGIBILITY_OVERRIDE',
      null,
      {
        targetUserId: target.id,
        employeeId: target.employee_id,
        fullName: target.full_name,
        previousOverride: target.suo_moto_eligibility_override,
        newOverride: rawOverride,
        reason: reason || 'Reset to HR Designation Default'
      },
      req.ip,
      { module: 'platform', entityId: target.id }
    );

    const statusLabel = rawOverride === true ? 'Granted' : rawOverride === false ? 'Denied' : 'Reset to HR Default';
    res.json({
      success: true,
      message: `Suo Moto eligibility for ${target.full_name} (${target.employee_id}): ${statusLabel}.`
    });
  } catch (error) {
    console.error('[PUT /admin/users/:id/suo-moto-eligibility] error:', error);
    res.status(500).json({ error: 'Failed to update employee Suo Moto eligibility override.' });
  }
};


