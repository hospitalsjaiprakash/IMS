const { query } = require('../config/database');
const { auditLog } = require('../middleware/auth');
const { isPrivilegedRole } = require('../utils/accessControl');
const {
  PLACEHOLDER_CATALOG,
  slugifyTemplateCode
} = require('../utils/letterTemplateEngine');

const CANONICAL_OUTCOME_OPTIONS = [
  'No Action',
  'Counselling / Education / Training',
  'Issue a Warning Letter',
  'Issue an Advisory Letter',
  'Financial Penalty',
  'Suspension for a Stipulated Period',
  'Transfer to Other Dept.',
  'Demotion',
  'Termination',
  'Legal Action',
  'Disciplinary Committee',
  'Conflict Resolution Committee',
  'New Protocol and Process Flow',
  'Modifying Protocol and Process Flow',
  'Inappropriate Complaint',
  'Others'
];

const PROTECTED_SYSTEM_CODES = new Set(['trainer_appointment_letter']);

function sanitizeMappedOutcomes(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const result = [];
  for (const item of raw) {
    const clean = typeof item === 'string' ? item.trim() : '';
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(clean);
    }
  }
  return result;
}

function validateTemplatePayload(body, { isCreate = false } = {}) {
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  const description = typeof body?.description === 'string' ? body.description.trim() : '';
  const category = body?.category === 'trainer' ? 'trainer' : 'employee';
  const defaultPrefix = category === 'trainer' ? 'JPHRC/TRN' : 'JPHRC/IMC';
  const referencePrefix = typeof body?.reference_prefix === 'string' && body.reference_prefix.trim()
    ? body.reference_prefix.trim().slice(0, 40)
    : (typeof body?.referencePrefix === 'string' && body.referencePrefix.trim()
        ? body.referencePrefix.trim().slice(0, 40)
        : defaultPrefix);
  const subjectTemplate = typeof body?.subject_template === 'string'
    ? body.subject_template.trim()
    : (typeof body?.subjectTemplate === 'string' ? body.subjectTemplate.trim() : '');
  const salutationTemplate = typeof body?.salutation_template === 'string' && body.salutation_template.trim()
    ? body.salutation_template.trim().slice(0, 150)
    : (typeof body?.salutationTemplate === 'string' && body.salutationTemplate.trim()
        ? body.salutationTemplate.trim().slice(0, 150)
        : '{{salutation}}');
  const bodyTemplate = typeof body?.body_template === 'string'
    ? body.body_template.trim()
    : (typeof body?.bodyTemplate === 'string' ? body.bodyTemplate.trim() : '');
  const mappedOutcomes = sanitizeMappedOutcomes(body?.mapped_outcomes ?? body?.mappedOutcomes ?? []);
  const requiresPenalty = Boolean(body?.requires_penalty ?? body?.requiresPenalty ?? false);
  const sortOrderRaw = body?.sort_order ?? body?.sortOrder;
  const sortOrder = Number.isInteger(Number(sortOrderRaw)) && Number(sortOrderRaw) >= 0
    ? Number(sortOrderRaw)
    : 100;

  if (!name || name.length > 150) {
    return { error: 'Template name is required and must be 150 characters or fewer.' };
  }
  if (!subjectTemplate || subjectTemplate.length > 300) {
    return { error: 'Subject template is required and must be 300 characters or fewer.' };
  }
  if (!bodyTemplate) {
    return { error: 'Letter body template is required.' };
  }

  let code = null;
  if (isCreate) {
    const rawCode = typeof body?.code === 'string' && body.code.trim() ? body.code : name;
    code = slugifyTemplateCode(rawCode);
    if (!code || code.length < 2) {
      return { error: 'Template code must contain at least 2 letters or numbers.' };
    }
  }

  return {
    data: {
      code,
      name,
      description: description || null,
      category,
      referencePrefix,
      subjectTemplate,
      salutationTemplate,
      bodyTemplate,
      mappedOutcomes: category === 'trainer' ? [] : mappedOutcomes,
      requiresPenalty: category === 'trainer' ? false : requiresPenalty,
      sortOrder
    }
  };
}

