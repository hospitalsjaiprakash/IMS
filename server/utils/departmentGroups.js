const { query } = require('../config/database');

/**
 * Resolves all HR departments belonging to the same active Department Group(s)
 * as the given user's HR department (Flat Peer Group model).
 *
 * - If the user's department is in one or more active groups, returns the union
 *   of all member departments across those groups (always including the user's own).
 * - If the user's department is standalone (not in any active group), cleanly
 *   falls back to [userDepartment].
 */
async function getExpandedDepartmentsForUser(department) {
  const ownDept = String(department || '').trim();
  if (!ownDept) {
    return { groupNames: [], departments: [], normalizedDepartments: [] };
  }

  const res = await query(
    `SELECT DISTINCT g.id, g.name AS group_name, m2.department_name
     FROM department_groups g
     JOIN department_group_members m1
       ON m1.group_id = g.id
      AND LOWER(TRIM(m1.department_name)) = LOWER(TRIM($1))
     JOIN department_group_members m2
       ON m2.group_id = g.id
     WHERE g.is_active = TRUE
     ORDER BY g.name ASC, m2.department_name ASC`,
    [ownDept]
  );

  const groupNamesSet = new Set();
  const deptByLower = new Map();

  for (const row of res.rows) {
    if (row.group_name) groupNamesSet.add(row.group_name);
    const deptName = String(row.department_name || '').trim();
    if (deptName) {
      const key = deptName.toLowerCase();
      if (!deptByLower.has(key)) deptByLower.set(key, deptName);
    }
  }

  // Always include the user's own HR department
  const ownKey = ownDept.toLowerCase();
  if (!deptByLower.has(ownKey)) {
    deptByLower.set(ownKey, ownDept);
  }

  const departments = Array.from(deptByLower.values()).sort((a, b) => a.localeCompare(b));
  const normalizedDepartments = Array.from(deptByLower.keys());

  return {
    groupNames: Array.from(groupNamesSet),
    departments,
    normalizedDepartments
  };
}

/**
 * Lists all Department Groups alongside their member departments, live active HR
 * staff counts from master_employees, and the full catalog of available active HR
 * departments (annotated with current group membership).
 */
async function listDepartmentGroupsWithStats() {
  const [groupsRes, membersRes, hrDeptRes] = await Promise.all([
    query(
      `SELECT id, name, description, is_active, created_at, updated_at
       FROM department_groups
       ORDER BY LOWER(name) ASC`
    ),
    query(
      `SELECT id, group_id, department_name
       FROM department_group_members
       ORDER BY LOWER(department_name) ASC`
    ),
    query(
      `SELECT TRIM(department) AS department_name,
              COUNT(*)::int AS active_staff_count
       FROM master_employees
       WHERE department IS NOT NULL
         AND TRIM(department) <> ''
         AND LOWER(COALESCE(status, 'active')) NOT IN ('terminated', 'inactive', 'deleted')
         AND (portal_access_disable_date IS NULL OR portal_access_disable_date > CURRENT_DATE)
       GROUP BY TRIM(department)
       ORDER BY LOWER(TRIM(department)) ASC`
    )
  ]);

  // Build active staff count lookup by lowercase trimmed department name
  const staffCountByLower = new Map();
  const canonicalNameByLower = new Map();
  for (const row of hrDeptRes.rows) {
    const name = String(row.department_name || '').trim();
    if (!name) continue;
    const key = name.toLowerCase();
    staffCountByLower.set(key, (staffCountByLower.get(key) || 0) + (row.active_staff_count || 0));
    if (!canonicalNameByLower.has(key)) canonicalNameByLower.set(key, name);
  }

  const groupNameById = new Map();
  for (const g of groupsRes.rows) {
    groupNameById.set(g.id, g.name);
  }

  const membersByGroupId = new Map();
  const deptMembershipByLower = new Map();

  for (const m of membersRes.rows) {
    const deptName = String(m.department_name || '').trim();
    if (!deptName) continue;
    const key = deptName.toLowerCase();
    if (!canonicalNameByLower.has(key)) {
      canonicalNameByLower.set(key, deptName);
    }
    if (!membersByGroupId.has(m.group_id)) {
      membersByGroupId.set(m.group_id, []);
    }
    membersByGroupId.get(m.group_id).push({
      name: deptName,
      activeStaffCount: staffCountByLower.get(key) || 0
    });

    if (!deptMembershipByLower.has(key)) {
      deptMembershipByLower.set(key, { groupIds: [], groupNames: [] });
    }
    const gName = groupNameById.get(m.group_id);
    if (gName && !deptMembershipByLower.get(key).groupIds.includes(m.group_id)) {
      deptMembershipByLower.get(key).groupIds.push(m.group_id);
      deptMembershipByLower.get(key).groupNames.push(gName);
    }
  }

  const groups = groupsRes.rows.map((g) => {
    const depts = membersByGroupId.get(g.id) || [];
    const totalActiveStaff = depts.reduce((sum, d) => sum + d.activeStaffCount, 0);
    return {
      id: g.id,
      name: g.name,
      description: g.description || '',
      is_active: g.is_active,
      created_at: g.created_at,
      updated_at: g.updated_at,
      departments: depts,
      departmentNames: depts.map((d) => d.name),
      totalActiveStaff
    };
  });

  const availableDepartments = Array.from(canonicalNameByLower.entries())
    .map(([key, name]) => {
      const membership = deptMembershipByLower.get(key) || { groupIds: [], groupNames: [] };
      return {
        name,
        activeStaffCount: staffCountByLower.get(key) || 0,
        groupIds: membership.groupIds,
        groupNames: membership.groupNames
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  return { groups, availableDepartments };
}

module.exports = {
  getExpandedDepartmentsForUser,
  listDepartmentGroupsWithStats
};
