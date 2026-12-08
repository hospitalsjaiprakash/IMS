const { query, getClient } = require('../config/database');
const { auditLog } = require('../middleware/auth');
const { createNotification } = require('../utils/notifications');
const { sendEmail, templates } = require('../utils/emailService');
const { generateIncidentQrCode, getIncidentUrl } = require('../utils/qrCodeService');
const { formatDate, resolveCcRecipients, formatCcEntryDisplay } = require('../utils/letterTemplates');
const { numberToWords } = require('../utils/numberToWords');
const { recordEvent, linkAttachmentsToEvent, recordLetterVersion, getNextRoundNo } = require('../utils/incidentEvents');
const { generateLetterPdf } = require('../services/pdfService');
const { buildEmailDispatchNoticeHtml } = require('../templates/letterHtmlTemplate');
const { isR2Configured, uploadToR2, downloadFromR2 } = require('../config/s3');
const {
  isPrivilegedRole,
  canUserAccessIncident
} = require('../utils/accessControl');
const {
  getIstDateString,
  toIsoDateOnly,
  addDaysToIsoDate,
  formatIsoDateDisplay,
  isStrictImcConvenor,
  getActiveImcConvenorRecipients,
  isPrimaryLetterRecipient,
  recalculatePostDispatchIncidentStatus
} = require('../utils/imcRecipients');
const { autoCancelOpenMeetingsForIncident, notifyCancelledMeetings } = require('./incidentMeetingsController');

/**
 * Helper to normalize template keys between frontend and database check constraints
 */