// =============================================
// GET ACTIVE LETTER TEMPLATES (IMC / Management / Admin)
// =============================================
exports.getActiveLetterTemplates = async (req, res) => {
  try {
    if (!isPrivilegedRole(req.user)) {
      return res.status(403).json({ error: 'Access denied. Insufficient permissions.' });
    }

    const categoryFilter = req.query.category === 'trainer' || req.query.category === 'employee'
      ? req.query.category
      : null;

    const params = [];
    let where = 'WHERE is_active = TRUE';
    if (categoryFilter) {
      params.push(categoryFilter);
      where += ` AND category = $1`;
    }

    const result = await query(
      `SELECT id, code, name, description, category, reference_prefix,
              subject_template, salutation_template, body_template,
              mapped_outcomes, requires_penalty, is_system, is_active, sort_order,
              updated_at
       FROM letter_templates
       ${where}
       ORDER BY sort_order ASC, LOWER(name) ASC`,
      params
    );

    res.json({
      success: true,
      templates: result.rows,
      placeholders: PLACEHOLDER_CATALOG
    });
  } catch (error) {
    console.error('[GET /letter-templates/active] error:', error);
    res.status(500).json({ error: 'Failed to load active letter templates.' });
  }
};

// =============================================
// LIST ALL LETTER TEMPLATES (System Admin)
// =============================================
exports.listAdminLetterTemplates = async (req, res) => {
  try {
    const result = await query(
      `SELECT lt.*,
              u_c.full_name AS created_by_name,
              u_u.full_name AS updated_by_name,
              (
                SELECT COUNT(*)::int
                FROM incident_letters il
                WHERE il.template_id = lt.id
                   OR LOWER(TRIM(COALESCE(il.template_type, ''))) = LOWER(TRIM(lt.code))
              ) AS usage_count
       FROM letter_templates lt
       LEFT JOIN users u_c ON u_c.id = lt.created_by
       LEFT JOIN users u_u ON u_u.id = lt.updated_by
       ORDER BY lt.is_active DESC, lt.sort_order ASC, LOWER(lt.name) ASC`
    );

    res.json({
      success: true,
      templates: result.rows,
      placeholders: PLACEHOLDER_CATALOG,
      outcomeOptions: CANONICAL_OUTCOME_OPTIONS
    });
  } catch (error) {
    console.error('[GET /admin/letter-templates] error:', error);
    res.status(500).json({ error: 'Failed to fetch letter templates.' });
  }
};

// =============================================
// CREATE LETTER TEMPLATE (System Admin)
// =============================================
exports.createLetterTemplate = async (req, res) => {
  try {
    const validated = validateTemplatePayload(req.body, { isCreate: true });
    if (validated.error) {
      return res.status(400).json({ error: validated.error });
    }
    const d = validated.data;

    const dupRes = await query(
      `SELECT id FROM letter_templates WHERE LOWER(TRIM(code)) = LOWER(TRIM($1)) LIMIT 1`,
      [d.code]
    );
    if (dupRes.rows.length > 0) {
      return res.status(409).json({ error: `A letter template with code "${d.code}" already exists.` });
    }

    const insRes = await query(
      `INSERT INTO letter_templates (
         code, name, description, category, reference_prefix,
         subject_template, salutation_template, body_template,
         mapped_outcomes, requires_penalty, is_system, is_active,
         sort_order, created_by, updated_by
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::text[], $10, FALSE, TRUE, $11, $12, $12)
       RETURNING *`,
      [
        d.code,
        d.name,
        d.description,
        d.category,
        d.referencePrefix,
        d.subjectTemplate,
        d.salutationTemplate,
        d.bodyTemplate,
        d.mappedOutcomes,
        d.requiresPenalty,
        d.sortOrder,
        req.user.id
      ]
    );

    const created = { ...insRes.rows[0], usage_count: 0 };

    await auditLog(req.user.id, 'LETTER_TEMPLATE_CREATED', null, {
      templateId: created.id,
      code: created.code,
      name: created.name,
      category: created.category,
      mappedOutcomes: created.mapped_outcomes,
      requiresPenalty: created.requires_penalty
    }, req.ip);

    res.status(201).json({
      success: true,
      template: created,
      message: `Letter template "${created.name}" created.`
    });
  } catch (error) {
    if (error?.code === '23505') {
      return res.status(409).json({ error: 'A letter template with that code already exists.' });
    }
    console.error('[POST /admin/letter-templates] error:', error);
    res.status(500).json({ error: 'Failed to create letter template.' });
  }
};

