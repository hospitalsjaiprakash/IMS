const { query, getClient } = require('../config/database');
const { auditLog } = require('../middleware/auth');
const { createNotification } = require('../utils/notifications');
const { sendEmail } = require('../utils/emailService');
const { generateIncidentQrCode, getIncidentUrl } = require('../utils/qrCodeService');
const { buildInitialLetterData, TEMPLATE_DEFINITIONS, formatDate, resolveCcRecipients, formatCcEntryDisplay } = require('../utils/letterTemplates');
const { numberToWords } = require('../utils/numberToWords');
const { recordEvent, recordLetterVersion, getNextRoundNo } = require('../utils/incidentEvents');
const { generateLetterPdf } = require('../services/pdfService');
const { buildEmailDispatchNoticeHtml } = require('../templates/letterHtmlTemplate');
const { isR2Configured, uploadToR2, downloadFromR2 } = require('../config/s3');
const {
  isPrivilegedRole,
  canUserAccessIncident,
  getUserManagedDepartmentsForIncident,
  canNonPrivilegedUserViewLetter
} = require('../utils/accessControl');

/**
 * Helper to normalize template keys between frontend and database check constraints
 */
function normalizeTemplateType(t) {
  if (!t) return 'warning_letter';
  const str = String(t).toLowerCase().trim();
  const map = {
    'warning': 'warning_letter',
    'warning_letter': 'warning_letter',
    'advisory': 'advisory_letter',
    'advisory_letter': 'advisory_letter',
    'suggestion': 'suggestion_letter',
    'suggestion_letter': 'suggestion_letter',
    'warning_penalty': 'warning_penalty_letter',
    'warning_penalty_letter': 'warning_penalty_letter',
    'penalty': 'warning_penalty_letter',
    'penalty_letter': 'warning_penalty_letter',
    'salary_deduction': 'warning_penalty_letter',
    'salary_deduction_letter': 'warning_penalty_letter',
    'training': 'training_letter',
    'training_letter': 'training_letter',
    'custom': 'custom_letter',
    'custom_letter': 'custom_letter',
    'counselling': 'training_letter',
    'counselling_letter': 'training_letter',
    'suspension': 'suspension_letter',
    'suspension_letter': 'suspension_letter',
    'transfer': 'transfer_letter',
    'transfer_letter': 'transfer_letter',
    'demotion': 'demotion_letter',
    'demotion_letter': 'demotion_letter',
    'termination': 'termination_letter',
    'termination_letter': 'termination_letter',
    'trainer_appointment': 'trainer_appointment_letter',
    'trainer_appointment_letter': 'trainer_appointment_letter',
  };
  return map[str] || str.replace(/[^a-z0-9_-]/g, '_').slice(0, 80);
}

// =============================================
// GET LETTERS FOR AN INCIDENT
// =============================================
exports.getIncidentLetters = async (req, res) => {
  try {
    const { id } = req.params;

    const allowed = await canUserAccessIncident(req.user, id);
    if (!allowed) {
      return res.status(403).json({ error: 'Access denied: You are not authorized to view letters for this incident.' });
    }

    const result = await query(
      `SELECT l.*,
              l.recipient_name as employee_name,
              COALESCE(
                CASE WHEN l.recipient_emp_no ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL ELSE l.recipient_emp_no END,
                u_recip.employee_id,
                l.recipient_emp_no
              ) as employee_code,
              l.recipient_department as employee_department,
              l.recipient_designation as employee_designation,
              l.reference_number as ref_number,
              l.template_type as letter_type,
              COALESCE(l.template_name_snapshot, lt.name) as template_name,
              l.body_text as body_content,
              l.cc_recipients as cc_list,
              l.qr_code_url as qr_code_data,
              u_recip.employee_id as user_employee_id,
              u_recip.department as user_department,
              u_draft.full_name as drafted_by_name,
              u_app.full_name as approved_by_name
       FROM incident_letters l
       LEFT JOIN letter_templates lt ON lt.id = l.template_id
       LEFT JOIN users u_draft ON u_draft.id = l.drafted_by
       LEFT JOIN users u_app ON u_app.id = l.approved_by
       LEFT JOIN users u_recip ON u_recip.id::text = l.employee_id::text OR u_recip.id::text = l.recipient_emp_no
       WHERE l.incident_id = $1 
         AND l.template_type NOT IN ('trainer_appointment', 'trainer_appointment_letter')
       ORDER BY l.created_at ASC`,
      [id]
    );

    let visibleRows = result.rows;
    if (!isPrivilegedRole(req.user)) {
      const managedDepts = await getUserManagedDepartmentsForIncident(req.user, id);
      visibleRows = visibleRows.filter((letter) =>
        canNonPrivilegedUserViewLetter(req.user, letter, managedDepts)
      );
    }

    // Ensure qr_code_url is fresh/valid for each letter
    const lettersWithQr = await Promise.all(visibleRows.map(async (letter) => {
      if (!letter.qr_code_url) {
        letter.qr_code_url = await generateIncidentQrCode(id);
      }
      letter.qr_code_data = letter.qr_code_url;
      return letter;
    }));

    res.json(lettersWithQr);
  } catch (error) {
    console.error('[GET /incidents/:id/letters] error:', error);
    res.status(500).json({ error: 'Failed to fetch incident letters.' });
  }
};