function normalizeTemplateType(t) {
  if (!t) return 'manual_letter';
  const str = String(t).toLowerCase().trim();
  const map = {
    'manual': 'manual_letter',
    'manual_letter': 'manual_letter',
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

    // Formal letters are strictly visible in the portal to Admin, IMC, and Management only
    if (!isPrivilegedRole(req.user)) {
      return res.json([]);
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
              (u_recip.password_hash IS NOT NULL) as recipient_is_registered,
              u_draft.full_name as drafted_by_name,
              u_app.full_name as approved_by_name,
              u_fsub.full_name as followup_submitted_by_name,
              u_fver.full_name as followup_verified_by_name,
              COALESCE(
                (
                  SELECT json_agg(
                    json_build_object(
                      'id', a_fu.id,
                      'original_filename', a_fu.original_filename,
                      'stored_filename', a_fu.stored_filename,
                      'file_size', a_fu.file_size,
                      'mime_type', a_fu.mime_type,
                      'created_at', a_fu.created_at
                    ) ORDER BY a_fu.created_at ASC
                  )
                  FROM attachments a_fu
                  WHERE a_fu.letter_id = l.id AND a_fu.stage = 'letter_followup_evidence'
                ),
                '[]'::json
              ) as followup_attachments
       FROM incident_letters l
       LEFT JOIN letter_templates lt ON lt.id = l.template_id
       LEFT JOIN users u_draft ON u_draft.id = l.drafted_by
       LEFT JOIN users u_app ON u_app.id = l.approved_by
       LEFT JOIN users u_fsub ON u_fsub.id = l.followup_submitted_by
       LEFT JOIN users u_fver ON u_fver.id = l.followup_verified_by
       LEFT JOIN users u_recip ON u_recip.id::text = l.employee_id::text OR u_recip.id::text = l.recipient_emp_no OR LOWER(u_recip.employee_id) = LOWER(l.recipient_emp_no)
       WHERE l.incident_id = $1 
         AND l.template_type NOT IN ('trainer_appointment', 'trainer_appointment_letter')
       ORDER BY l.created_at ASC`,
      [id]
    );

    // Ensure qr_code_url is fresh/valid for each letter
    const lettersWithQr = await Promise.all(result.rows.map(async (letter) => {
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

    // Formal letters & PDFs are strictly viewable in the portal by Admin, IMC, and Management only
    if (!isPrivilegedRole(req.user)) {
      return res.status(403).json({
        error: 'Access denied: Official letters are only viewable in the portal by Admin, IMC Committee members, and Management.'
      });
    }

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
// GET LETTER METADATA DEFAULTS (NO PREFILLED SUBJECT/BODY/SALUTATION)
// =============================================
exports.getLetterTemplateDefaults = async (req, res) => {
  try {
    if (!isPrivilegedRole(req.user)) {
      return res.status(403).json({ error: 'Access denied. Insufficient permissions.' });
    }
    const { id } = req.params;
    const employeeId = req.query.employeeId;
    const rawType = req.query.templateType || req.query.letterType || '';
    const isTrainerCategory =
      String(req.query.category || '').toLowerCase().trim() === 'trainer' ||
      String(rawType).toLowerCase().includes('trainer');

    if (!employeeId) {
      return res.status(400).json({ error: 'employeeId is required.' });
    }

    const incRes = await query('SELECT id, reference_id FROM incidents WHERE id = $1', [id]);
    if (!incRes.rows.length) return res.status(404).json({ error: 'Incident not found.' });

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

    // Check whether recipient has activated their IMS account (password_hash IS NOT NULL)
    let recipientIsRegistered = false;
    const regRes = await query(
      `SELECT (password_hash IS NOT NULL) AS is_registered
       FROM users
       WHERE id::text = $1 OR LOWER(employee_id) = LOWER($2)
       LIMIT 1`,
      [String(employeeId), String(emp.employee_id || employeeId)]
    );
    if (regRes.rows.length > 0) {
      recipientIsRegistered = Boolean(regRes.rows[0].is_registered);
    }

    // Calculate sequential reference number for current year
    const currentYear = new Date().getFullYear();
    const countRes = isTrainerCategory
      ? await query(
          `SELECT COUNT(*) FROM incident_letters WHERE template_type LIKE '%trainer%' AND EXTRACT(YEAR FROM letter_date) = $1`,
          [currentYear]
        )
      : await query(
          `SELECT COUNT(*) FROM incident_letters WHERE EXTRACT(YEAR FROM letter_date) = $1`,
          [currentYear]
        );
    const seq = String(parseInt(countRes.rows[0]?.count || '0', 10) + 1).padStart(3, '0');
    const refPrefix = isTrainerCategory ? 'JPHRC/TRN' : 'JPHRC/IMC';
    const referenceNumber = `${refPrefix}/${currentYear}/${seq}`;
    const letterDate = new Date().toISOString().split('T')[0];

    const qrCodeUrl = await generateIncidentQrCode(id);

    res.json({
      templateType: isTrainerCategory ? 'trainer_appointment_letter' : 'manual_letter',
      templateId: null,
      templateName: null,
      requiresPenalty: false,
      referenceNumber,
      refNumber: referenceNumber,
      letterDate,
      recipientName: emp.name || 'Staff Member',
      recipientEmpNo: emp.employee_id || '',
      recipientDepartment: emp.department || '',
      recipientDesignation: emp.designation || '',
      recipientEmail: emp.email || '',
      recipientIsRegistered,
      subject: '',
      salutation: '',
      bodyText: '',
      bodyContent: '',
      penaltyAmount: null,
      penaltyAmountWords: null,
      ccRecipients: [],
      qrCodeUrl,
      qrCodeData: qrCodeUrl,
      incidentUrl: getIncidentUrl(id)
    });
  } catch (error) {
    console.error('[GET /incidents/:id/letters/defaults] error:', error);
    res.status(500).json({ error: 'Failed to generate letter metadata defaults.' });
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
      ccList,
      requiresFollowup,
      requires_followup,
      followupAllowedDays,
      followup_allowed_days,
      followupInstructions,
      followup_instructions
    } = req.body;

    const finalRequiresFollowup = Boolean(
      requiresFollowup === true ||
      requiresFollowup === 'true' ||
      requires_followup === true ||
      requires_followup === 'true'
    );
    const rawFollowupDays = followupAllowedDays ?? followup_allowed_days;
    let finalFollowupDays = null;
    let finalFollowupInstructions = null;

    if (finalRequiresFollowup) {
      const parsedDays = parseInt(String(rawFollowupDays ?? '').trim(), 10);
      if (!Number.isInteger(parsedDays) || parsedDays < 1 || parsedDays > 365) {
        return res.status(400).json({
          error: 'When Follow-Up Action is required, Allowed Days must be a whole number between 1 and 365.'
        });
      }
      finalFollowupDays = parsedDays;
      const cleanInstr = String(followupInstructions ?? followup_instructions ?? '').trim();
      if (cleanInstr.length > 500) {
        return res.status(400).json({ error: 'Action Expected instructions cannot exceed 500 characters.' });
      }
      finalFollowupInstructions = cleanInstr || null;
    }

    const finalTemplateType = normalizeTemplateType(templateType || letterType);
    const finalRefNumber = referenceNumber || refNumber || `JPHRC/IMC/${new Date().getFullYear()}/001`;
    const finalSubject = String(subject || '').trim();
    const finalBodyText = String(bodyText || bodyContent || '').trim();
    const finalCcRecipients = await resolveCcRecipients(ccRecipients || ccList || [], query);

    if (!employeeId || !finalSubject || !finalBodyText) {
      return res.status(400).json({ error: 'Please provide employeeId, letter subject, and letter body content.' });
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

    // Salutation is entered manually inside the body; only persist a separate salutation if explicitly provided
    const finalSalutation = (salutation !== undefined && salutation !== null && String(salutation).trim())
      ? String(salutation).trim()
      : null;

    const qrCodeUrl = await generateIncidentQrCode(id);
    const pAmt = (penaltyAmount !== undefined && penaltyAmount !== null && penaltyAmount !== '')
      ? Number(penaltyAmount)
      : null;
    const finalPenaltyWords = penaltyAmountWords || (pAmt ? numberToWords(pAmt) : null);

    // Manual letters do not bind to predefined templates (historical snapshots remain preserved on legacy rows)
    const matchedTemplateId = null;
    const matchedTemplateName = null;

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
             requires_followup = $23::boolean,
             followup_allowed_days = $24,
             followup_instructions = $25,
             status = 'drafted', updated_at = NOW()
         WHERE id = $16 AND incident_id = $17
         RETURNING *`,
        [
          finalTemplateType,
          finalRefNumber,
          letterDate || new Date(),
          finalSubject,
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
          matchedTemplateName,
          finalRequiresFollowup,
          finalFollowupDays,
          finalFollowupInstructions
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
           cc_recipients, qr_code_url, requires_followup, followup_allowed_days,
           followup_instructions, status, drafted_by, drafted_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $19, $20, $9, $10, $11, $12, $13, $14, $15, $16, $17, $21, $22, $23, 'drafted', $18, NOW())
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
          finalSubject,
          finalSalutation,
          finalBodyText,
          pAmt,
          finalPenaltyWords,
          JSON.stringify(finalCcRecipients),
          qrCodeUrl,
          req.user.id,
          matchedTemplateId,
          matchedTemplateName,
          finalRequiresFollowup,
          finalFollowupDays,
          finalFollowupInstructions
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

      // Notify IMC Convenor ONLY (with System Admin fallback if zero Convenors — F2.2 A, F2.3 A)
      const { recipients: convenors, isFallbackToAdmin } = await getActiveImcConvenorRecipients(query);
      const prefix = isFallbackToAdmin ? '[Fallback: No Active IMC Convenor] ' : '';
      for (const imc of convenors) {
        await createNotification(
          imc.id,
          id,
          `${prefix}Letters Returned for Revision`,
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

    // ACTION === 'APPROVE' -> DISPATCH LETTERS & START FOLLOW-UP COUNTDOWNS (F3.1 A, F3.2 A)
    const dispatchBaseDate = getIstDateString();

    await client.query(
      `UPDATE incident_letters
       SET status = 'approved',
           approved_by = $1,
           approved_at = NOW(),
           dispatched_at = NOW(),
           followup_base_date = CASE WHEN requires_followup = TRUE THEN $3::date ELSE followup_base_date END,
           followup_due_date = CASE WHEN requires_followup = TRUE AND followup_allowed_days IS NOT NULL
                                    THEN ($3::date + (followup_allowed_days || ' days')::interval)::date
                                    ELSE followup_due_date END,
           followup_status = CASE WHEN requires_followup = TRUE THEN 'pending' ELSE followup_status END,
           followup_reminder_1_sent_at = CASE WHEN requires_followup = TRUE THEN NULL ELSE followup_reminder_1_sent_at END,
           followup_reminder_2_sent_at = CASE WHEN requires_followup = TRUE THEN NULL ELSE followup_reminder_2_sent_at END,
           updated_at = NOW()
       WHERE incident_id = $2
         AND template_type NOT IN ('trainer_appointment', 'trainer_appointment_letter')`,
      [req.user.id, id, dispatchBaseDate]
    );

    const approvedLettersRes = await client.query(
      `SELECT l.*, u_draft.full_name as drafted_by_name
       FROM incident_letters l
       LEFT JOIN users u_draft ON u_draft.id = l.drafted_by
       WHERE l.incident_id = $1
         AND l.template_type NOT IN ('trainer_appointment', 'trainer_appointment_letter')
       ORDER BY l.created_at ASC`,
      [id]
    );
    const approvedLetters = approvedLettersRes.rows;
    const hasFollowupLetters = approvedLetters.some((l) => l.requires_followup === true);

    const nextStatus = (await recalculatePostDispatchIncidentStatus(client, id)) || 'closed';
    const hasRemainingTraining = ['pending_trainer_assignment', 'training_in_progress', 'pending_imc_training_review'].includes(nextStatus);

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
      summary: `Executive Management approved and authorized dispatch of ${approvedLetters.length} formal letter(s). Dispatched to recipients via verified email with QR code.${hasFollowupLetters ? ' Follow-up evidence countdown started.' : ''}`,
      payload: {
        letters: approvedLetters.map(l => ({
          id: l.id,
          recipientName: l.recipient_name,
          recipientEmail: l.recipient_email,
          templateType: l.template_type,
          referenceNumber: l.reference_number,
          subject: l.subject,
          requiresFollowup: Boolean(l.requires_followup),
          followupAllowedDays: l.followup_allowed_days || null,
          followupDueDate: toIsoDateOnly(l.followup_due_date)
        })),
        nextStatus
      }
    });

    let autoCancelledMeetings = [];
    if (nextStatus === 'closed') {
      autoCancelledMeetings = await autoCancelOpenMeetingsForIncident(
        client,
        id,
        req.user,
        'Incident officially closed upon Management letter approval'
      );
    }

    await client.query('COMMIT');

    // ── POST-COMMIT ASYNCHRONOUS NOTIFICATIONS & EMAIL DISPATCH (NON-BLOCKING) ──
    try {
      if (autoCancelledMeetings.length > 0) {
        await notifyCancelledMeetings(
          incident,
          autoCancelledMeetings,
          'Incident officially closed upon Management letter approval',
          req.user.full_name || 'Executive Management'
        ).catch(() => {});
      }

      const incidentUrl = getIncidentUrl(id);
      const approverName = req.user.full_name || 'Executive Management Authority';

      for (const letter of approvedLetters) {
        try {
          const qrCodeDataUrl = letter.qr_code_url || await generateIncidentQrCode(id);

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

          const followupDueDisplay = letter.requires_followup && letter.followup_due_date
            ? formatIsoDateDisplay(letter.followup_due_date)
            : null;
          const followupInfo = letter.requires_followup && followupDueDisplay
            ? {
                allowedDays: letter.followup_allowed_days,
                dueDateDisplay: followupDueDisplay,
                instructions: letter.followup_instructions || null
              }
            : null;

          const emailHtml = buildEmailDispatchNoticeHtml({
            letter,
            incident,
            portalUrl: incidentUrl,
            followupInfo
          });

          const emailAttachments = pdfBuffer ? [
            {
              filename: `${letter.reference_number}.pdf`,
              content: pdfBuffer,
              contentType: 'application/pdf'
            }
          ] : [];

          if (letter.recipient_email) {
            const followupTextNote = followupInfo
              ? `\n\nMANDATORY FOLLOW-UP REQUIRED: Please submit completion evidence in the IMS portal within ${followupInfo.allowedDays} day(s) (Due: ${followupInfo.dueDateDisplay}).${followupInfo.instructions ? ` Action Expected: ${followupInfo.instructions}` : ''}`
              : '';
            sendEmail(letter.recipient_email, {
              subject: `${letter.subject} - Ref: ${letter.reference_number}`,
              html: emailHtml,
              text: `${letter.subject}\n\nRef: ${letter.reference_number}\nDate: ${formatDate(letter.letter_date)}\n\nTo:\n${letter.recipient_name} (${letter.recipient_emp_no || ''})\n${letter.recipient_department} - ${letter.recipient_designation}\n\n${letter.body_text}${followupTextNote}\n\nOfficial signed letter is attached.\nVerify incident at: ${incidentUrl}`,
              attachments: emailAttachments
            }).catch(err => console.error('[Letter Dispatch] Email to employee failed:', err.message));
          }

          // Privacy-safe In-App notification to registered primary recipient when follow-up is required
          if (letter.requires_followup && followupDueDisplay) {
            const recipUserRes = await query(
              `SELECT id FROM users
               WHERE (id::text = $1 OR ($2 <> '' AND LOWER(employee_id) = LOWER($2)))
                 AND is_active = TRUE
               LIMIT 1`,
              [String(letter.employee_id || ''), String(letter.recipient_emp_no || letter.employee_id || '')]
            );
            if (recipUserRes.rows[0]?.id) {
              await createNotification(
                recipUserRes.rows[0].id,
                id,
                `Action Required: Follow-Up Due ${followupDueDisplay}`,
                `A formal directive has been emailed to you for incident ${incident.reference_id}. Please submit your completion outcome and evidence in IMS within ${letter.followup_allowed_days} day(s) (Due: ${followupDueDisplay}).`,
                'letter_followup_assigned'
              ).catch(() => {});
            }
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

      // Notify IMC Convenor ONLY (with System Admin fallback if zero Convenors — F2.2 A, F2.3 A)
      const { recipients: convenors, isFallbackToAdmin } = await getActiveImcConvenorRecipients(query);
      const prefix = isFallbackToAdmin ? '[Fallback: No Active IMC Convenor] ' : '';
      if (nextStatus === 'closed') {
        if (incident.reporter_id) {
          await createNotification(
            incident.reporter_id,
            id,
            'Incident Concluded & Closed',
            `Management has approved formal directives and officially closed incident ${incident.reference_id}.`,
            'incident_closed'
          ).catch(() => {});
        }
        for (const m of convenors) {
          await createNotification(
            m.id,
            id,
            `${prefix}Incident Closed by Management`,
            `Management has approved and dispatched letters for incident ${incident.reference_id}. File is officially closed.`,
            'incident_closed'
          ).catch(() => {});
        }
      } else {
        const activeReason = hasRemainingTraining && hasFollowupLetters
          ? 'Mandatory Training & Letter Follow-Up Evidence'
          : hasRemainingTraining
            ? 'Mandatory Training'
            : 'Letter Follow-Up Evidence';
        for (const m of convenors) {
          await createNotification(
            m.id,
            id,
            `${prefix}Letters Dispatched — Active for ${activeReason}`,
            `Management approved and dispatched ${approvedLetters.length} formal letter(s) for incident ${incident.reference_id}. File remains active for ${activeReason}.`,
            'management_action'
          ).catch(() => {});
        }
      }

      await auditLog(
        req.user.id,
        nextStatus === 'closed' ? 'LETTERS_DISPATCHED_AND_CLOSED' : 'LETTERS_DISPATCHED_TRAINING_ACTIVE',
        id,
        {
          letterCount: approvedLetters.length,
          hasFollowupLetters,
          approver: req.user.full_name,
          nextStatus
        },
        req.ip
      );

      if (req.io) {
        req.io.emit('incident_updated', { id });
      }
    } catch (bgErr) {
      console.warn('[ManagementLetterDecision] Background notifications warning:', bgErr.message);
    }

    const successMsg =
      nextStatus === 'closed'
        ? `Approved ${approvedLetters.length} letter(s). Dispatched to employee(s) and CC recipients. Incident is officially CLOSED.`
        : hasRemainingTraining && hasFollowupLetters
          ? `Approved ${approvedLetters.length} letter(s). Dispatched to employee(s). Incident remains ACTIVE for Mandatory Training and Letter Follow-Up.`
          : hasRemainingTraining
            ? `Approved ${approvedLetters.length} letter(s). Dispatched to employee(s) and CC recipients. Incident remains ACTIVE for Mandatory Training.`
            : `Approved ${approvedLetters.length} letter(s). Dispatched to employee(s). Incident remains ACTIVE awaiting Follow-Up Evidence.`;

    res.json({
      success: true,
      nextStatus,
      message: successMsg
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

// =============================================
// EMPLOYEE SUBMITS FORMAL LETTER FOLLOW-UP EVIDENCE (Strictly Primary Recipient Only — F3.8 C)
// =============================================
exports.submitLetterFollowupEvidence = async (req, res) => {
  const client = await getClient();
  try {
    const { id, letterId } = req.params;
    const responseText = String(req.body.responseText || req.body.response_text || req.body.summary || '').trim();
    const uploadedFiles = Array.isArray(req.files) ? req.files.slice(0, 5) : (req.file ? [req.file] : []);

    if (!responseText) {
      return res.status(400).json({ error: 'Completion outcome / response notes are required.' });
    }
    if (uploadedFiles.length === 0) {
      return res.status(400).json({ error: 'Please upload at least one supporting evidence file (PDF or image).' });
    }

    await client.query('BEGIN');

    const incRes = await client.query('SELECT id, reference_id, status FROM incidents WHERE id = $1', [id]);
    if (!incRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Incident not found.' });
    }
    const incident = incRes.rows[0];
    if (['resolved', 'closed', 'withdrawn', 'locked'].includes(incident.status)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Cannot submit follow-up evidence on a closed or withdrawn incident.' });
    }

    const letterRes = await client.query(
      `SELECT * FROM incident_letters
       WHERE id = $1 AND incident_id = $2
         AND template_type NOT IN ('trainer_appointment', 'trainer_appointment_letter')
       FOR UPDATE`,
      [letterId, id]
    );
    if (!letterRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Follow-up directive not found.' });
    }
    const letter = letterRes.rows[0];

    // Strict F3.8 C: ONLY the assigned primary letter recipient employee may submit evidence (NOT Convenor / Admin)
    if (!isPrimaryLetterRecipient(req.user, letter)) {
      await client.query('ROLLBACK');
      return res.status(403).json({
        error: 'Access denied: Only the assigned employee themselves can submit follow-up evidence for this action.'
      });
    }

    if (!letter.requires_followup || !['approved', 'dispatched'].includes(letter.status)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'This directive does not currently require follow-up evidence submission.' });
    }
    if (letter.followup_status && !['pending', 'rework_requested'].includes(letter.followup_status)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `Follow-up evidence has already been ${letter.followup_status.replace(/_/g, ' ')}.` });
    }

    const insertedAttIds = [];
    for (const file of uploadedFiles) {
      const attRes = await client.query(
        `INSERT INTO attachments (incident_id, uploader_id, stage, original_filename, stored_filename, file_size, mime_type, letter_id)
         VALUES ($1, $2, 'letter_followup_evidence', $3, $4, $5, $6, $7)
         RETURNING id`,
        [id, req.user.id, file.originalname, file.filename || file.key, file.size, file.mimetype, letterId]
      );
      if (attRes.rows[0]?.id) insertedAttIds.push(attRes.rows[0].id);
    }

    await client.query(
      `UPDATE incident_letters
       SET followup_status = 'submitted',
           followup_response_text = $1,
           followup_submitted_at = NOW(),
           followup_submitted_by = $2,
           updated_at = NOW()
       WHERE id = $3`,
      [responseText, req.user.id, letterId]
    );

    const prevStatus = incident.status;
    const nextStatus = (await recalculatePostDispatchIncidentStatus(client, id)) || prevStatus;
    if (nextStatus !== prevStatus) {
      await client.query('UPDATE incidents SET status = $1, updated_at = NOW() WHERE id = $2', [nextStatus, id]);
    }

    const roundNo = await getNextRoundNo(client, id, 'LETTER_FOLLOWUP_SUBMITTED');
    const submittedEvt = await recordEvent(client, {
      incidentId: id,
      eventType: 'LETTER_FOLLOWUP_SUBMITTED',
      actor: req.user,
      roundNo,
      statusBefore: prevStatus,
      statusAfter: nextStatus,
      title: 'Follow-Up Evidence Submitted',
      summary: `${req.user.full_name} submitted follow-up outcome notes and ${insertedAttIds.length} evidence file(s). Awaiting IMC verification.`,
      payload: {
        letterId,
        responseText,
        attachmentsCount: insertedAttIds.length
      }
    });

    if (insertedAttIds.length > 0) {
      await linkAttachmentsToEvent(client, submittedEvt.id, insertedAttIds);
    }

    await client.query('COMMIT');

    // Notify IMC Convenor ONLY (Email + In-App, with System Admin fallback if zero Convenors)
    const { recipients: convenors, isFallbackToAdmin } = await getActiveImcConvenorRecipients(query);
    const prefix = isFallbackToAdmin ? '[Fallback: No Active IMC Convenor] ' : '';
    const portalUrl = getIncidentUrl(id);
    for (const conv of convenors) {
      await createNotification(
        conv.id,
        id,
        `${prefix}Follow-Up Evidence Submitted — ${incident.reference_id}`,
        `${req.user.full_name} submitted follow-up evidence for incident ${incident.reference_id}. Please review and verify or request rework.`,
        'letter_followup_submitted'
      ).catch(() => {});
      if (conv.email) {
        sendEmail(
          conv.email,
          templates.letterFollowupSubmitted(incident, conv, req.user.full_name || 'Assigned Employee', portalUrl)
        ).catch(() => {});
      }
    }

    await auditLog(req.user.id, 'LETTER_FOLLOWUP_SUBMITTED', id, {
      letterId,
      attachmentsCount: insertedAttIds.length
    }, req.ip);

    if (req.io) {
      req.io.emit('incident_updated', { id });
    }

    res.json({
      success: true,
      message: 'Follow-up outcome and evidence submitted successfully. Forwarded to IMC for verification.'
    });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('[POST /incidents/:id/letters/:letterId/followup/submit] error:', error);
    res.status(500).json({ error: error.message || 'Failed to submit follow-up evidence.' });
  } finally {
    client.release();
  }
};

// =============================================
// IMC VERIFIES OR REQUESTS REWORK ON FORMAL LETTER FOLLOW-UP (F3.3 A, F3.9 A)
// =============================================
exports.imcVerifyLetterFollowup = async (req, res) => {
  const client = await getClient();
  try {
    if (!req.user.is_imc_lead && !req.user.is_system_admin) {
      return res.status(403).json({ error: 'Only the IMC Lead / Convenor can verify or request rework on follow-up evidence.' });
    }

    const { id, letterId } = req.params;
    const action = String(req.body.action || '').toUpperCase().trim(); // 'VERIFY' | 'REWORK'
    const reviewNotes = String(req.body.reviewNotes || req.body.notes || '').trim();
    const rawNewDays = req.body.newAllowedDays ?? req.body.new_allowed_days;

    if (!['VERIFY', 'REWORK'].includes(action)) {
      return res.status(400).json({ error: 'Invalid verification action. Expected VERIFY or REWORK.' });
    }
    if (action === 'REWORK' && !reviewNotes) {
      return res.status(400).json({ error: 'Please specify remarks explaining why rework / additional evidence is required.' });
    }

    await client.query('BEGIN');

    const incRes = await client.query('SELECT id, reference_id, status FROM incidents WHERE id = $1', [id]);
    if (!incRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Incident not found.' });
    }
    const incident = incRes.rows[0];

    const letterRes = await client.query(
      `SELECT * FROM incident_letters
       WHERE id = $1 AND incident_id = $2
         AND requires_followup = TRUE
         AND template_type NOT IN ('trainer_appointment', 'trainer_appointment_letter')
       FOR UPDATE`,
      [letterId, id]
    );
    if (!letterRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Follow-up letter not found.' });
    }
    const letter = letterRes.rows[0];
    if (letter.followup_status !== 'submitted') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Follow-up evidence has not been submitted yet or was already processed.' });
    }

    const prevStatus = incident.status;

    if (action === 'REWORK') {
      let updatedAllowedDays = letter.followup_allowed_days;
      let updatedBaseDate = toIsoDateOnly(letter.followup_base_date);
      let updatedDueDate = toIsoDateOnly(letter.followup_due_date);
      let resetReminders = false;

      if (rawNewDays !== undefined && rawNewDays !== null && String(rawNewDays).trim() !== '') {
        const parsedNewDays = parseInt(String(rawNewDays).trim(), 10);
        if (!Number.isInteger(parsedNewDays) || parsedNewDays < 1 || parsedNewDays > 365) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'New Allowed Days must be a whole number between 1 and 365.' });
        }
        updatedBaseDate = getIstDateString();
        updatedAllowedDays = parsedNewDays;
        updatedDueDate = addDaysToIsoDate(updatedBaseDate, parsedNewDays);
        resetReminders = true;
      }

      await client.query(
        `UPDATE incident_letters
         SET followup_status = 'rework_requested',
             followup_rework_notes = $1,
             followup_allowed_days = COALESCE($2, followup_allowed_days),
             followup_base_date = COALESCE($3::date, followup_base_date),
             followup_due_date = COALESCE($4::date, followup_due_date),
             followup_reminder_1_sent_at = CASE WHEN $5::boolean THEN NULL ELSE followup_reminder_1_sent_at END,
             followup_reminder_2_sent_at = CASE WHEN $5::boolean THEN NULL ELSE followup_reminder_2_sent_at END,
             updated_at = NOW()
         WHERE id = $6`,
        [reviewNotes, updatedAllowedDays, updatedBaseDate, updatedDueDate, resetReminders, letterId]
      );

      const nextStatus = (await recalculatePostDispatchIncidentStatus(client, id)) || 'pending_letter_followup';
      if (nextStatus !== prevStatus) {
        await client.query('UPDATE incidents SET status = $1, updated_at = NOW() WHERE id = $2', [nextStatus, id]);
      }

      const newDueDisplay = updatedDueDate ? formatIsoDateDisplay(updatedDueDate) : null;
      const roundNo = await getNextRoundNo(client, id, 'LETTER_FOLLOWUP_REWORK_REQUESTED');
      await recordEvent(client, {
        incidentId: id,
        eventType: 'LETTER_FOLLOWUP_REWORK_REQUESTED',
        actor: req.user,
        roundNo,
        statusBefore: prevStatus,
        statusAfter: nextStatus,
        title: `Follow-Up Rework Requested by IMC (Round ${roundNo})`,
        summary: `IMC requested additional evidence / rework for ${letter.recipient_name}. Remarks: "${reviewNotes}"${resetReminders && newDueDisplay ? ` Revised due date: ${newDueDisplay} (${updatedAllowedDays} day(s)).` : ''}`,
        payload: {
          letterId,
          recipientName: letter.recipient_name,
          reviewNotes,
          ...(resetReminders ? { newAllowedDays: updatedAllowedDays, newDueDate: updatedDueDate } : {})
        }
      });

      await client.query('COMMIT');

      // Notify assigned employee (Email + In-App, strictly privacy-safe)
      const recipUserRes = await query(
        `SELECT id, email, full_name FROM users
         WHERE (id::text = $1 OR ($2 <> '' AND LOWER(employee_id) = LOWER($2)))
           AND is_active = TRUE
         LIMIT 1`,
        [String(letter.employee_id || ''), String(letter.recipient_emp_no || letter.employee_id || '')]
      );
      const recipUser = recipUserRes.rows[0];
      if (recipUser?.id) {
        await createNotification(
          recipUser.id,
          id,
          `Rework Requested on Follow-Up — ${incident.reference_id}`,
          `IMC requested additional follow-up evidence for incident ${incident.reference_id}: "${reviewNotes}".${resetReminders && newDueDisplay ? ` Revised due date: ${newDueDisplay}.` : ''}`,
          'letter_followup_assigned'
        ).catch(() => {});
      }
      const targetEmail = letter.recipient_email || recipUser?.email;
      if (targetEmail) {
        sendEmail(
          targetEmail,
          templates.followupReworkRequested({
            recipientName: letter.recipient_name || recipUser?.full_name || 'Staff Member',
            referenceId: incident.reference_id,
            itemLabel: 'Formal Directive Follow-Up',
            reworkNotes: reviewNotes,
            newDueDateDisplay: newDueDisplay,
            portalUrl: getIncidentUrl(id)
          })
        ).catch(() => {});
      }

      await auditLog(req.user.id, 'LETTER_FOLLOWUP_REWORK_REQUESTED', id, {
        letterId,
        reviewNotes,
        newAllowedDays: resetReminders ? updatedAllowedDays : undefined
      }, req.ip);

      if (req.io) {
        req.io.emit('incident_updated', { id });
      }

      return res.json({ success: true, message: 'Follow-up returned to employee for rework.' });
    }

    // ACTION === 'VERIFY'
    const finalNotes = reviewNotes || 'Follow-up evidence verified and endorsed by IMC.';
    await client.query(
      `UPDATE incident_letters
       SET followup_status = 'verified_by_imc',
           followup_rework_notes = $1,
           followup_verified_by = $2,
           followup_verified_at = NOW(),
           updated_at = NOW()
       WHERE id = $3`,
      [finalNotes, req.user.id, letterId]
    );

    const nextStatus = (await recalculatePostDispatchIncidentStatus(client, id)) || prevStatus;
    if (nextStatus !== prevStatus) {
      await client.query('UPDATE incidents SET status = $1, updated_at = NOW() WHERE id = $2', [nextStatus, id]);
    }

    const readyForMgmt = nextStatus === 'with_head_management';
    await recordEvent(client, {
      incidentId: id,
      eventType: 'LETTER_FOLLOWUP_VERIFIED',
      actor: req.user,
      statusBefore: prevStatus,
      statusAfter: nextStatus,
      title: readyForMgmt
        ? 'Follow-Up Evidence Verified & Forwarded to Management'
        : 'Follow-Up Evidence Verified by IMC',
      summary: readyForMgmt
        ? `IMC verified follow-up evidence for ${letter.recipient_name}. All required follow-ups are verified and forwarded to Executive Management for final closure.`
        : `IMC verified follow-up evidence for ${letter.recipient_name}. Other follow-up or training items remain pending on this incident.`,
      payload: {
        letterId,
        recipientName: letter.recipient_name,
        reviewNotes: finalNotes,
        nextStatus
      }
    });

    await client.query('COMMIT');

    if (readyForMgmt) {
      const mgmtUsers = await query(
        "SELECT id, email, full_name FROM users WHERE (role = 'head_management' OR is_management_member = TRUE) AND is_active = TRUE"
      );
      for (const mgmt of mgmtUsers.rows) {
        await createNotification(
          mgmt.id,
          id,
          'Follow-Up Verified — Ready for Final Closure',
          `All required follow-up evidence for incident ${incident.reference_id} has been verified by IMC. Please perform final review and close the incident.`,
          'management_action'
        ).catch(() => {});
      }
    }

    await auditLog(req.user.id, 'LETTER_FOLLOWUP_VERIFIED', id, {
      letterId,
      recipientName: letter.recipient_name,
      nextStatus
    }, req.ip);

    if (req.io) {
      req.io.emit('incident_updated', { id });
    }

    res.json({
      success: true,
      nextStatus,
      message: readyForMgmt
        ? 'Follow-up verified by IMC and forwarded to Executive Management for final closure.'
        : 'Follow-up verified by IMC. Incident remains open until all remaining follow-up / training actions are verified.'
    });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('[POST /incidents/:id/letters/:letterId/followup/verify] error:', error);
    res.status(500).json({ error: error.message || 'Failed to verify letter follow-up.' });
  } finally {
    client.release();
  }
};