// =============================================
// UPDATE LETTER TEMPLATE (System Admin)
// Never alters previously drafted/issued incident_letters rows.
// =============================================
exports.updateLetterTemplate = async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid letter template ID.' });
    }

    const existingRes = await query('SELECT * FROM letter_templates WHERE id = $1', [id]);
    if (existingRes.rows.length === 0) {
      return res.status(404).json({ error: 'Letter template not found.' });
    }
    const existing = existingRes.rows[0];

    const validated = validateTemplatePayload(req.body, { isCreate: false });
    if (validated.error) {
      return res.status(400).json({ error: validated.error });
    }
    const d = validated.data;

    // Keep trainer_appointment_letter pinned to 'trainer' category so trainer assignment never breaks
    const finalCategory = PROTECTED_SYSTEM_CODES.has(existing.code) ? 'trainer' : d.category;

    const updRes = await query(
      `UPDATE letter_templates
       SET name = $1,
           description = $2,
           category = $3,
           reference_prefix = $4,
           subject_template = $5,
           salutation_template = $6,
           body_template = $7,
           mapped_outcomes = $8::text[],
           requires_penalty = $9,
           sort_order = $10,
           updated_by = $11,
           updated_at = NOW()
       WHERE id = $12
       RETURNING *`,
      [
        d.name,
        d.description,
        finalCategory,
        d.referencePrefix,
        d.subjectTemplate,
        d.salutationTemplate,
        d.bodyTemplate,
        finalCategory === 'trainer' ? [] : d.mappedOutcomes,
        finalCategory === 'trainer' ? false : d.requiresPenalty,
        d.sortOrder,
        req.user.id,
        id
      ]
    );

    const updated = updRes.rows[0];

    await auditLog(req.user.id, 'LETTER_TEMPLATE_UPDATED', null, {
      templateId: updated.id,
      code: updated.code,
      previousName: existing.name,
      name: updated.name,
      mappedOutcomes: updated.mapped_outcomes,
      requiresPenalty: updated.requires_penalty
    }, req.ip);

    res.json({
      success: true,
      template: updated,
      message: `Letter template "${updated.name}" updated. Previously issued letters remain unchanged.`
    });
  } catch (error) {
    console.error('[PUT /admin/letter-templates/:id] error:', error);
    res.status(500).json({ error: 'Failed to update letter template.' });
  }
};

// =============================================
// DEACTIVATE LETTER TEMPLATE (System Admin)
// =============================================
exports.deactivateLetterTemplate = async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid letter template ID.' });
    }

    const existingRes = await query('SELECT * FROM letter_templates WHERE id = $1', [id]);
    if (existingRes.rows.length === 0) {
      return res.status(404).json({ error: 'Letter template not found.' });
    }
    const existing = existingRes.rows[0];

    if (PROTECTED_SYSTEM_CODES.has(existing.code)) {
      return res.status(400).json({
        error: 'The system Trainer Appointment Letter template cannot be deactivated (you may edit its wording anytime).'
      });
    }

    const updRes = await query(
      `UPDATE letter_templates
       SET is_active = FALSE, updated_by = $1, updated_at = NOW()
       WHERE id = $2
       RETURNING *`,
      [req.user.id, id]
    );

    await auditLog(req.user.id, 'LETTER_TEMPLATE_DEACTIVATED', null, {
      templateId: id,
      code: existing.code,
      name: existing.name
    }, req.ip);

    res.json({
      success: true,
      action: 'deactivated',
      template: updRes.rows[0],
      message: `Template "${existing.name}" deactivated. Previously generated letters remain intact.`
    });
  } catch (error) {
    console.error('[POST /admin/letter-templates/:id/deactivate] error:', error);
    res.status(500).json({ error: 'Failed to deactivate letter template.' });
  }
};

