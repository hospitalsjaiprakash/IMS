import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  FileText, Send, CheckCircle, Clock, Trash2, Edit3, Printer,
  Eye, AlertTriangle, ShieldCheck, Mail, Plus, Users,
  CalendarClock, UserCheck, RefreshCw, Paperclip, Download, CheckCircle2
} from 'lucide-react';
import { Modal, Spinner, Alert, ConfirmDialog } from '../ui';
import { lettersApi, attachmentsApi } from '../../api';
import { addDaysToIsoDate, diffIsoDaysFromTodayIst, formatDate, getApiErrorMessage, getTodayIstIsoDate } from '../../utils/helpers';
import HospitalLetterhead from './HospitalLetterhead';
import ModifyDeadlineModal from './ModifyDeadlineModal';
import toast from 'react-hot-toast';

export default function LettersCard({
  incident,
  letters = [],
  responsibleEmployees = [],
  user,
  onOpenDraftModal,
  onDraftForEmployee,
  onEditDraft,
  onRefetch,
}) {
  const queryClient = useQueryClient();
  const [selectedViewLetter, setSelectedViewLetter] = useState(null);
  const [isSubmittingToMgmt, setIsSubmittingToMgmt] = useState(false);
  const [isMgmtDeciding, setIsMgmtDeciding] = useState(false);
  const [mgmtRejectModal, setMgmtRejectModal] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [loadingPdfId, setLoadingPdfId] = useState(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState(null);
  const [approveConfirmOpen, setApproveConfirmOpen] = useState(false);

  // Follow-up review, rework, deadline modification & Management post-followup closure states
  const [modifyDeadlineLetter, setModifyDeadlineLetter] = useState(null);
  const [isModifyingDeadline, setIsModifyingDeadline] = useState(false);
  const [verifyFollowupLetter, setVerifyFollowupLetter] = useState(null);
  const [verifyFollowupNotes, setVerifyFollowupNotes] = useState('');
  const [reworkFollowupLetter, setReworkFollowupLetter] = useState(null);
  const [reworkFollowupNotes, setReworkFollowupNotes] = useState('');
  const [reworkNewDays, setReworkNewDays] = useState('');
  const [isVerifyingFollowup, setIsVerifyingFollowup] = useState(false);
  const [closeFollowupConfirmOpen, setCloseFollowupConfirmOpen] = useState(false);
  const [isClosingFollowup, setIsClosingFollowup] = useState(false);

  const handleLetterPdf = async (letter, mode = 'view') => {
    if (!letter?.id || !incident?.id) return;
    setLoadingPdfId(letter.id);

    let previewWin = null;
    if (mode === 'view') {
      previewWin = window.open('', '_blank');
      if (previewWin) {
        try {
          previewWin.opener = null;
        } catch {
          // ignore
        }
      }
    }

    try {
      const response = await lettersApi.downloadPdf(incident.id, letter.id);
      const blob = new Blob([response.data], { type: 'application/pdf' });
      const blobUrl = URL.createObjectURL(blob);
      const safeName = `${(letter.reference_number || letter.ref_number || 'letter').replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`;

      if (mode === 'download' || !previewWin || previewWin.closed) {
        const link = document.createElement('a');
        link.href = blobUrl;
        link.download = safeName;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 2000);
      } else {
        previewWin.location.href = blobUrl;
        setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
      }
    } catch (err) {
      if (previewWin && !previewWin.closed) {
        previewWin.close();
      }
      let message = 'Failed to load official PDF.';
      if (err.response?.data instanceof Blob) {
        try {
          const text = await err.response.data.text();
          const parsed = JSON.parse(text);
          if (parsed?.error) message = parsed.error;
        } catch {
          // keep fallback
        }
      } else {
        message = getApiErrorMessage(err, message);
      }
      toast.error(message);
    } finally {
      setLoadingPdfId(null);
    }
  };

  const isPrivileged = ['system_admin', 'imc', 'head_management'].includes(user?.role);
  const isStrictConvenor = Boolean(user?.role === 'imc' && (user?.is_imc_lead || user?.isImcLead));
  const isImcLead = Boolean(isStrictConvenor || user?.role === 'system_admin');
  const isMgmtUser = Boolean(
    user?.role === 'head_management' ||
    user?.role === 'system_admin'
  );

  // Portal letters are strictly viewable by active Admin, IMC, and Management roles only
  if (!isPrivileged) {
    return null;
  }

  const employeeLetters = (letters || []).filter(
    l =>
      !['trainer_appointment', 'trainer_appointment_letter'].includes(l.template_type) &&
      !['trainer_appointment', 'trainer_appointment_letter'].includes(l.letter_type)
  );

  const isPendingLetterGeneration = incident?.status === 'pending_letter_generation';
  const isPendingMgmtApproval = incident?.status === 'pending_management_letter_approval';
  const hasTrainingRequirement = Boolean(incident?.needs_training);
  const followupLetters = employeeLetters.filter((l) => Boolean(l.requires_followup));
  const hasFollowupLetters = followupLetters.length > 0;
  const allFollowupLettersVerified =
    hasFollowupLetters &&
    followupLetters.every((l) => ['verified_by_imc', 'closed'].includes(l.followup_status));
  const canMgmtCloseFollowups = Boolean(
    isMgmtUser &&
    incident?.status === 'with_head_management' &&
    allFollowupLettersVerified &&
    followupLetters.some((l) => l.followup_status === 'verified_by_imc')
  );

  const employeeLetterCounts = employeeLetters.reduce((acc, l) => {
    const key = l.employee_id || l.recipient_name || 'unknown';
    acc[key] = (acc[key] || 0) + 1;
    return acc;
  }, {});

  const uniqueEmployeesCount = Object.keys(employeeLetterCounts).length;

  const invalidateLetterRelatedQueries = () => {
    queryClient.invalidateQueries({ queryKey: ['incident', String(incident?.id)] });
    queryClient.invalidateQueries({ queryKey: ['incidents'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] });
  };

  const executeDeleteDraft = async (letterId) => {
    try {
      await lettersApi.deleteDraft(incident.id, letterId);
      toast.success('Draft deleted.');
      invalidateLetterRelatedQueries();
      if (onRefetch) onRefetch();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Failed to delete draft.'));
    }
  };

  const handleSubmitToManagement = async () => {
    if (employeeLetters.length === 0) {
      toast.error('Please draft at least one letter before submitting to Management.');
      return;
    }
    setIsSubmittingToMgmt(true);
    try {
      await lettersApi.submitToManagement(incident.id);
      toast.success('Letter(s) submitted to Executive Management for approval.');
      invalidateLetterRelatedQueries();
      if (onRefetch) onRefetch();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Failed to submit letters.'));
    } finally {
      setIsSubmittingToMgmt(false);
    }
  };

  const executeManagementApproval = async () => {
    setIsMgmtDeciding(true);
    try {
      const res = await lettersApi.managementDecision(incident.id, {
        action: 'APPROVE',
        decision: 'approve',
      });
      toast.success(res.data?.message || 'Letters approved and dispatched successfully.');
      invalidateLetterRelatedQueries();
      if (onRefetch) onRefetch();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Failed to approve letters.'));
    } finally {
      setIsMgmtDeciding(false);
    }
  };

  const handleManagementRejection = async () => {
    if (!rejectReason.trim()) {
      toast.error('Please specify reasons/instructions for letter revision.');
      return;
    }
    setIsMgmtDeciding(true);
    try {
      await lettersApi.managementDecision(incident.id, {
        action: 'REJECT_REVISION',
        decision: 'reject',
        revisionNotes: rejectReason,
        notes: rejectReason,
      });
      toast.success('Letters returned to IMC for revision.');
      setMgmtRejectModal(false);
      setRejectReason('');
      invalidateLetterRelatedQueries();
      if (onRefetch) onRefetch();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Failed to return letters.'));
    } finally {
      setIsMgmtDeciding(false);
    }
  };

  const handleModifyFollowupDeadline = async ({ allowedDays, reason }) => {
    if (!modifyDeadlineLetter) return;
    setIsModifyingDeadline(true);
    try {
      const res = await lettersApi.modifyFollowupDeadline(incident.id, modifyDeadlineLetter.id, {
        allowedDays,
        reason,
      });
      toast.success(res.data?.message || 'Follow-up deadline updated.');
      setModifyDeadlineLetter(null);
      invalidateLetterRelatedQueries();
      if (onRefetch) onRefetch();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Failed to modify follow-up deadline.'));
    } finally {
      setIsModifyingDeadline(false);
    }
  };

  const handleVerifyFollowup = async () => {
    if (!verifyFollowupLetter) return;
    setIsVerifyingFollowup(true);
    try {
      const res = await lettersApi.imcVerifyFollowup(incident.id, verifyFollowupLetter.id, {
        action: 'VERIFY',
        reviewNotes: verifyFollowupNotes.trim() || 'Follow-up evidence verified and endorsed by IMC.',
      });
      toast.success(res.data?.message || 'Follow-up evidence verified.');
      setVerifyFollowupLetter(null);
      setVerifyFollowupNotes('');
      invalidateLetterRelatedQueries();
      if (onRefetch) onRefetch();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Failed to verify follow-up evidence.'));
    } finally {
      setIsVerifyingFollowup(false);
    }
  };

  const handleReworkFollowup = async () => {
    if (!reworkFollowupLetter) return;
    if (!reworkFollowupNotes.trim()) {
      toast.error('Please specify rework remarks.');
      return;
    }
    setIsVerifyingFollowup(true);
    try {
      const res = await lettersApi.imcVerifyFollowup(incident.id, reworkFollowupLetter.id, {
        action: 'REWORK',
        reviewNotes: reworkFollowupNotes.trim(),
        newAllowedDays: reworkNewDays.trim() ? Number(reworkNewDays.trim()) : undefined,
      });
      toast.success(res.data?.message || 'Returned to employee for rework.');
      setReworkFollowupLetter(null);
      setReworkFollowupNotes('');
      setReworkNewDays('');
      invalidateLetterRelatedQueries();
      if (onRefetch) onRefetch();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Failed to request rework.'));
    } finally {
      setIsVerifyingFollowup(false);
    }
  };

  const handleMgmtCloseFollowups = async () => {
    setIsClosingFollowup(true);
    try {
      const res = await lettersApi.managementCloseFollowups(incident.id, {});
      toast.success(res.data?.message || 'Incident officially closed.');
      invalidateLetterRelatedQueries();
      if (onRefetch) onRefetch();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Failed to close incident.'));
    } finally {
      setIsClosingFollowup(false);
    }
  };

  const handleDownloadEvidence = async (attId) => {
    try {
      const res = await attachmentsApi.getDownloadUrl(attId);
      if (res.data?.url) window.open(res.data.url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Failed to download follow-up evidence.'));
    }
  };

  const getTemplateTypeBadge = (letter) => {
    const type = typeof letter === 'string' ? letter : (letter?.template_type || letter?.letter_type || '');
    const customLabel = typeof letter === 'object'
      ? (letter?.template_name || letter?.template_name_snapshot || '')
      : '';
    const t = String(type || '').toLowerCase().trim();

    // Newly drafted manual letters do not display a template-type badge
    if (!t || t === 'manual_letter' || (t === 'custom_letter' && !customLabel)) {
      return null;
    }

    const fallbackLabel = customLabel || t
      .replace(/[_-]+/g, ' ')
      .replace(/\b\w/g, (ch) => ch.toUpperCase())
      .trim();

    if (t.includes('penalty') || t.includes('termination')) {
      return <span className="inline-flex items-center gap-1 text-[10px] font-bold text-rose-700 bg-rose-50 border border-rose-200 px-2 py-0.5 rounded">{customLabel || (t.includes('penalty') ? 'Warning & Financial Penalty' : fallbackLabel)}</span>;
    }
    if (t.includes('warning') || t.includes('suspension') || t.includes('demotion')) {
      return <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded">{customLabel || (t.includes('warning') ? 'Warning Letter' : fallbackLabel)}</span>;
    }
    if (t.includes('disciplinary')) {
      return <span className="inline-flex items-center gap-1 text-[10px] font-bold text-purple-700 bg-purple-50 border border-purple-200 px-2 py-0.5 rounded">{fallbackLabel}</span>;
    }
    if (t.includes('training')) {
      return <span className="inline-flex items-center gap-1 text-[10px] font-bold text-blue-700 bg-blue-50 border border-blue-200 px-2 py-0.5 rounded">{customLabel || 'Mandatory Training Directive'}</span>;
    }
    if (t.includes('advisory')) {
      return <span className="inline-flex items-center gap-1 text-[10px] font-bold text-sky-700 bg-sky-50 border border-sky-200 px-2 py-0.5 rounded">{customLabel || 'Advisory Letter'}</span>;
    }
    if (t.includes('suggestion') || t.includes('transfer')) {
      return <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded">{customLabel || (t.includes('suggestion') ? 'Suggestion Letter' : fallbackLabel)}</span>;
    }
    return <span className="inline-flex items-center gap-1 text-[10px] font-bold text-slate-700 bg-slate-50 border border-slate-200 px-2 py-0.5 rounded">{fallbackLabel}</span>;
  };

  if (!employeeLetters.length && !isPendingLetterGeneration && !isPendingMgmtApproval) {
    return null;
  }

  const revisionNotes = employeeLetters.find(l => l.revision_notes)?.revision_notes;
  const staffList = responsibleEmployees.length > 0 ? responsibleEmployees : (incident?.responsible_employees || []);

  const getCleanEmpNo = (l) =>
    [l.employee_code, l.recipient_emp_no, l.emp_id, l.employee_id].find(
      val => val && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(val).trim())
    );

  return (
    <>
      <div id="formal-letters-card" className="card p-5 border border-indigo-200 bg-white shadow-sm space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-indigo-100 flex items-center justify-center text-indigo-700">
              <FileText size={18} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-bold text-slate-800">Formal Disciplinary &amp; Advisory Letters</h2>
                {employeeLetters.length > 0 && (
                  <span className="text-[11px] font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded-full">
                    {employeeLetters.length} Letter{employeeLetters.length === 1 ? '' : 's'} ({uniqueEmployeesCount} Staff)
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-500">
                Official disciplinary, penalty, advisory, and recommendation notices with scannable IMS QR codes
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {isPendingLetterGeneration && isImcLead && staffList.length === 0 && (
              <button
                type="button"
                onClick={onOpenDraftModal}
                className="btn-primary btn-sm text-xs flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 shadow-sm"
              >
                <Plus size={14} />
                {employeeLetters.length > 0 ? 'Draft Another Letter' : 'Draft Letter'}
              </button>
            )}
          </div>
        </div>

        {isPendingLetterGeneration && revisionNotes && (
          <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-900 space-y-1">
            <div className="font-bold flex items-center gap-1.5 text-rose-800">
              <AlertTriangle size={14} className="text-rose-600" />
              Management Requested Revision on Letter(s):
            </div>
            <p className="text-rose-700 italic bg-white p-2 rounded border border-rose-100">
              &ldquo;{revisionNotes}&rdquo;
            </p>
          </div>
        )}

        {isPendingLetterGeneration && (
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-3.5 text-xs text-amber-900 flex items-start justify-between gap-3 flex-wrap">
            <div className="space-y-1 max-w-xl">
              <p className="font-bold flex items-center gap-1.5 text-amber-800">
                <Clock size={14} className="text-amber-600" /> Disciplinary Letter Drafting in Progress (IMC Convenor)
              </p>
              <p className="text-amber-700 text-[11px] leading-relaxed">
                Management has ordered formal disciplinary/advisory outcomes. Draft notices for involved staff and forward them together to Management for approval.
                {hasTrainingRequirement && (
                  <span className="block mt-1 font-semibold text-indigo-800">
                    Note: Mandatory training is handled concurrently via Trainer Appointment in the Training card below.
                  </span>
                )}
              </p>
            </div>

            {isImcLead && employeeLetters.length > 0 && (
              <button
                type="button"
                onClick={handleSubmitToManagement}
                disabled={isSubmittingToMgmt}
                className="btn-primary btn-sm text-xs bg-indigo-600 hover:bg-indigo-700 flex items-center gap-1.5 whitespace-nowrap shadow-sm ml-auto"
              >
                {isSubmittingToMgmt ? <Spinner size={12} className="text-white" /> : <Send size={12} />}
                Submit {employeeLetters.length} Letter{employeeLetters.length === 1 ? '' : 's'} to Management
              </button>
            )}
          </div>
        )}

        {isPendingMgmtApproval && (
          <div className="bg-indigo-50 border border-indigo-200 rounded-xl p-4 text-xs text-indigo-900 space-y-3">
            <div>
              <p className="font-bold flex items-center gap-1.5 text-indigo-800 text-sm">
                <ShieldCheck size={16} className="text-indigo-600" /> Awaiting Management Approval &amp; Dispatch
              </p>
              <p className="text-indigo-700 text-[11px] mt-0.5 leading-relaxed">
                The IMC Convenor has finalized <strong>{employeeLetters.length} formal letter(s)</strong> across {uniqueEmployeesCount} employee(s). Upon Management approval, official letters with verified IMS QR codes will be dispatched via email.
                {hasTrainingRequirement && (
                  <span className="block mt-1 text-blue-800 font-semibold">
                    Since training is also mandated, this incident will remain active for the Mandatory Training stage after letter dispatch.
                  </span>
                )}
                {hasFollowupLetters && (
                  <span className="block mt-1 text-amber-800 font-semibold">
                    {followupLetters.length} letter(s) require employee follow-up evidence — this incident will stay open until all follow-ups are submitted and verified.
                  </span>
                )}
              </p>
            </div>

            {isMgmtUser && (
              <div className="flex items-center gap-2 pt-2 border-t border-indigo-100 flex-wrap">
                <button
                  type="button"
                  onClick={() => setApproveConfirmOpen(true)}
                  disabled={isMgmtDeciding}
                  className="btn-primary btn-sm text-xs bg-emerald-600 hover:bg-emerald-700 border-emerald-600 flex items-center gap-1.5 shadow-sm"
                >
                  {isMgmtDeciding ? <Spinner size={12} className="text-white" /> : <Mail size={13} />}
                  Approve &amp; Dispatch {employeeLetters.length > 1 ? `All ${employeeLetters.length} Letters` : 'Letter'} via Email (
                  {hasTrainingRequirement || hasFollowupLetters
                    ? [hasFollowupLetters ? 'Track Follow-Up' : null, hasTrainingRequirement ? 'Keep Training Active' : null].filter(Boolean).join(' & ')
                    : 'Close Incident'}
                  )
                </button>
                <button
                  type="button"
                  onClick={() => setMgmtRejectModal(true)}
                  disabled={isMgmtDeciding}
                  className="btn-secondary btn-sm text-xs text-rose-700 hover:bg-rose-50 border-rose-200"
                >
                  Request Letter Revision
                </button>
              </div>
            )}
          </div>
        )}

        {staffList.length > 0 && (
          <div className="bg-slate-50/80 border border-slate-200 rounded-xl p-3.5 space-y-2.5">
            <div className="flex items-center justify-between flex-wrap gap-1">
              <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                <Users size={14} className="text-indigo-600" />
                Involved Staff Roster &amp; Action Status ({staffList.length})
              </span>
              <span className="text-[10px] text-slate-500">
                Track individual directives &amp; drafted letters per employee
              </span>
            </div>

            <div className="divide-y divide-slate-200 bg-white rounded-lg border border-slate-200 overflow-hidden">
              {staffList.map(emp => {
                const empId = emp.employee_id || emp.emp_id || emp.id;
                const empLetters = employeeLetters.filter(
                  l => l.employee_id === empId || l.recipient_name === (emp.full_name || emp.name)
                );
                const empCode =
                  emp.emp_id || emp.employee_code || emp.employee_no ||
                  (emp.employee_id && emp.employee_id.length < 20 ? emp.employee_id : '') || '';

                return (
                  <div key={empId} className="p-3 flex items-center justify-between gap-3 flex-wrap">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-xs text-slate-900">
                          {emp.full_name || emp.name}
                        </span>
                        {empCode && (
                          <span className="text-[10px] font-mono text-slate-600 bg-slate-100 px-1.5 py-0.5 rounded border border-slate-200">
                            {empCode}
                          </span>
                        )}
                        <span className="text-[10px] text-slate-500">
                          {[emp.designation, emp.department_name || emp.department].filter(Boolean).join(' • ')}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 flex-wrap">
                        {empLetters.length > 0 ? (
                          empLetters.map(l => (
                            <button
                              key={l.id}
                              type="button"
                              onClick={() => setSelectedViewLetter(l)}
                              className="inline-flex items-center gap-1 text-[10px] font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 hover:bg-indigo-100 px-2 py-0.5 rounded transition-colors"
                              title="Click to preview official letterhead"
                            >
                              <FileText size={10} />
                              {l.ref_number || l.reference_number || 'Draft'}: {l.template_name || l.template_name_snapshot || l.template_type?.replace(/_/g, ' ') || 'Letter'}
                            </button>
                          ))
                        ) : (
                          <span className="text-[10px] text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded font-medium">
                            No letter drafted yet
                          </span>
                        )}
                      </div>
                    </div>

                    {isPendingLetterGeneration && isImcLead && (
                      <button
                        type="button"
                        onClick={() => {
                          if (onDraftForEmployee) onDraftForEmployee(emp);
                          else onOpenDraftModal();
                        }}
                        className="btn-secondary btn-sm text-[11px] flex items-center gap-1 hover:border-indigo-400 hover:text-indigo-700 whitespace-nowrap ml-auto"
                      >
                        <Plus size={12} />
                        {empLetters.length > 0 ? 'Draft Another Letter' : 'Draft Letter for Staff'}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {employeeLetters.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500 bg-slate-50 rounded-xl border border-dashed border-slate-200">
            No formal letters drafted yet for this incident.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {employeeLetters.map(letter => {
              const isApproved = letter.status === 'approved' || letter.status === 'dispatched';
              const isDraft = letter.status === 'draft' || letter.status === 'drafted';
              const isSubmitted = letter.status === 'submitted_to_management';
              const isRejected = letter.status === 'rejected';

              const empKey = letter.employee_id || letter.recipient_name;
              const hasMultipleLettersForEmp = (employeeLetterCounts[empKey] || 0) > 1;
              const cleanEmpNo = getCleanEmpNo(letter);

              return (
                <div
                  key={letter.id}
                  className="p-3.5 rounded-xl border bg-slate-50/70 border-slate-200 hover:border-indigo-200 hover:shadow-xs transition-all space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-mono text-[11px] font-bold text-slate-800 bg-white px-2 py-0.5 rounded border border-slate-200">
                          {letter.ref_number || letter.reference_number || 'PENDING REF'}
                        </span>
                        {getTemplateTypeBadge(letter)}
                      </div>
                      <h4 className="text-xs font-bold text-slate-800 mt-1 truncate">
                        {letter.employee_name || letter.recipient_name || 'Staff Member'}
                      </h4>
                      <p className="text-[10px] text-slate-500 truncate">
                        {[cleanEmpNo, letter.employee_designation || letter.recipient_designation, letter.employee_department || letter.recipient_department]
                          .filter(Boolean)
                          .join(' • ')}
                      </p>
                    </div>

                    <div className="shrink-0">
                      {isApproved && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-700 bg-emerald-100 px-2 py-0.5 rounded-full border border-emerald-200">
                          <CheckCircle size={10} /> Dispatched
                        </span>
                      )}
                      {isSubmitted && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-indigo-700 bg-indigo-100 px-2 py-0.5 rounded-full border border-indigo-200">
                          <Clock size={10} /> In Mgmt Review
                        </span>
                      )}
                      {isDraft && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-700 bg-amber-100 px-2 py-0.5 rounded-full border border-amber-200">
                          <Edit3 size={10} /> Draft
                        </span>
                      )}
                      {isRejected && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-rose-700 bg-rose-100 px-2 py-0.5 rounded-full border border-rose-200">
                          <AlertTriangle size={10} /> Needs Revision
                        </span>
                      )}
                    </div>
                  </div>

                  {hasMultipleLettersForEmp && (
                    <div className="text-[10px] font-medium text-indigo-700 bg-indigo-50/80 px-2 py-0.5 rounded flex items-center gap-1">
                      <Users size={11} /> Multi-letter outcome for this staff
                    </div>
                  )}

                  <div className="text-[11px] text-slate-600 line-clamp-2 bg-white p-2 rounded border border-slate-100">
                    <strong>Subject:</strong> {letter.subject}
                  </div>

                  {/* Follow-Up Action Tracking Panel (if follow-up is enabled on this letter) */}
                  {letter.requires_followup && (() => {
                    const fuStatus = letter.followup_status || (isApproved ? 'pending' : 'draft');
                    const daysDiff = isApproved ? diffIsoDaysFromTodayIst(letter.followup_due_date) : null;
                    const canModifyDays =
                      isStrictConvenor &&
                      isApproved &&
                      ['pending', 'rework_requested'].includes(fuStatus) &&
                      !['resolved', 'closed', 'withdrawn'].includes(incident?.status);
                    const isOverdue = isApproved && ['pending', 'rework_requested'].includes(fuStatus) && daysDiff !== null && daysDiff < 0;

                    return (
                      <div className="p-2.5 rounded-lg bg-amber-50/70 border border-amber-200 space-y-2 text-[11px]">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-bold text-amber-900 flex items-center gap-1">
                              <Clock size={12} className="text-amber-600" />
                              Follow-Up ({letter.followup_allowed_days}d)
                            </span>
                            {isApproved && letter.followup_due_date ? (
                              <span className="text-slate-700 font-semibold">
                                Due: {formatDate(letter.followup_due_date)}
                              </span>
                            ) : (
                              <span className="text-amber-700 italic">Starts on Mgmt dispatch</span>
                            )}
                            {isOverdue && (
                              <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-red-600 text-white">
                                Overdue {Math.abs(daysDiff)}d
                              </span>
                            )}
                            {isApproved && fuStatus === 'submitted' && (
                              <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-purple-100 text-purple-800 border border-purple-200">
                                Evidence Submitted
                              </span>
                            )}
                            {isApproved && fuStatus === 'rework_requested' && (
                              <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-200">
                                Rework Requested
                              </span>
                            )}
                            {isApproved && ['verified_by_imc', 'closed'].includes(fuStatus) && (
                              <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200 inline-flex items-center gap-0.5">
                                <CheckCircle2 size={10} /> {fuStatus === 'closed' ? 'Closed' : 'Verified by IMC'}
                              </span>
                            )}
                          </div>

                          {canModifyDays && (
                            <button
                              type="button"
                              onClick={() => setModifyDeadlineLetter(letter)}
                              className="px-2 py-0.5 rounded text-[10px] font-semibold text-indigo-700 bg-white hover:bg-indigo-50 border border-indigo-200 flex items-center gap-1"
                            >
                              <CalendarClock size={11} /> Modify Days
                            </button>
                          )}
                        </div>

                        {letter.followup_instructions && (
                          <p className="text-slate-700">
                            <strong>Expected:</strong> {letter.followup_instructions}
                          </p>
                        )}

                        {(letter.followup_reminder_1_sent_at || letter.followup_reminder_2_sent_at) && (
                          <div className="flex items-center gap-1.5 flex-wrap text-[10px]">
                            {letter.followup_reminder_1_sent_at && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 font-semibold">
                                Reminder 1 Sent ({formatDate(letter.followup_reminder_1_sent_at)})
                              </span>
                            )}
                            {letter.followup_reminder_2_sent_at && (
                              <span className="px-1.5 py-0.5 rounded bg-red-100 text-red-900 border border-red-300 font-semibold">
                                Reminder 2 Escalated to Mgmt Office ({formatDate(letter.followup_reminder_2_sent_at)})
                              </span>
                            )}
                          </div>
                        )}

                        {letter.followup_response_text && (
                          <div className="bg-white p-2 rounded border border-slate-200 space-y-1.5">
                            <div className="font-semibold text-slate-800">
                              Employee Outcome Submission
                              {letter.followup_submitted_at ? ` (${formatDate(letter.followup_submitted_at)})` : ''}
                            </div>
                            <p className="text-slate-700 whitespace-pre-line">{letter.followup_response_text}</p>
                            {Array.isArray(letter.followup_attachments) && letter.followup_attachments.length > 0 && (
                              <div className="flex flex-wrap gap-1 pt-1">
                                {letter.followup_attachments.map((att) => (
                                  <button
                                    key={att.id}
                                    type="button"
                                    onClick={() => handleDownloadEvidence(att.id)}
                                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-[10px] font-semibold"
                                  >
                                    <Paperclip size={10} /> {att.original_filename} <Download size={10} />
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        )}

                        {isApproved && fuStatus === 'submitted' && isImcLead && (
                          <div className="flex items-center gap-1.5 pt-1 flex-wrap">
                            <button
                              type="button"
                              onClick={() => {
                                setVerifyFollowupNotes('');
                                setVerifyFollowupLetter(letter);
                              }}
                              className="btn-primary btn-sm text-[11px] py-1 px-2.5 bg-purple-600 hover:bg-purple-700 border-purple-600 flex items-center gap-1"
                            >
                              <UserCheck size={12} /> Verify Evidence
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setReworkFollowupNotes('');
                                setReworkNewDays(letter.followup_allowed_days ? String(letter.followup_allowed_days) : '');
                                setReworkFollowupLetter(letter);
                              }}
                              className="btn-secondary btn-sm text-[11px] py-1 px-2.5 text-rose-700 border-rose-200 hover:bg-rose-50 flex items-center gap-1"
                            >
                              <RefreshCw size={11} /> Request Rework
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  <div className="flex items-center justify-between pt-1 border-t border-slate-200 text-xs">
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => setSelectedViewLetter(letter)}
                        className="text-indigo-600 hover:text-indigo-800 font-semibold flex items-center gap-1 text-[11px]"
                      >
                        <Eye size={12} /> View Letterhead
                      </button>
                      <button
                        type="button"
                        disabled={loadingPdfId === letter.id}
                        onClick={() => handleLetterPdf(letter, 'view')}
                        className="text-emerald-700 hover:text-emerald-900 font-semibold flex items-center gap-1 text-[11px] disabled:opacity-50"
                        title="Download or preview authentic letterhead PDF"
                      >
                        <FileText size={12} /> {loadingPdfId === letter.id ? 'Loading…' : 'PDF'}
                      </button>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {(isDraft || isRejected || isPendingLetterGeneration) && isImcLead && (
                        <>
                          <button
                            type="button"
                            onClick={() => onEditDraft(letter)}
                            className="px-2 py-0.5 rounded text-[11px] font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 transition-colors flex items-center gap-1"
                            title="Edit / Revise Letter"
                          >
                            <Edit3 size={11} /> Edit Letter
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteConfirmId(letter.id)}
                            className="px-2 py-0.5 rounded text-[11px] font-semibold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 transition-colors flex items-center gap-1"
                            title="Delete / Discard Letter"
                          >
                            <Trash2 size={11} /> Delete
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Executive Management Final Closure Banner for Verified Follow-Up Letters */}
        {canMgmtCloseFollowups && (
          <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 text-xs text-emerald-900 space-y-2.5">
            <p className="font-bold flex items-center gap-1.5 text-emerald-800 text-sm">
              <CheckCircle2 size={16} className="text-emerald-600" /> All Letter Follow-Up Evidence Verified by IMC
            </p>
            <p className="text-emerald-700 text-[11px] leading-relaxed">
              The IMC Convenor has reviewed and verified all required employee follow-up evidence. Executive Management can now perform final sign-off and officially close this incident.
            </p>
            <button
              type="button"
              onClick={() => setCloseFollowupConfirmOpen(true)}
              disabled={isClosingFollowup}
              className="btn-primary btn-sm text-xs bg-emerald-600 hover:bg-emerald-700 border-emerald-600 flex items-center gap-1.5 shadow-sm"
            >
              {isClosingFollowup ? <Spinner size={12} className="text-white" /> : <ShieldCheck size={13} />}
              Confirm Follow-Up Completion &amp; Officially Close Incident
            </button>
          </div>
        )}
      </div>

      {/* Letterhead Modal */}
      {selectedViewLetter && (
        <Modal
          open={Boolean(selectedViewLetter)}
          onClose={() => setSelectedViewLetter(null)}
          title={`Official Letterhead: ${selectedViewLetter.ref_number || selectedViewLetter.reference_number || 'Draft'}`}
          size="full"
          footer={
            <div className="flex items-center justify-between w-full">
              <span className="text-xs text-slate-500 font-medium">
                Status: <strong className="uppercase">{(selectedViewLetter.status || 'drafted').replace('_', ' ')}</strong>
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={loadingPdfId === selectedViewLetter.id}
                  onClick={() => handleLetterPdf(selectedViewLetter, 'download')}
                  className="btn-primary text-xs flex items-center gap-1.5 bg-emerald-700 hover:bg-emerald-800 text-white disabled:opacity-50"
                >
                  <FileText size={14} /> {loadingPdfId === selectedViewLetter.id ? 'Generating…' : 'Download Official PDF'}
                </button>
                <button
                  type="button"
                  disabled={loadingPdfId === selectedViewLetter.id}
                  onClick={() => handleLetterPdf(selectedViewLetter, 'view')}
                  className="btn-secondary text-xs flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Printer size={14} /> Print / View PDF
                </button>
                <button type="button" onClick={() => setSelectedViewLetter(null)} className="btn-secondary text-xs">
                  Close
                </button>
              </div>
            </div>
          }
        >
          <HospitalLetterhead
            refNumber={selectedViewLetter.ref_number || selectedViewLetter.reference_number}
            letterDate={selectedViewLetter.letter_date}
            recipientName={selectedViewLetter.employee_name || selectedViewLetter.recipient_name}
            recipientEmpNo={getCleanEmpNo(selectedViewLetter)}
            recipientDepartment={selectedViewLetter.employee_department || selectedViewLetter.recipient_department}
            recipientDesignation={selectedViewLetter.employee_designation || selectedViewLetter.recipient_designation}
            subject={selectedViewLetter.subject}
            salutation={selectedViewLetter.salutation}
            bodyContent={selectedViewLetter.body_content || selectedViewLetter.body_text}
            status={selectedViewLetter.status}
            draftedByName={selectedViewLetter.drafted_by_name || 'Incident Management Committee Convenor'}
            approvedByName={selectedViewLetter.approved_by_name}
            approvedAt={selectedViewLetter.approved_at}
            ccList={selectedViewLetter.cc_list || selectedViewLetter.cc_recipients || []}
            qrCodeUrl={selectedViewLetter.qr_code_url || selectedViewLetter.qr_code_data}
            verifyUrl={`${window.location.origin}/incidents/${incident?.id || selectedViewLetter.incident_id}`}
          />
        </Modal>
      )}

      {/* Management Reject / Revise Modal */}
      <Modal
        open={mgmtRejectModal}
        onClose={() => setMgmtRejectModal(false)}
        title="Return Letters to IMC for Revision"
        size="md"
        footer={
          <>
            <button onClick={() => setMgmtRejectModal(false)} className="btn-secondary text-xs">Cancel</button>
            <button
              onClick={handleManagementRejection}
              disabled={isMgmtDeciding || !rejectReason.trim()}
              className="btn-danger text-xs"
            >
              {isMgmtDeciding && <Spinner size={12} className="text-white" />} Return to IMC
            </button>
          </>
        }
      >
        <div className="space-y-3">
          <Alert type="warning" message="This will return the incident back to the IMC with status 'Drafting Letter(s)'. Please provide revision instructions." />
          <div>
            <label className="field-label field-required text-xs">Revision Instructions / Notes</label>
            <textarea
              value={rejectReason}
              onChange={e => setRejectReason(e.target.value)}
              className="textarea text-xs"
              rows={4}
              placeholder="Specify required changes in wording, penalty amount, or recipient details…"
            />
          </div>
        </div>
      </Modal>

      {/* Delete Draft ConfirmDialog */}
      <ConfirmDialog
        open={Boolean(deleteConfirmId)}
        onClose={() => setDeleteConfirmId(null)}
        onConfirm={() => {
          const idToDelete = deleteConfirmId;
          setDeleteConfirmId(null);
          if (idToDelete) executeDeleteDraft(idToDelete);
        }}
        title="Delete Letter Draft"
        message="Are you sure you want to delete this letter draft? This cannot be undone."
        confirmLabel="Delete Draft"
        danger={true}
      />

      {/* Management Approval ConfirmDialog */}
      <ConfirmDialog
        open={approveConfirmOpen}
        onClose={() => setApproveConfirmOpen(false)}
        onConfirm={() => {
          setApproveConfirmOpen(false);
          executeManagementApproval();
        }}
        title="Approve & Dispatch Official Letters"
        message={
          hasTrainingRequirement || hasFollowupLetters
            ? `Approve all ${employeeLetters.length} drafted letter(s) and dispatch them via email? Because ${[hasFollowupLetters ? 'follow-up evidence tracking' : null, hasTrainingRequirement ? 'mandatory training' : null].filter(Boolean).join(' and ')} ${hasFollowupLetters && hasTrainingRequirement ? 'are' : 'is'} required, the incident will remain active until verified.`
            : `Approve all ${employeeLetters.length} drafted letter(s) and dispatch them via email? This will officially mark the incident as closed.`
        }
        confirmLabel="Approve & Dispatch"
      />

      {/* Convenor-Only Modify Follow-Up Days Modal */}
      <ModifyDeadlineModal
        open={Boolean(modifyDeadlineLetter)}
        onClose={() => setModifyDeadlineLetter(null)}
        title="Modify Letter Follow-Up Days Limit"
        assigneeLabel={modifyDeadlineLetter?.employee_name || modifyDeadlineLetter?.recipient_name || ''}
        currentAllowedDays={modifyDeadlineLetter?.followup_allowed_days}
        currentDueDate={modifyDeadlineLetter?.followup_due_date}
        baseDate={modifyDeadlineLetter?.followup_base_date || modifyDeadlineLetter?.dispatched_at}
        onSubmit={handleModifyFollowupDeadline}
        isPending={isModifyingDeadline}
      />

      {/* IMC Verify Follow-Up Modal */}
      <Modal
        open={Boolean(verifyFollowupLetter)}
        onClose={() => setVerifyFollowupLetter(null)}
        title="Verify Letter Follow-Up Evidence"
        size="md"
        footer={
          <>
            <button type="button" onClick={() => setVerifyFollowupLetter(null)} className="btn-secondary text-xs">
              Cancel
            </button>
            <button
              type="button"
              onClick={handleVerifyFollowup}
              disabled={isVerifyingFollowup}
              className="btn-primary text-xs bg-purple-600 hover:bg-purple-700 border-purple-600 flex items-center gap-1.5"
            >
              {isVerifyingFollowup ? <Spinner size={12} className="text-white" /> : <ShieldCheck size={13} />}
              Confirm Verification
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <Alert
            type="info"
            message="Confirm that you have reviewed the employee's outcome notes and supporting evidence. Once all required follow-ups (and any training) are verified, the case automatically moves to Executive Management for final closure."
          />
          <div>
            <label className="field-label text-xs">IMC Verification Remarks (Optional)</label>
            <textarea
              rows={3}
              value={verifyFollowupNotes}
              onChange={(e) => setVerifyFollowupNotes(e.target.value)}
              className="textarea text-xs"
              placeholder="Optional quality sign-off remarks..."
            />
          </div>
        </div>
      </Modal>

      {/* IMC Request Follow-Up Rework Modal (with optional fresh Allowed Days — F3.9 A) */}
      <Modal
        open={Boolean(reworkFollowupLetter)}
        onClose={() => setReworkFollowupLetter(null)}
        title="Request Rework on Follow-Up Evidence"
        size="md"
        footer={
          <>
            <button type="button" onClick={() => setReworkFollowupLetter(null)} className="btn-secondary text-xs">
              Cancel
            </button>
            <button
              type="button"
              onClick={handleReworkFollowup}
              disabled={isVerifyingFollowup || !reworkFollowupNotes.trim()}
              className="btn-danger text-xs flex items-center gap-1.5"
            >
              {isVerifyingFollowup ? <Spinner size={12} className="text-white" /> : <RefreshCw size={12} />}
              Return to Employee for Rework
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <Alert
            type="warning"
            message="The employee will be notified to resubmit additional or corrected evidence. Enter new Allowed Days below to grant a fresh countdown from today and reset overdue reminders."
          />
          <div>
            <label className="field-label field-required text-xs">Rework Remarks / What Is Missing</label>
            <textarea
              rows={3}
              value={reworkFollowupNotes}
              onChange={(e) => setReworkFollowupNotes(e.target.value)}
              className="textarea text-xs"
              placeholder="Explain what additional documentation or corrective proof is required..."
            />
          </div>
          <div>
            <label className="field-label text-xs">New Allowed Days from Today (Optional, 1–365)</label>
            <input
              type="number"
              min="1"
              max="365"
              value={reworkNewDays}
              onChange={(e) => setReworkNewDays(e.target.value)}
              className="input text-xs font-semibold"
              placeholder="Leave blank to keep existing deadline"
            />
            {reworkNewDays.trim() && Number.isInteger(parseInt(reworkNewDays, 10)) && parseInt(reworkNewDays, 10) >= 1 && (
              <p className="text-[11px] text-emerald-700 mt-1 font-medium">
                New due date: {formatDate(addDaysToIsoDate(getTodayIstIsoDate(), parseInt(reworkNewDays, 10)))} (resets Reminder 1 &amp; 2)
              </p>
            )}
          </div>
        </div>
      </Modal>

      {/* Management Post-Follow-Up Closure ConfirmDialog */}
      <ConfirmDialog
        open={closeFollowupConfirmOpen}
        onClose={() => setCloseFollowupConfirmOpen(false)}
        onConfirm={() => {
          setCloseFollowupConfirmOpen(false);
          handleMgmtCloseFollowups();
        }}
        title="Confirm Follow-Up Completion & Close Incident"
        message={`Confirm that all IMC-verified follow-up actions are complete and officially close incident ${incident?.reference_id}?`}
        confirmLabel="Confirm & Close"
      />
    </>
  );
}