// =============================================
// GET OFFICIAL LETTER PDF (Draft or Frozen)
// =============================================
exports.getLetterPdf = async (req, res) => {
  try {
    const { id, letterId } = req.params;

    const allowed = await canUserAccessIncident(req.user, id);
    if (!allowed) {
      return res.status(403).json({ error: 'Access denied: You are not authorized to access this letter PDF.' });
    }

    const letterRes = await query(
      `SELECT l.*,
              COALESCE(
                CASE WHEN l.recipient_emp_no ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL ELSE l.recipient_emp_no END,
                u_recip.employee_id,
                l.recipient_emp_no
              ) as employee_code,
              u_recip.employee_id as user_employee_id,
              u_recip.department as user_department,
              u_draft.full_name as drafted_by_name,
              u_app.full_name as approved_by_name
       FROM incident_letters l
       LEFT JOIN users u_draft ON u_draft.id = l.drafted_by
       LEFT JOIN users u_app ON u_app.id = l.approved_by
       LEFT JOIN users u_recip ON u_recip.id::text = l.employee_id::text OR u_recip.id::text = l.recipient_emp_no
       WHERE l.id = $1 AND l.incident_id = $2`,
      [letterId, id]
    );

    if (!letterRes.rows.length) {
      return res.status(404).json({ error: 'Letter not found.' });
    }

    const letter = letterRes.rows[0];
    const isApproved = ['approved', 'dispatched'].includes(letter.status);
    const privileged = isPrivilegedRole(req.user);

    // Non-privileged users cannot access draft/pending letters or letters addressed to unrelated staff
    if (!privileged) {
      if (!isApproved) {
        return res.status(403).json({ error: 'Access denied: Draft or pending letters are restricted to IMC and Management.' });
      }
      const managedDepts = await getUserManagedDepartmentsForIncident(req.user, id);
      if (!canNonPrivilegedUserViewLetter(req.user, letter, managedDepts)) {
        return res.status(403).json({ error: 'Access denied: You are not authorized to access this formal letter.' });
      }
    }

    const safeRefName = String(letter.reference_number || 'letter').replace(/[^a-zA-Z0-9._-]/g, '_');

    // If letter is already approved and has frozen PDF in R2, stream from R2
    if (isApproved && letter.pdf_storage_path && isR2Configured()) {
      try {
        const buffer = await downloadFromR2(letter.pdf_storage_path);
        const filename = `${safeRefName}.pdf`;
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
        return res.end(Buffer.from(buffer));
      } catch (r2Err) {
        console.warn('[getLetterPdf] Failed downloading from R2, generating fresh:', r2Err.message);
      }
    }

    // Generate PDF on the fly
    const incRes = await query('SELECT * FROM incidents WHERE id = $1', [id]);
    const incident = incRes.rows[0] || {};
    const qrCodeDataUrl = letter.qr_code_url || await generateIncidentQrCode(id);

    const pdfBuffer = await generateLetterPdf({
      letter,
      incident,
      approvers: {
        draftedByName: letter.drafted_by_name,
        approvedByName: letter.approved_by_name
      },
      qrCodeDataUrl,
      isDraft: !isApproved,
      incidentUrl: getIncidentUrl(id)
    });

    const filename = `${safeRefName}${!isApproved ? '_DRAFT' : ''}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    return res.end(Buffer.from(pdfBuffer));
  } catch (error) {
    console.error('[GET /incidents/:id/letters/:letterId/pdf] error:', error);
    res.status(500).json({ error: error.message || 'Failed to generate letter PDF.' });
  }
};

// =============================================
// GET DEFAULT TEMPLATE PRE-FILL DATA
// =============================================
exports.getLetterTemplateDefaults = async (req, res) => {
  try {
    if (!isPrivilegedRole(req.user)) {
      return res.status(403).json({ error: 'Access denied. Insufficient permissions.' });
    }
    const { id } = req.params;
    const employeeId = req.query.employeeId;
    const rawType = req.query.templateType || req.query.letterType;

    if (!employeeId || !rawType) {
      return res.status(400).json({ error: 'employeeId and templateType (or letterType) are required.' });
    }

    const templateType = normalizeTemplateType(rawType);

    // Get incident details with human-readable location names for {{location}} placeholder
    const incRes = await query(
      `SELECT i.*,
              ml.name AS main_location_name,
              sl.name AS sub_location_name
       FROM incidents i
       LEFT JOIN main_locations ml ON ml.id = i.main_location_id
       LEFT JOIN sub_locations sl ON sl.id = i.sub_location_id
       WHERE i.id = $1`,
      [id]
    );
    if (!incRes.rows.length) return res.status(404).json({ error: 'Incident not found.' });
    const incident = incRes.rows[0];

    // Find employee in master_employees or users
    let emp = null;
    const mRes = await query(
      'SELECT id, employee_id, name, email, phone, department, designation FROM master_employees WHERE id::text = $1 OR employee_id = $1',
      [employeeId]
    );
    if (mRes.rows.length) {
      emp = mRes.rows[0];
    } else {
      const uRes = await query(
        'SELECT id, employee_id, full_name as name, email, phone, department, designation FROM users WHERE id::text = $1 OR employee_id = $1',
        [employeeId]
      );
      if (uRes.rows.length) emp = uRes.rows[0];
    }

    if (!emp) {
      return res.status(404).json({ error: 'Employee not found.' });
    }

    // Calculate sequential letter number for current year
    const currentYear = new Date().getFullYear();
    const countRes = await query(
      `SELECT COUNT(*) FROM incident_letters WHERE EXTRACT(YEAR FROM letter_date) = $1`,
      [currentYear]
    );
    const seq = String(parseInt(countRes.rows[0]?.count || '0', 10) + 1).padStart(3, '0');

    // If financial penalty, use penalty_amount from query if provided, or from employee's specific record, or incident
    let empPenaltyAmount = null;
    if (emp) {
      const respEmp = await query(
        `SELECT r.penalty_amount
         FROM incident_responsible_employees r
         LEFT JOIN users u ON u.id = r.employee_id
         WHERE r.incident_id = $1
           AND (r.employee_id::text = $2::text OR u.employee_id = $3)
         LIMIT 1`,
        [id, String(emp.id), emp.employee_id || '']
      );
      if (respEmp.rows.length && respEmp.rows[0].penalty_amount) {
        empPenaltyAmount = respEmp.rows[0].penalty_amount;
      }
    }

    const penaltyAmount = (req.query.penaltyAmount !== undefined && req.query.penaltyAmount !== '')
      ? req.query.penaltyAmount
      : (empPenaltyAmount || incident.penalty_amount || null);

    // Load live DB letter template if configured (prefer active row; graceful fallback to static defaults)
    const tplRes = await query(
      `SELECT *
       FROM letter_templates
       WHERE LOWER(TRIM(code)) = LOWER(TRIM($1))
       ORDER BY is_active DESC, id ASC
       LIMIT 1`,
      [templateType]
    );
    const dbTemplate = tplRes.rows[0] || null;

    const initialData = buildInitialLetterData({
      templateType,
      employee: emp,
      incident,
      yearSeq: seq,
      penaltyAmount,
      dbTemplate
    });

    const qrCodeUrl = await generateIncidentQrCode(id);

    res.json({
      ...initialData,
      qrCodeUrl,
      qrCodeData: qrCodeUrl,
      incidentUrl: getIncidentUrl(id)
    });
  } catch (error) {
    console.error('[GET /incidents/:id/letters/defaults] error:', error);
    res.status(500).json({ error: 'Failed to generate letter defaults.' });
  }
};

// =============================================
// DRAFT / SAVE A LETTER (IMC)
// =============================================
exports.saveLetterDraft = async (req, res) => {
  try {
    const { id } = req.params;
    const {
      letterId,
      employeeId,
      recipientName,
      recipientEmpNo,
      recipientDepartment,
      recipientDesignation,
      recipientEmail,
      templateType,
      letterType,
      referenceNumber,
      refNumber,
      letterDate,
      subject,
      salutation,
      bodyText,
      bodyContent,
      penaltyAmount,
      penaltyAmountWords,
      ccRecipients,
      ccList
    } = req.body;

    const finalTemplateType = normalizeTemplateType(templateType || letterType);
    const finalRefNumber = referenceNumber || refNumber || `JPHRC/IMC/${new Date().getFullYear()}/001`;
    const finalBodyText = bodyText || bodyContent || '';
    const finalCcRecipients = await resolveCcRecipients(ccRecipients || ccList || [], query);

    if (!employeeId || !finalBodyText) {
      return res.status(400).json({ error: 'Please provide employeeId and letter body content.' });
    }

    let finalEmpName = recipientName;
    let finalEmpNo = recipientEmpNo;
    const hasDeptInBody = Object.prototype.hasOwnProperty.call(req.body, 'recipientDepartment');
    const hasDesigInBody = Object.prototype.hasOwnProperty.call(req.body, 'recipientDesignation');
    const hasEmailInBody = Object.prototype.hasOwnProperty.call(req.body, 'recipientEmail');

    let finalEmpDept = hasDeptInBody
      ? (recipientDepartment && String(recipientDepartment).trim() ? String(recipientDepartment).trim() : null)
      : recipientDepartment;
    let finalEmpDesig = hasDesigInBody
      ? (recipientDesignation && String(recipientDesignation).trim() ? String(recipientDesignation).trim() : null)
      : recipientDesignation;
    let finalEmpEmail = hasEmailInBody
      ? (recipientEmail && String(recipientEmail).trim() ? String(recipientEmail).trim() : null)
      : recipientEmail;

    const isUuid = (val) => typeof val === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val.trim());

    // If finalEmpNo is missing or accidentally a UUID, or if finalEmpName is missing, resolve from DB
    if (!finalEmpNo || isUuid(finalEmpNo) || !finalEmpName) {
      const lookupId = (isUuid(finalEmpNo) ? finalEmpNo : null) || employeeId;
      if (lookupId) {
        const uRes = await query(
          'SELECT id, employee_id, full_name, email, department, designation FROM users WHERE id::text = $1 OR employee_id = $1',
          [lookupId]
        );
        if (uRes.rows.length) {
          if (!finalEmpName || finalEmpName === 'Staff Member') finalEmpName = uRes.rows[0].full_name;
          if (!finalEmpNo || isUuid(finalEmpNo)) finalEmpNo = uRes.rows[0].employee_id;
          if (!hasDeptInBody && !finalEmpDept) finalEmpDept = uRes.rows[0].department;
          if (!hasDesigInBody && !finalEmpDesig) finalEmpDesig = uRes.rows[0].designation;
          if (!hasEmailInBody && !finalEmpEmail) finalEmpEmail = uRes.rows[0].email;
        } else {
          const mRes = await query(
            'SELECT id, employee_id, name, email, department, designation FROM master_employees WHERE id::text = $1 OR employee_id = $1',
            [lookupId]
          );
          if (mRes.rows.length) {
            if (!finalEmpName || finalEmpName === 'Staff Member') finalEmpName = mRes.rows[0].name;
            if (!finalEmpNo || isUuid(finalEmpNo)) finalEmpNo = mRes.rows[0].employee_id;
            if (!hasDeptInBody && !finalEmpDept) finalEmpDept = mRes.rows[0].department;
            if (!hasDesigInBody && !finalEmpDesig) finalEmpDesig = mRes.rows[0].designation;
            if (!hasEmailInBody && !finalEmpEmail) finalEmpEmail = mRes.rows[0].email;
          }
        }
      }
    }

    if (!finalEmpName) {
      finalEmpName = 'Staff Member';
    }

    const defaultSalutation = finalEmpName.toLowerCase().startsWith('dr.')
      ? 'Dear Doctor,'
      : finalEmpName !== 'Staff Member'
        ? `Dear ${finalEmpName.split(' ')[0] || finalEmpName},`
        : 'Dear Staff,';
    const finalSalutation = (salutation && String(salutation).trim())
      ? String(salutation).trim()
      : defaultSalutation;

    const qrCodeUrl = await generateIncidentQrCode(id);
    const pAmt = (penaltyAmount !== undefined && penaltyAmount !== null && penaltyAmount !== '')
      ? Number(penaltyAmount)
      : null;
    const finalPenaltyWords = penaltyAmountWords || (pAmt ? numberToWords(pAmt) : null);

    // Resolve optional metadata link to letter_templates (frozen snapshot keeps historical letters immutable)
    const tplLookupRes = await query(
      `SELECT id, name FROM letter_templates WHERE LOWER(TRIM(code)) = LOWER(TRIM($1)) ORDER BY is_active DESC, id ASC LIMIT 1`,
      [finalTemplateType]
    );
    const matchedTemplateId = tplLookupRes.rows[0]?.id || null;
    const matchedTemplateName = tplLookupRes.rows[0]?.name || TEMPLATE_DEFINITIONS[finalTemplateType]?.name || null;

    let savedLetter = null;
    if (letterId) {
      // Update existing draft (allow clearing department, designation, or email to NULL when explicitly passed)
      const updateRes = await query(
        `UPDATE incident_letters
         SET template_type = $1::varchar,
             template_id = COALESCE($21::integer, template_id),
             template_name_snapshot = CASE WHEN template_type IS DISTINCT FROM $1::varchar THEN COALESCE($22::varchar, template_name_snapshot) ELSE COALESCE(template_name_snapshot, $22::varchar) END,
             reference_number = $2, letter_date = $3,
             subject = $4, salutation = $5, body_text = $6, penalty_amount = $7,
             penalty_amount_words = $8, cc_recipients = $9, qr_code_url = $10,
             recipient_name = COALESCE($11, recipient_name),
             recipient_emp_no = COALESCE($12, recipient_emp_no),
             recipient_department = CASE WHEN $18::boolean THEN $13 ELSE COALESCE($13, recipient_department) END,
             recipient_designation = CASE WHEN $19::boolean THEN $14 ELSE COALESCE($14, recipient_designation) END,
             recipient_email = CASE WHEN $20::boolean THEN $15 ELSE COALESCE($15, recipient_email) END,
             status = 'drafted', updated_at = NOW()
         WHERE id = $16 AND incident_id = $17
         RETURNING *`,
        [
          finalTemplateType,
          finalRefNumber,
          letterDate || new Date(),
          subject || 'Official Communication Notice',
          finalSalutation,
          finalBodyText,
          pAmt,
          finalPenaltyWords,
          JSON.stringify(finalCcRecipients),
          qrCodeUrl,
          finalEmpName,
          finalEmpNo || null,
          finalEmpDept || null,
          finalEmpDesig || null,
          finalEmpEmail || null,
          letterId,
          id,
          hasDeptInBody,
          hasDesigInBody,
          hasEmailInBody,
          matchedTemplateId,
          matchedTemplateName
        ]
      );
      savedLetter = updateRes.rows[0];
    } else {
      // Insert new draft
      const insertRes = await query(
        `INSERT INTO incident_letters (
           incident_id, employee_id, recipient_name, recipient_emp_no,
           recipient_department, recipient_designation, recipient_email,
           template_type, template_id, template_name_snapshot,
           reference_number, letter_date, subject,
           salutation, body_text, penalty_amount, penalty_amount_words,
           cc_recipients, qr_code_url, status, drafted_by, drafted_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $19, $20, $9, $10, $11, $12, $13, $14, $15, $16, $17, 'drafted', $18, NOW())
         RETURNING *`,
        [
          id,
          employeeId,
          finalEmpName,
          finalEmpNo || null,
          finalEmpDept || null,
          finalEmpDesig || null,
          finalEmpEmail || null,
          finalTemplateType,
          finalRefNumber,
          letterDate || new Date(),
          subject || 'Official Communication Notice',
          finalSalutation,
          finalBodyText,
          pAmt,
          finalPenaltyWords,
          JSON.stringify(finalCcRecipients),
          qrCodeUrl,
          req.user.id,
          matchedTemplateId,
          matchedTemplateName
        ]
      );
      savedLetter = insertRes.rows[0];
    }

    const isRevision = Boolean(letterId);
    const eventType = isRevision ? 'LETTER_REVISED' : 'LETTER_DRAFTED';
    const round = await getNextRoundNo(null, id, eventType);

    const letterEvent = await recordEvent(null, {
      incidentId: id,
      eventType,
      actor: req.user,
      roundNo: round,
      title: isRevision
        ? `Disciplinary Letter Revised: ${savedLetter.reference_number}`
        : `Disciplinary Letter Drafted: ${savedLetter.reference_number}`,
      summary: `${req.user.full_name} ${isRevision ? 'revised' : 'drafted'} ${finalTemplateType.replace(/_/g, ' ')} for ${finalEmpName} (${finalEmpDept || 'Staff'}). Ref: ${savedLetter.reference_number}.`,
      payload: {
        letterId: savedLetter.id,
        recipientName: finalEmpName,
        recipientEmpNo: finalEmpNo,
        recipientDepartment: finalEmpDept,
        recipientDesignation: finalEmpDesig,
        templateType: finalTemplateType,
        referenceNumber: savedLetter.reference_number,
        subject: savedLetter.subject,
        penaltyAmount: pAmt
      }
    });

    await recordLetterVersion(null, {
      letterId: savedLetter.id,
      incidentId: id,
      eventId: letterEvent.id,
      templateType: finalTemplateType,
      referenceNumber: savedLetter.reference_number,
      subject: savedLetter.subject,
      salutation: savedLetter.salutation,
      bodyText: finalBodyText,
      penaltyAmount: pAmt,
      penaltyAmountWords: finalPenaltyWords,
      ccRecipients: finalCcRecipients,
      changeSummary: isRevision ? 'Letter revised by IMC' : 'Initial draft created',
      createdBy: req.user.id
    });

    await auditLog(req.user.id, isRevision ? 'LETTER_REVISED' : 'LETTER_DRAFTED', id, {
      letterId: savedLetter.id,
      templateType: finalTemplateType,
      recipientName: finalEmpName
    }, req.ip);

    if (req.io) {
      req.io.emit('incident_updated', { id });
    }

    res.json({
      success: true,
      message: 'Letter saved successfully.',
      letter: savedLetter
    });
  } catch (error) {
    console.error('[POST /incidents/:id/letters/draft] error:', error);
    res.status(500).json({ error: error.message || 'Failed to save letter draft.' });
  }
};

// =============================================
// DELETE A LETTER DRAFT (IMC)
// =============================================
exports.deleteLetterDraft = async (req, res) => {
  try {
    const { id, letterId } = req.params;
    const existing = await query(`SELECT * FROM incident_letters WHERE id = $1 AND incident_id = $2`, [letterId, id]);
    const delRes = await query(
      `DELETE FROM incident_letters WHERE id = $1 AND incident_id = $2 AND status IN ('draft', 'drafted', 'rejected') RETURNING id`,
      [letterId, id]
    );
    if (!delRes.rows.length) {
      return res.status(400).json({ error: 'Letter could not be deleted or has already been approved/dispatched.' });
    }

    const letter = existing.rows[0] || {};
    await recordEvent(null, {
      incidentId: id,
      eventType: 'LETTER_DELETED',
      actor: req.user,
      title: `Draft Letter Discarded`,
      summary: `Draft letter (${letter.template_type ? letter.template_type.replace(/_/g, ' ') : 'notice'} for ${letter.recipient_name || 'Staff'}) was discarded by IMC.`,
      payload: {
        letterId,
        recipientName: letter.recipient_name,
        templateType: letter.template_type,
        referenceNumber: letter.reference_number
      }
    });

    if (req.io) {
      req.io.emit('incident_updated', { id });
    }

    res.json({ success: true, message: 'Draft letter deleted.' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to delete draft letter.' });
  }
};

// =============================================
// SUBMIT DRAFTED LETTERS TO MANAGEMENT (IMC)
// =============================================
exports.submitLettersToManagement = async (req, res) => {
  const client = await getClient();
  try {
    await client.query('BEGIN');
    const { id } = req.params;

    // Check that at least one letter has been drafted
    const lettersRes = await client.query(
      `SELECT * FROM incident_letters 
       WHERE incident_id = $1 AND template_type NOT IN ('trainer_appointment', 'trainer_appointment_letter')`,
      [id]
    );
    if (!lettersRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Please draft at least one letter before submitting to Management.' });
    }

    // Mark all employee letters as submitted_to_management
    await client.query(
      `UPDATE incident_letters
       SET status = 'submitted_to_management', updated_at = NOW()
       WHERE incident_id = $1 AND template_type NOT IN ('trainer_appointment', 'trainer_appointment_letter')`,
      [id]
    );

    // Update incident status
    await client.query(
      `UPDATE incidents
       SET status = 'pending_management_letter_approval', updated_at = NOW()
       WHERE id = $1`,
      [id]
    );

    const submitRound = await getNextRoundNo(client, id, 'LETTERS_SUBMITTED_TO_MGMT');
    await recordEvent(client, {
      incidentId: id,
      eventType: 'LETTERS_SUBMITTED_TO_MGMT',
      actor: req.user,
      roundNo: submitRound,
      statusBefore: 'pending_letter_generation',
      statusAfter: 'pending_management_letter_approval',
      title: `Formal Letters Submitted to Management (Round ${submitRound})`,
      summary: `IMC submitted ${lettersRes.rows.length} disciplinary / advisory letter(s) to Executive Management for final review and dispatch approval.`,
      payload: {
        letters: lettersRes.rows.map(l => ({
          id: l.id,
          recipientName: l.recipient_name,
          employeeNo: l.recipient_emp_no,
          templateType: l.template_type,
          referenceNumber: l.reference_number,
          subject: l.subject
        }))
      }
    });

    await client.query('COMMIT');

    const incRes = await query('SELECT reference_id FROM incidents WHERE id = $1', [id]);
    const refId = incRes.rows[0]?.reference_id || 'Incident';

    // Notify Management
    const mgmtUsers = await query("SELECT id, email, full_name FROM users WHERE role = 'head_management'");
    for (const mgmt of mgmtUsers.rows) {
      await createNotification(
        mgmt.id,
        id,
        'Formal Letters Awaiting Approval',
        `IMC has submitted ${lettersRes.rows.length} letter(s) for incident ${refId}. Your final approval is required for dispatch.`,
        'management_action'
      );
    }

    await auditLog(req.user.id, 'LETTERS_SUBMITTED_TO_MANAGEMENT', id, {
      letterCount: lettersRes.rows.length
    }, req.ip);

    if (req.io) {
      req.io.emit('incident_updated', { id });
    }

    res.json({
      success: true,
      message: `Successfully forwarded ${lettersRes.rows.length} letter(s) to Management for approval.`
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('[POST /incidents/:id/letters/submit-to-management] error:', error);
    res.status(500).json({ error: error.message || 'Failed to submit letters to Management.' });
  } finally {
    client.release();
  }
};

// =============================================
// MANAGEMENT DECISION ON LETTERS (APPROVE & DISPATCH / REVISE)
// =============================================
exports.submitManagementLetterDecision = async (req, res) => {
  const client = await getClient();
  try {
    await client.query('BEGIN');
    const { id } = req.params;
    const rawAction = (req.body.action || req.body.decision || '').toUpperCase();
    const rawNotes = req.body.revisionNotes || req.body.notes || '';

    const isRevision = ['REJECT_REVISION', 'REJECT', 'REVISE'].includes(rawAction);
    const isApproval = ['APPROVE', 'APPROVED', 'ACCEPT'].includes(rawAction);

    if (!isRevision && !isApproval) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Invalid management action specified.' });
    }

    const incRes = await client.query('SELECT * FROM incidents WHERE id = $1', [id]);
    if (!incRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Incident not found.' });
    }
    const incident = incRes.rows[0];

    const lettersRes = await client.query(
      `SELECT * FROM incident_letters 
       WHERE incident_id = $1 
         AND template_type NOT IN ('trainer_appointment', 'trainer_appointment_letter')`,
      [id]
    );
    if (!lettersRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'No employee disciplinary letters found to process.' });
    }

    if (isRevision) {
      if (!rawNotes || !rawNotes.trim()) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Please provide revision feedback for IMC.' });
      }

      await client.query(
        `UPDATE incident_letters
         SET status = 'rejected', revision_notes = $1, updated_at = NOW()
         WHERE incident_id = $2
           AND template_type NOT IN ('trainer_appointment', 'trainer_appointment_letter')`,
        [rawNotes.trim(), id]
      );

      await client.query(
        `UPDATE incidents
         SET status = 'pending_letter_generation', updated_at = NOW()
         WHERE id = $1`,
        [id]
      );

      await client.query(
        `INSERT INTO feedbacks (incident_id, author_id, role, feedback_text, stage)
         VALUES ($1, $2, 'head_management', $3, 'letter_revision_request')`,
        [id, req.user.id, `Management Letter Revision Request:\n${rawNotes.trim()}`]
      );

      const revRound = await getNextRoundNo(client, id, 'LETTERS_RETURNED_FOR_REVISION');
      await recordEvent(client, {
        incidentId: id,
        eventType: 'LETTERS_RETURNED_FOR_REVISION',
        actor: req.user,
        roundNo: revRound,
        statusBefore: 'pending_management_letter_approval',
        statusAfter: 'pending_letter_generation',
        title: `Letters Returned for Revision (Round ${revRound})`,
        summary: `Executive Management returned formal letters to IMC for revision. Notes: "${rawNotes.trim()}"`,
        payload: {
          revisionNotes: rawNotes.trim(),
          returnedLettersCount: lettersRes.rows.length
        }
      });

      await client.query('COMMIT');

      // Notify IMC
      const imcUsers = await query("SELECT id FROM users WHERE role = 'imc' OR is_imc_lead = TRUE");
      for (const imc of imcUsers.rows) {
        await createNotification(
          imc.id,
          id,
          'Letters Returned for Revision',
          `Management requested letter revisions for incident ${incident.reference_id}: "${rawNotes.trim()}".`,
          'management_action'
        );
      }

      await auditLog(req.user.id, 'LETTERS_REJECTED_FOR_REVISION', id, { revisionNotes: rawNotes }, req.ip);

      if (req.io) {
        req.io.emit('incident_updated', { id });
      }

      return res.json({ success: true, message: 'Returned to IMC for letter revision.' });
    }

    // ACTION === 'APPROVE' -> DISPATCH LETTERS & CLOSE INCIDENT OR ADVANCE TO TRAINING
    await client.query(
      `UPDATE incident_letters
       SET status = 'approved', approved_by = $1, approved_at = NOW(),
           dispatched_at = NOW(), updated_at = NOW()
       WHERE incident_id = $2
         AND template_type NOT IN ('trainer_appointment', 'trainer_appointment_letter')`,
      [req.user.id, id]
    );

    // Check if training remains to be scheduled or completed for involved staff
    let hasRemainingTraining = false;
    try {
      const trainingCheck = await client.query(
        `SELECT COUNT(*) FROM incident_responsible_employees 
         WHERE incident_id = $1 
           AND needs_training = TRUE 
           AND (training_completed IS NULL OR training_completed = FALSE)`,
        [id]
      );
      hasRemainingTraining = parseInt(trainingCheck.rows[0]?.count || '0', 10) > 0;
    } catch (trainErr) {
      console.warn('[ManagementLetterDecision] Training check fallback:', trainErr.message);
      try {
        const incCheck = await client.query(
          `SELECT needs_training, training_completed FROM incidents WHERE id = $1`,
          [id]
        );
        hasRemainingTraining = Boolean(incCheck.rows[0]?.needs_training) && !Boolean(incCheck.rows[0]?.training_completed);
      } catch (_) {
        hasRemainingTraining = false;
      }
    }

    if (!hasRemainingTraining) {
      try {
        const incNeedsTrainingRes = await client.query(
          `SELECT needs_training, training_completed FROM incidents WHERE id = $1`,
          [id]
        );
        if (Boolean(incNeedsTrainingRes.rows[0]?.needs_training) && !Boolean(incNeedsTrainingRes.rows[0]?.training_completed)) {
          hasRemainingTraining = true;
        }
      } catch (_) {}
    }

    let nextStatus = 'closed';
    if (hasRemainingTraining) {
      try {
        const trainerAssignRes = await client.query(
          `SELECT status FROM incident_trainers WHERE incident_id = $1 ORDER BY created_at DESC LIMIT 1`,
          [id]
        );
        if (trainerAssignRes.rows.length > 0) {
          const tStatus = trainerAssignRes.rows[0].status;
          if (tStatus === 'completed') {
            nextStatus = 'pending_imc_training_review';
          } else if (tStatus === 'verified' || tStatus === 'verified_by_imc') {
            nextStatus = 'with_head_management';
          } else {
            nextStatus = 'training_in_progress';
          }
        } else {
          nextStatus = 'pending_trainer_assignment';
        }
      } catch (trErr) {
        nextStatus = 'pending_trainer_assignment';
      }
    }

    const resolvedAt = (nextStatus === 'closed') ? new Date() : null;
    await client.query(
      `UPDATE incidents
       SET status = $1, resolved_at = $2, updated_at = NOW()
       WHERE id = $3`,
      [nextStatus, resolvedAt, id]
    );

    const roundNo = await getNextRoundNo(client, id, 'LETTERS_APPROVED_DISPATCHED');
    await recordEvent(client, {
      incidentId: id,
      eventType: 'LETTERS_APPROVED_DISPATCHED',
      actor: req.user,
      roundNo,
      statusBefore: 'pending_management_letter_approval',
      statusAfter: nextStatus,
      title: `Formal Letters Approved & Dispatched`,
      summary: `Executive Management approved and authorized dispatch of ${lettersRes.rows.length} formal letter(s). Dispatched to recipients via verified email with QR code.`,
      payload: {
        letters: lettersRes.rows.map(l => ({
          id: l.id,
          recipientName: l.recipient_name,
          recipientEmail: l.recipient_email,
          templateType: l.template_type,
          referenceNumber: l.reference_number,
          subject: l.subject
        })),
        nextStatus
      }
    });

    await client.query('COMMIT');

    // ── POST-COMMIT ASYNCHRONOUS NOTIFICATIONS & EMAIL DISPATCH (NON-BLOCKING) ──
    try {
      const incidentUrl = getIncidentUrl(id);
      const approverName = req.user.full_name || 'Executive Management Authority';

      for (const letter of lettersRes.rows) {
        try {
          const qrCodeDataUrl = letter.qr_code_url || await generateIncidentQrCode(id);

          // 1. Generate frozen authentic hospital letterhead PDF
          let pdfBuffer = null;
          try {
            pdfBuffer = await generateLetterPdf({
              letter,
              incident,
              approvers: {
                draftedByName: letter.drafted_by_name || 'Incident Management Committee Lead',
                approvedByName: approverName
              },
              qrCodeDataUrl,
              isDraft: false,
              incidentUrl
            });

            // 2. Freeze PDF into Cloudflare R2
            if (isR2Configured() && pdfBuffer) {
              const { withStoragePrefix } = require('../utils/storageKey');
              const s3Key = withStoragePrefix(`${incident.reference_id}/letters/${letter.reference_number}.pdf`);
              await uploadToR2(s3Key, pdfBuffer, 'application/pdf', {
                incidentId: id,
                letterId: letter.id,
                referenceNumber: letter.reference_number
              });
              await query('UPDATE incident_letters SET pdf_storage_path = $1 WHERE id = $2', [s3Key, letter.id]);
              letter.pdf_storage_path = s3Key;
            }
          } catch (pdfErr) {
            console.error('[Letter Dispatch] Warning generating PDF for letter:', letter.id, pdfErr.message);
          }

          // 3. Build email notification with PDF attachment
          const emailHtml = buildEmailDispatchNoticeHtml({
            letter,
            incident,
            portalUrl: incidentUrl
          });

          const emailAttachments = pdfBuffer ? [
            {
              filename: `${letter.reference_number}.pdf`,
              content: pdfBuffer,
              contentType: 'application/pdf'
            }
          ] : [];

          if (letter.recipient_email) {
            sendEmail(letter.recipient_email, {
              subject: `${letter.subject} - Ref: ${letter.reference_number}`,
              html: emailHtml,
              text: `${letter.subject}\n\nRef: ${letter.reference_number}\nDate: ${formatDate(letter.letter_date)}\n\nTo:\n${letter.recipient_name} (${letter.recipient_emp_no || ''})\n${letter.recipient_department} - ${letter.recipient_designation}\n\n${letter.body_text}\n\nOfficial signed letter is attached.\nVerify incident at: ${incidentUrl}`,
              attachments: emailAttachments
            }).catch(err => console.error('[Letter Dispatch] Email to employee failed:', err.message));
          }

          let ccList = [];
          if (Array.isArray(letter.cc_recipients)) {
            ccList = letter.cc_recipients;
          } else if (typeof letter.cc_recipients === 'string') {
            try { ccList = JSON.parse(letter.cc_recipients); } catch (_) { ccList = []; }
          }

          for (const cc of ccList) {
            if (!cc || typeof cc !== 'object') continue;
            if (cc.email) {
              const ccEmailHtml = buildEmailDispatchNoticeHtml({
                letter,
                incident,
                portalUrl: incidentUrl,
                ccRecipient: cc
              });
              sendEmail(cc.email, {
                subject: `[CC] ${letter.subject} - Ref: ${letter.reference_number}`,
                html: ccEmailHtml,
                text: `[CARBON COPY]\n\nDear ${cc.name || cc.full_name || 'Colleague'},\n\nYou have been copied (CC) on the formal letter "${letter.subject}" issued to ${letter.recipient_name}.\n\nRef: ${letter.reference_number}\nDate: ${formatDate(letter.letter_date)}\n\nOfficial signed letter is attached.\nIncident URL: ${incidentUrl}`,
                attachments: emailAttachments
              }).catch(err => console.error('[Letter Dispatch] CC email failed:', err.message));
            }
            let ccUserId = cc.user_id || null;
            if (!ccUserId && cc.employee_id) {
              const uLookup = await query('SELECT id FROM users WHERE LOWER(employee_id) = LOWER($1) AND is_active = TRUE LIMIT 1', [cc.employee_id]);
              ccUserId = uLookup.rows[0]?.id || null;
            }
            if (ccUserId) {
              await createNotification(
                ccUserId,
                id,
                `Formal Letter Copy (CC) — ${letter.reference_number}`,
                `You have been copied (CC) on formal letter "${letter.subject}" issued to ${letter.recipient_name} for incident ${incident.reference_id}.`,
                'letter_cc'
              ).catch(() => {});
            }
          }
        } catch (lErr) {
          console.warn('[Letter Dispatch] Warning generating email for letter:', letter.id, lErr.message);
        }
      }

      // Notifications
      const imcMembers = await query("SELECT id FROM users WHERE role = 'imc' OR is_imc_lead = TRUE");
      if (hasRemainingTraining) {
        for (const m of imcMembers.rows) {
          await createNotification(
            m.id,
            id,
            'Letters Dispatched — Proceed with Training',
            `Management approved and dispatched ${lettersRes.rows.length} disciplinary letter(s) for incident ${incident.reference_id}. File remains active for Mandatory Training.`,
            'management_action'
          ).catch(() => {});
        }
      } else {
        if (incident.reporter_id) {
          await createNotification(
            incident.reporter_id,
            id,
            'Incident Concluded & Closed',
            `Management has approved formal directives and officially closed incident ${incident.reference_id}.`,
            'incident_closed'
          ).catch(() => {});
        }

        for (const m of imcMembers.rows) {
          await createNotification(
            m.id,
            id,
            'Incident Closed by Management',
            `Management has approved and dispatched letters for incident ${incident.reference_id}. File is officially closed.`,
            'incident_closed'
          ).catch(() => {});
        }
      }

      await auditLog(req.user.id, hasRemainingTraining ? 'LETTERS_DISPATCHED_TRAINING_ACTIVE' : 'LETTERS_DISPATCHED_AND_CLOSED', id, {
        letterCount: lettersRes.rows.length,
        approver: req.user.full_name,
        nextStatus
      }, req.ip);

      if (req.io) {
        req.io.emit('incident_updated', { id });
      }
    } catch (bgErr) {
      console.warn('[ManagementLetterDecision] Background notifications warning:', bgErr.message);
    }

    res.json({
      success: true,
      message: hasRemainingTraining
        ? `Approved ${lettersRes.rows.length} letter(s). Dispatched to employee(s) and CC recipients. Incident remains ACTIVE for Mandatory Training.`
        : `Approved ${lettersRes.rows.length} letter(s). Dispatched to employee(s) and CC recipients. Incident is officially CLOSED.`
    });
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (_) {}
    console.error('[POST /incidents/:id/letters/management-decision] error:', error);
    res.status(500).json({ error: error.message || 'Failed to process management letter decision.' });
  } finally {
    client.release();
  }
};

/**
 * Helper to build an official branded HTML email for dispatched letters
 */
function buildLetterEmailHtml(letter, incident, incidentUrl, qrCodeDataUrl) {
  const ccRows = (Array.isArray(letter.cc_recipients) ? letter.cc_recipients : [])
    .map(formatCcEntryDisplay)
    .filter(Boolean)
    .map((entry, i) => `<li style="margin-bottom: 4px;">${i + 1}. ${entry}</li>`)
    .join('');

  return `
    <div style="max-width: 680px; margin: 0 auto; font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden; background: #ffffff; color: #1e293b; box-shadow: 0 4px 6px -1px rgba(0,0,0,0.05);">
      <!-- Hospital Header Banner -->
      <div style="background: linear-gradient(135deg, #1e3a8a 0%, #1e40af 100%); color: #ffffff; padding: 24px; text-align: center;">
        <h1 style="margin: 0; font-size: 20px; font-weight: 700; letter-spacing: 0.5px;">JAIPRAKASH HOSPITALS & RESEARCH CENTRE</h1>
        <p style="margin: 4px 0 0; font-size: 12px; color: #93c5fd; text-transform: uppercase; letter-spacing: 1px;">Incident Management Committee</p>
      </div>

      <!-- Letterhead Body -->
      <div style="padding: 32px 28px; line-height: 1.6;">
        <div style="display: flex; justify-content: space-between; border-bottom: 2px solid #f1f5f9; padding-bottom: 12px; margin-bottom: 20px;">
          <div><strong>Ref No:</strong> ${letter.reference_number}</div>
          <div style="text-align: right;"><strong>Date:</strong> ${formatDate(letter.letter_date)}</div>
        </div>

        <div style="margin-bottom: 20px; background: #f8fafc; padding: 14px 18px; border-radius: 8px; border-left: 4px solid #3b82f6;">
          <div style="font-weight: 700; font-size: 14px; color: #0f172a;">To,</div>
          <div style="font-size: 14px; font-weight: 600; color: #1e293b;">${letter.recipient_name}</div>
          ${letter.recipient_emp_no ? `<div style="font-size: 12px; color: #475569;">Emp. No.: ${letter.recipient_emp_no}</div>` : ''}
          <div style="font-size: 12px; color: #475569;">Dept.: ${letter.recipient_department || ''}${letter.recipient_designation ? `, ${letter.recipient_designation}` : ''}</div>
        </div>

        <div style="margin-bottom: 16px;">
          <strong style="color: #0f172a; font-size: 15px;">Subject: ${letter.subject}</strong>
        </div>

        <div style="font-weight: 600; margin-bottom: 12px; color: #334155;">
          ${letter.salutation || 'Dear Staff,'}
        </div>

        <div style="font-size: 13.5px; color: #334155; white-space: pre-line; margin-bottom: 24px; text-align: justify;">
${letter.body_text}
        </div>

        <!-- Signature Block -->
        <div style="margin-top: 32px; border-top: 1px solid #e2e8f0; padding-top: 20px;">
          <p style="margin: 0; font-weight: 700; color: #0f172a;">By Order of,</p>
          <p style="margin: 2px 0 0; font-size: 13px; color: #475569;">Incident Management Committee & Executive Management</p>
          <p style="margin: 2px 0 0; font-size: 12px; color: #64748b;">Jaiprakash Hospitals & Research Centre</p>
        </div>

        <!-- CC & QR Code Footer -->
        <div style="margin-top: 28px; padding-top: 16px; border-top: 1px dashed #cbd5e1; display: flex; justify-content: space-between; align-items: flex-start; gap: 20px;">
          <div style="flex: 1;">
            <div style="font-weight: 700; font-size: 12px; text-transform: uppercase; color: #475569; margin-bottom: 6px;">CC To:</div>
            <ul style="margin: 0; padding-left: 0; list-style-type: none; font-size: 11px; color: #64748b; line-height: 1.5;">
              ${ccRows}
            </ul>
          </div>
          ${qrCodeDataUrl ? `
            <div style="text-align: center; width: 130px; flex-shrink: 0;">
              <img src="${qrCodeDataUrl}" alt="Incident QR Code" style="width: 100px; height: 100px; border-radius: 6px; border: 1px solid #cbd5e1; padding: 2px; background: #fff;" />
              <div style="font-size: 9px; color: #64748b; margin-top: 4px; line-height: 1.2;">
                Scan to view incident dossier in IMS
              </div>
            </div>
          ` : ''}
        </div>

        <div style="margin-top: 20px; text-align: center; font-size: 11px; color: #94a3b8;">
          <a href="${incidentUrl}" target="_blank" style="color: #2563eb; text-decoration: underline;">Click here to access incident record directly in IMS</a>
        </div>
      </div>
    </div>
  `;
}