// =============================================
// MODIFY / EXTEND FORMAL LETTER FOLLOW-UP DAYS (Strictly IMC Lead / Convenor Only — F3.7 A)
// =============================================
exports.modifyLetterFollowupDeadline = async (req, res) => {
  const client = await getClient();
  try {
    if (!isStrictImcConvenor(req.user)) {
      return res.status(403).json({
        error: 'Only the IMC Lead / Convenor can modify the allowed days limit.'
      });
    }

    const { id, letterId } = req.params;
    const rawDays = req.body.allowedDays ?? req.body.allowed_days;
    const parsedDays = parseInt(String(rawDays ?? '').trim(), 10);
    const reason = String(req.body.reason || '').trim();

    if (!Number.isInteger(parsedDays) || parsedDays < 1 || parsedDays > 365) {
      return res.status(400).json({ error: 'Allowed days must be a whole number between 1 and 365.' });
    }
    if (!reason) {
      return res.status(400).json({ error: 'A reason is required to modify the allowed days limit.' });
    }

    await client.query('BEGIN');

    const incRes = await client.query('SELECT id, reference_id, status FROM incidents WHERE id = $1', [id]);
    if (!incRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Incident not found.' });
    }
    const incident = incRes.rows[0];
    if (['resolved', 'closed', 'withdrawn', 'locked'].includes(incident.status)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Cannot modify deadlines on a closed or withdrawn incident.' });
    }

    const letterRes = await client.query(
      `SELECT * FROM incident_letters
       WHERE id = $1 AND incident_id = $2
         AND requires_followup = TRUE
         AND status IN ('approved', 'dispatched')
         AND template_type NOT IN ('trainer_appointment', 'trainer_appointment_letter')
       FOR UPDATE`,
      [letterId, id]
    );
    if (!letterRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Active follow-up directive not found.' });
    }
    const letter = letterRes.rows[0];
    if (!['pending', 'rework_requested'].includes(letter.followup_status || 'pending')) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        error: 'Deadline can only be modified while follow-up submission is pending or rework is requested.'
      });
    }

    const todayIst = getIstDateString();
    const baseDate = toIsoDateOnly(letter.followup_base_date || letter.dispatched_at || letter.approved_at) || todayIst;
    const oldDueDate = toIsoDateOnly(letter.followup_due_date);
    const newDueDate = addDaysToIsoDate(baseDate, parsedDays);

    if (newDueDate < todayIst) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        error: `New due date (${formatIsoDateDisplay(newDueDate)}) cannot be in the past. Please enter a higher number of allowed days.`
      });
    }

    const isExtendedIntoFuture = Boolean(!oldDueDate || newDueDate > oldDueDate);

    const updatedRes = await client.query(
      `UPDATE incident_letters
       SET followup_allowed_days = $1,
           followup_base_date = $2::date,
           followup_due_date = $3::date,
           followup_deadline_modified_count = COALESCE(followup_deadline_modified_count, 0) + 1,
           followup_last_deadline_reason = $4,
           followup_reminder_1_sent_at = CASE WHEN $5::boolean THEN NULL ELSE followup_reminder_1_sent_at END,
           followup_reminder_2_sent_at = CASE WHEN $5::boolean THEN NULL ELSE followup_reminder_2_sent_at END,
           updated_at = NOW()
       WHERE id = $6
       RETURNING *`,
      [parsedDays, baseDate, newDueDate, reason, isExtendedIntoFuture, letterId]
    );

    const oldDueDisplay = oldDueDate ? formatIsoDateDisplay(oldDueDate) : 'Not set';
    const newDueDisplay = formatIsoDateDisplay(newDueDate);

    await recordEvent(client, {
      incidentId: id,
      eventType: 'FOLLOWUP_DEADLINE_MODIFIED',
      actor: req.user,
      title: 'Follow-Up Deadline Modified by IMC Convenor',
      summary: `IMC Convenor updated follow-up time limit for ${letter.recipient_name} from ${letter.followup_allowed_days || '—'} day(s) (Due: ${oldDueDisplay}) to ${parsedDays} day(s) (Due: ${newDueDisplay}). Reason: "${reason}"`,
      payload: {
        targetType: 'letter_followup',
        letterId,
        recipientName: letter.recipient_name,
        oldAllowedDays: letter.followup_allowed_days,
        newAllowedDays: parsedDays,
        oldDueDate,
        newDueDate,
        reason,
        remindersReset: isExtendedIntoFuture
      }
    });

    await client.query('COMMIT');

    // Notify assigned employee (Email + In-App, privacy-safe)
    const recipUserRes = await query(
      `SELECT id, email, full_name FROM users
       WHERE (id::text = $1 OR ($2 <> '' AND LOWER(employee_id) = LOWER($2)))
         AND is_active = TRUE
       LIMIT 1`,
      [String(letter.employee_id || ''), String(letter.recipient_emp_no || letter.employee_id || '')]
    );
    const recipUser = recipUserRes.rows[0];
    if (recipUser?.id) {
      await createNotification(
        recipUser.id,
        id,
        `Follow-Up Deadline Updated — ${incident.reference_id}`,
        `IMC Convenor updated your follow-up submission deadline for incident ${incident.reference_id} to ${newDueDisplay} (${parsedDays} day(s)). Reason: "${reason}".`,
        'letter_followup_assigned'
      ).catch(() => {});
    }
    const targetEmail = letter.recipient_email || recipUser?.email;
    if (targetEmail) {
      sendEmail(
        targetEmail,
        templates.followupDeadlineUpdated({
          recipientName: letter.recipient_name || recipUser?.full_name || 'Staff Member',
          referenceId: incident.reference_id,
          itemLabel: 'Formal Directive Follow-Up',
          oldDueDateDisplay: oldDueDisplay,
          newDueDateDisplay: newDueDisplay,
          newAllowedDays: parsedDays,
          reason,
          updatedByName: req.user.full_name || 'IMC Convenor',
          portalUrl: getIncidentUrl(id)
        })
      ).catch(() => {});
    }

    await auditLog(req.user.id, 'LETTER_FOLLOWUP_DEADLINE_MODIFIED', id, {
      letterId,
      oldAllowedDays: letter.followup_allowed_days,
      newAllowedDays: parsedDays,
      oldDueDate,
      newDueDate,
      reason,
      remindersReset: isExtendedIntoFuture
    }, req.ip);

    if (req.io) {
      req.io.emit('incident_updated', { id });
    }

    res.json({
      success: true,
      message: `Follow-up deadline updated to ${newDueDisplay} (${parsedDays} day(s)).`,
      letter: updatedRes.rows[0]
    });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('[PUT /incidents/:id/letters/:letterId/followup/deadline] error:', error);
    res.status(500).json({ error: error.message || 'Failed to modify follow-up deadline.' });
  } finally {
    client.release();
  }
};