// =============================================
// RESTORE LETTER TEMPLATE (System Admin)
// =============================================
exports.restoreLetterTemplate = async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid letter template ID.' });
    }

    const updRes = await query(
      `UPDATE letter_templates
       SET is_active = TRUE, updated_by = $1, updated_at = NOW()
       WHERE id = $2
       RETURNING *`,
      [req.user.id, id]
    );

    if (updRes.rows.length === 0) {
      return res.status(404).json({ error: 'Letter template not found.' });
    }
    const restored = updRes.rows[0];

    await auditLog(req.user.id, 'LETTER_TEMPLATE_RESTORED', null, {
      templateId: restored.id,
      code: restored.code,
      name: restored.name
    }, req.ip);

    res.json({
      success: true,
      action: 'restored',
      template: restored,
      message: `Template "${restored.name}" restored and is now active for letter drafting.`
    });
  } catch (error) {
    console.error('[POST /admin/letter-templates/:id/restore] error:', error);
    res.status(500).json({ error: 'Failed to restore letter template.' });
  }
};

// =============================================
// SMART DELETE / DEACTIVATE LETTER TEMPLATE (System Admin)
// - Protects trainer_appointment_letter from deletion
// - If historical letters exist, deactivates cleanly (preserving metadata & audit links)
// - If 0 historical letters exist, permanently deletes (and DB FK ON DELETE SET NULL
//   + frozen letter snapshots guarantee historical letters can never break)
// =============================================
exports.deleteLetterTemplate = async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid letter template ID.' });
    }

    const existingRes = await query('SELECT * FROM letter_templates WHERE id = $1', [id]);
    if (existingRes.rows.length === 0) {
      return res.status(404).json({ error: 'Letter template not found.' });
    }
    const existing = existingRes.rows[0];

    if (PROTECTED_SYSTEM_CODES.has(existing.code)) {
      return res.status(400).json({
        error: 'The system Trainer Appointment Letter template cannot be deleted (you may edit its wording anytime).'
      });
    }

    const usageRes = await query(
      `SELECT COUNT(*)::int AS cnt
       FROM incident_letters
       WHERE template_id = $1
          OR LOWER(TRIM(COALESCE(template_type, ''))) = LOWER(TRIM($2))`,
      [id, existing.code]
    );
    const usageCount = usageRes.rows[0]?.cnt || 0;

    if (usageCount > 0) {
      const updRes = await query(
        `UPDATE letter_templates
         SET is_active = FALSE, updated_by = $1, updated_at = NOW()
         WHERE id = $2
         RETURNING *`,
        [req.user.id, id]
      );

      await auditLog(req.user.id, 'LETTER_TEMPLATE_DEACTIVATED', null, {
        templateId: id,
        code: existing.code,
        name: existing.name,
        usageCount,
        reason: 'Referenced by historical letters'
      }, req.ip);

      return res.json({
        success: true,
        action: 'deactivated',
        usageCount,
        template: updRes.rows[0],
        message: `"${existing.name}" has ${usageCount} historical letter(s) and was deactivated instead of permanently deleted. All previously issued letters remain unchanged.`
      });
    }

    await query('DELETE FROM letter_templates WHERE id = $1', [id]);

    await auditLog(req.user.id, 'LETTER_TEMPLATE_DELETED', null, {
      templateId: id,
      code: existing.code,
      name: existing.name
    }, req.ip);

    res.json({
      success: true,
      action: 'deleted',
      message: `Template "${existing.name}" permanently deleted.`
    });
  } catch (error) {
    console.error('[DELETE /admin/letter-templates/:id] error:', error);
    res.status(500).json({ error: 'Failed to delete letter template.' });
  }
};