// =============================================
// MANAGEMENT FINAL SIGN-OFF & OFFICIAL CLOSURE POST-FOLLOW-UP (F3.3 A)
// =============================================
exports.managementCloseLetterFollowups = async (req, res) => {
  const client = await getClient();
  try {
    await client.query('BEGIN');
    const { id } = req.params;
    const closureNotes = String(req.body.closureNotes || '').trim() || null;

    const incRes = await client.query('SELECT * FROM incidents WHERE id = $1 FOR UPDATE', [id]);
    if (!incRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Incident not found.' });
    }
    const incident = incRes.rows[0];

    if (incident.status !== 'with_head_management') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Incident is not currently awaiting final Management closure.' });
    }

    // Verify all follow-up letters are verified_by_imc (or already closed)
    const unverifiedLettersRes = await client.query(
      `SELECT COUNT(*) FROM incident_letters
       WHERE incident_id = $1
         AND requires_followup = TRUE
         AND status IN ('approved', 'dispatched')
         AND template_type NOT IN ('trainer_appointment', 'trainer_appointment_letter')
         AND COALESCE(followup_status, 'pending') NOT IN ('verified_by_imc', 'closed')`,
      [id]
    );
    if (parseInt(unverifiedLettersRes.rows[0]?.count || '0', 10) > 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Cannot close incident: one or more follow-up letters are not yet verified by IMC.' });
    }

    // Verify training (if required) is also IMC-verified
    const pendingTrainingRes = await client.query(
      `SELECT COUNT(*) FROM incident_trainers
       WHERE incident_id = $1 AND status NOT IN ('verified', 'verified_by_imc', 'closed')`,
      [id]
    );
    if (parseInt(pendingTrainingRes.rows[0]?.count || '0', 10) > 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Cannot close incident: mandatory training has not yet been verified by IMC.' });
    }

    await client.query(
      `UPDATE incident_letters
       SET followup_status = 'closed', updated_at = NOW()
       WHERE incident_id = $1 AND requires_followup = TRUE AND followup_status = 'verified_by_imc'`,
      [id]
    );

    await client.query(
      `UPDATE incident_trainers
       SET status = 'closed', updated_at = NOW()
       WHERE incident_id = $1 AND status IN ('verified', 'verified_by_imc')`,
      [id]
    );

    if (incident.needs_training) {
      await client.query(
        `UPDATE incident_responsible_employees
         SET training_completed = TRUE, training_verified_by = $1, training_verified_at = NOW()
         WHERE incident_id = $2 AND needs_training = TRUE`,
        [req.user.id, id]
      );
    }

    await client.query(
      `UPDATE incidents
       SET status = 'closed',
           management_notes = COALESCE($1, management_notes),
           resolved_at = NOW(),
           updated_at = NOW()
       WHERE id = $2`,
      [closureNotes ? `Follow-up confirmed and closed: ${closureNotes}` : null, id]
    );

    await recordEvent(client, {
      incidentId: id,
      eventType: 'MGMT_FOLLOWUP_CLOSED',
      actor: req.user,
      statusBefore: 'with_head_management',
      statusAfter: 'closed',
      title: 'Incident Closed by Management Post-Follow-Up',
      summary: `Executive Management confirmed verified follow-up completion and officially closed the incident.${closureNotes ? ` Notes: "${closureNotes}"` : ''}`,
      payload: { closureNotes }
    });

    const autoCancelledMeetings = await autoCancelOpenMeetingsForIncident(
      client,
      id,
      req.user,
      'Incident officially closed by Executive Management'
    );

    await client.query('COMMIT');

    if (autoCancelledMeetings.length > 0) {
      await notifyCancelledMeetings(
        incident,
        autoCancelledMeetings,
        'Incident officially closed by Executive Management',
        req.user.full_name || 'Executive Management'
      ).catch(() => {});
    }

    if (incident.reporter_id) {
      await createNotification(
        incident.reporter_id,
        id,
        'Incident Concluded & Closed',
        `All mandated follow-up actions were completed and verified. Incident ${incident.reference_id} is officially closed.`,
        'incident_closed'
      ).catch(() => {});
    }

    const { recipients: convenors, isFallbackToAdmin } = await getActiveImcConvenorRecipients(query);
    const prefix = isFallbackToAdmin ? '[Fallback: No Active IMC Convenor] ' : '';
    for (const m of convenors) {
      await createNotification(
        m.id,
        id,
        `${prefix}Incident Closed by Management`,
        `Management confirmed follow-up completion and officially closed incident ${incident.reference_id}.`,
        'incident_closed'
      ).catch(() => {});
    }

    await auditLog(req.user.id, 'MANAGEMENT_FOLLOWUP_CLOSED', id, { closureNotes }, req.ip);

    if (req.io) {
      req.io.emit('incident_updated', { id });
    }

    res.json({
      success: true,
      message: 'Management has confirmed follow-up completion. Incident is officially CLOSED.'
    });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('[POST /incidents/:id/letters/followup/management-close] error:', error);
    res.status(500).json({ error: error.message || 'Failed to close incident.' });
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

        ${letter.salutation && String(letter.salutation).trim() ? `
        <div style="font-weight: 600; margin-bottom: 12px; color: #334155;">
          ${letter.salutation}
        </div>
        ` : ''}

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
