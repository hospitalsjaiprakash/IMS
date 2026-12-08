import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  GraduationCap, CheckCircle2, Clock, Download, Eye,
  ShieldCheck, UserCheck, Award, Users, RefreshCw, FileText, Printer,
  MapPin, Lightbulb, CalendarClock
} from 'lucide-react';
import { Modal, Spinner, Alert, ConfirmDialog } from '../ui';
import { trainersApi, attachmentsApi, lettersApi } from '../../api';
import { addDaysToIsoDate, diffIsoDaysFromTodayIst, formatDate, getApiErrorMessage, getTodayIstIsoDate } from '../../utils/helpers';
import { formatCcDisplay } from './CcEmployeePicker';
import ModifyDeadlineModal from './ModifyDeadlineModal';
import toast from 'react-hot-toast';

export default function TrainingProgressCard({
  incident,
  trainers = [],
  user,
  onOpenAssignModal,
  onOpenReportModal,
  onRefetch
}) {
  const queryClient = useQueryClient();
  const [verifyModal, setVerifyModal] = useState(false);
  const [verifyNotes, setVerifyNotes] = useState('');
  const [reworkModal, setReworkModal] = useState(false);
  const [reworkReason, setReworkReason] = useState('');
  const [reworkNewDays, setReworkNewDays] = useState('');
  const [modifyDeadlineTarget, setModifyDeadlineTarget] = useState(null);
  const [isModifyingDeadline, setIsModifyingDeadline] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const [isClosing, setIsClosing] = useState(false);
  const [downloadingLetterId, setDownloadingLetterId] = useState(null);
  const [viewAppointmentLetterModal, setViewAppointmentLetterModal] = useState(false);
  const [selectedLetterAssignment, setSelectedLetterAssignment] = useState(null);
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);

  const isPrivileged = ['system_admin', 'imc', 'head_management'].includes(user?.role);
  const isStrictConvenor = Boolean(user?.role === 'imc' && (user?.is_imc_lead || user?.isImcLead));
  const isImcLead = Boolean(isStrictConvenor || user?.role === 'system_admin');
  const isMgmtUser = Boolean(
    user?.role === 'head_management' ||
    user?.role === 'system_admin'
  );

  const activeAssignment = trainers[trainers.length - 1]; // Latest assignment
  const isPendingAssignment = incident?.status === 'pending_trainer_assignment';
  const isInProgress = incident?.status === 'training_in_progress';
  const isPendingImcReview = incident?.status === 'pending_imc_training_review';
  const isNeedsTraining = Boolean(incident?.needs_training);
  const hasMgmtApproved = Boolean(incident?.management_decision);

  const canAssignTrainer = isImcLead && hasMgmtApproved && (
    isPendingAssignment ||
    (isNeedsTraining && ['pending_letter_generation', 'pending_management_letter_approval'].includes(incident?.status) && !trainers.length) ||
    (isInProgress && activeAssignment?.status === 'rework_requested')
  );

  // Can user submit training report? (Assigned trainer, or IMC lead / Admin on behalf)
  const userEmpCode = user?.employeeId || user?.employee_id;
  const isAssignedTrainer = Boolean(
    activeAssignment && (
      activeAssignment.trainer_id === user?.id ||
      (userEmpCode && activeAssignment.trainer_code === userEmpCode)
    )
  );
  const canSubmitReport = (isAssignedTrainer || isImcLead) && isInProgress;

  const invalidateTrainingQueries = () => {
    queryClient.invalidateQueries({ queryKey: ['incident', String(incident?.id)] });
    queryClient.invalidateQueries({ queryKey: ['incidents'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] });
  };

  const handleImcVerify = async () => {
    setIsVerifying(true);
    try {
      await trainersApi.imcVerify(incident.id, {
        assignmentId: activeAssignment?.id,
        action: 'VERIFY',
        reviewNotes: verifyNotes || 'Training verified and endorsed by IMC.'
      });
      toast.success('Training completion verified by IMC. Forwarded to Management for closure.');
      setVerifyModal(false);
      setVerifyNotes('');
      invalidateTrainingQueries();
      if (onRefetch) onRefetch();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to verify training.');
    } finally {
      setIsVerifying(false);
    }
  };

  const handleImcRework = async () => {
    if (!reworkReason.trim()) {
      toast.error('Please specify why a re-session or additional evidence is required.');
      return;
    }
    setIsVerifying(true);
    try {
      await trainersApi.imcVerify(incident.id, {
        assignmentId: activeAssignment?.id,
        action: 'REWORK',
        reviewNotes: reworkReason.trim(),
        newAllowedDays: reworkNewDays.trim() ? Number(reworkNewDays.trim()) : undefined,
      });
      toast.success('Training returned to Trainer for follow-up session.');
      setReworkModal(false);
      setReworkReason('');
      setReworkNewDays('');
      invalidateTrainingQueries();
      if (onRefetch) onRefetch();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to return training for rework.');
    } finally {
      setIsVerifying(false);
    }
  };

  const handleModifyTrainerDeadline = async ({ allowedDays, reason }) => {
    if (!modifyDeadlineTarget) return;
    setIsModifyingDeadline(true);
    try {
      const res = await trainersApi.modifyDeadline(incident.id, modifyDeadlineTarget.id, {
        allowedDays,
        reason,
      });
      toast.success(res.data?.message || 'Training deadline updated.');
      setModifyDeadlineTarget(null);
      invalidateTrainingQueries();
      if (onRefetch) onRefetch();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Failed to modify training deadline.'));
    } finally {
      setIsModifyingDeadline(false);
    }
  };

  const executeManagementClose = async () => {
    setIsClosing(true);
    try {
      await trainersApi.managementClose(incident.id, {
        assignmentId: activeAssignment?.id
      });
      toast.success('Training confirmed and incident officially CLOSED.');
      invalidateTrainingQueries();
      if (onRefetch) onRefetch();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Failed to close incident.'));
    } finally {
      setIsClosing(false);
    }
  };

  const handleDownloadAttachment = async (attId) => {
    try {
      const res = await attachmentsApi.getDownloadUrl(attId);
      const url = res.data?.url || res.data?.downloadUrl;
      if (url) {
        window.open(url, '_blank', 'noopener,noreferrer');
      } else {
        toast.error('Download link unavailable.');
      }
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Failed to download training evidence.'));
    }
  };

  const handleDownloadAppointmentPdf = async (assignment) => {
    if (!assignment?.appointment_letter_id || !incident?.id) return;
    setDownloadingLetterId(assignment.appointment_letter_id);
    try {
      const response = await lettersApi.downloadPdf(incident.id, assignment.appointment_letter_id);
      const blob = new Blob([response.data], { type: 'application/pdf' });
      const blobUrl = URL.createObjectURL(blob);
      const safeRef = (assignment.letter_reference_number || 'Trainer_Appointment_Letter').replace(/[^a-zA-Z0-9_-]/g, '_');
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = `${safeRef}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 2000);
    } catch (err) {
      let message = 'Failed to download official appointment PDF.';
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
      setDownloadingLetterId(null);
    }
  };

  // Mandatory Training & CAPA Protocol must NEVER display before Management's formal approval
  const isPreManagementApproval = [
    'submitted', 'with_hod', 'with_hod_and_imc', 'redirect_requested', 
    'with_investigator', 'with_imc_review', 'with_imc'
  ].includes(incident?.status) || (incident?.status === 'with_head_management' && !hasMgmtApproved);

  if (isPreManagementApproval) {
    return null;
  }

  const shouldRenderCard = Boolean(
    trainers.length > 0 ||
    isPendingAssignment ||
    isInProgress ||
    isPendingImcReview ||
    (isNeedsTraining && ['pending_letter_generation', 'pending_management_letter_approval', 'closed', 'resolved'].includes(incident?.status))
  );

  if (!shouldRenderCard) {
    return null;
  }

  const isVerifiedStatus = activeAssignment?.status === 'verified' || activeAssignment?.status === 'verified_by_imc';

  return (
    <>
      <div id="step7-training-card" className="card p-5 border border-indigo-200 bg-white shadow-sm space-y-4">
        {/* Header */}
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-indigo-100 flex items-center justify-center text-indigo-700">
              <GraduationCap size={18} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-bold text-slate-800">Step 7: Mandatory Training & CAPA Protocol</h2>
                {trainers.length > 0 && (
                  <span className="text-[11px] font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded-full">
                    {trainers.length} Session{trainers.length === 1 ? '' : 's'}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-500">
                Staff competency building, corrective protocol training, and hands-on demonstration verification
              </p>
            </div>
          </div>

          {/* Action buttons on top right */}
          <div className="flex items-center gap-2">
            {canAssignTrainer && (
              <button
                type="button"
                onClick={onOpenAssignModal}
                className="btn-primary btn-sm text-xs flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 shadow-sm"
              >
                <GraduationCap size={13} /> {trainers.length > 0 ? 'Reassign / Add Trainer' : 'Assign Trainer'}
              </button>
            )}
            {canSubmitReport && (
              <button
                type="button"
                onClick={onOpenReportModal}
                className="btn-primary btn-sm text-xs flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 border-emerald-600 shadow-sm"
              >
                <Award size={13} /> Submit Training Report & Attendance
              </button>
            )}
          </div>
        </div>

        {/* State Banner 1: Pending Assignment or Needs Training */}
        {(isPendingAssignment || (isNeedsTraining && !trainers.length)) && (
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-3.5 text-xs text-amber-900">
            <div className="space-y-1">
              <p className="font-bold flex items-center gap-1.5 text-amber-800">
                <Clock size={14} className="text-amber-600" /> Awaiting Trainer Appointment (IMC Level)
              </p>
              <p className="text-amber-700 text-[11px] leading-relaxed">
                Management has ordered mandatory corrective training for the involved employee(s). The IMC appoints a qualified hospital trainer directly. An official Trainer Appointment Letter with verified QR code will be auto-generated and dispatched.
              </p>
            </div>
          </div>
        )}

        {/* State Banner 2: In Progress */}
        {isInProgress && activeAssignment && (
          <div className="bg-blue-50 border border-blue-200 rounded-xl p-3.5 text-xs text-blue-900">
            <div className="space-y-1">
              <p className="font-bold flex items-center gap-1.5 text-blue-800">
                <Clock size={14} className="text-blue-600" /> Hands-on Training Session in Progress
              </p>
              <p className="text-blue-700 text-[11px] leading-relaxed">
                Assigned Trainer: <strong>{activeAssignment.trainer_name}</strong> ({activeAssignment.trainer_code || 'Staff'}). Due Date:{' '}
                <strong>{activeAssignment.target_completion_date ? formatDate(activeAssignment.target_completion_date) : 'Open'}</strong>
                {activeAssignment.allowed_days ? ` (${activeAssignment.allowed_days} days)` : ''}.
              </p>
              {activeAssignment.trainee_name && (
                <p className="text-blue-800 text-[11px] font-semibold">
                  Trainee(s): {activeAssignment.trainee_name}
                </p>
              )}
            </div>
          </div>
        )}

        {/* State Banner 3: Pending IMC Verification */}
        {isPendingImcReview && activeAssignment && (
          <div className="bg-purple-50 border border-purple-200 rounded-xl p-4 text-xs text-purple-900 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="font-bold flex items-center gap-1.5 text-purple-800 text-sm">
                  <ShieldCheck size={16} className="text-purple-600" /> Training Completed — Awaiting IMC Review
                </p>
                <p className="text-purple-700 text-[11px] mt-0.5 leading-relaxed">
                  Trainer {activeAssignment.trainer_name} has submitted the session documentation and signed attendance sheet. The IMC Convenor must review evidence and either endorse it to Management or request a follow-up re-session.
                </p>
              </div>
            </div>
            {isImcLead && (
              <div className="pt-2 border-t border-purple-100 flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => setVerifyModal(true)}
                  className="btn-primary btn-sm text-xs bg-purple-600 hover:bg-purple-700 border-purple-600 flex items-center gap-1.5 shadow-sm"
                >
                  <UserCheck size={13} /> Verify Evidence & Forward to Management
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setReworkReason('');
                    setReworkNewDays(activeAssignment?.allowed_days ? String(activeAssignment.allowed_days) : '');
                    setReworkModal(true);
                  }}
                  className="btn-secondary btn-sm text-xs text-rose-700 hover:bg-rose-50 border-rose-200"
                >
                  <RefreshCw size={12} /> Request Follow-Up / Re-session
                </button>
              </div>
            )}
          </div>
        )}

        {/* State Banner 4: Verified by IMC, at Management level */}
        {isVerifiedStatus && (incident?.status === 'with_head_management' || incident?.status === 'closed') && (
          <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 text-xs text-emerald-900 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="font-bold flex items-center gap-1.5 text-emerald-800 text-sm">
                  <CheckCircle2 size={16} className="text-emerald-600" /> Training Validated & Endorsed by IMC
                </p>
                <p className="text-emerald-700 text-[11px] mt-0.5 leading-relaxed">
                  IMC Convenor verified the training evidence on{' '}
                  {activeAssignment.verified_at ? formatDate(activeAssignment.verified_at) : 'recent date'}.
                  {activeAssignment.verification_notes && (
                    <span className="block italic mt-1 font-serif text-slate-700">&quot;{activeAssignment.verification_notes}&quot;</span>
                  )}
                </p>
              </div>
            </div>

            {isMgmtUser && incident?.status === 'with_head_management' && (
              <div className="pt-2 border-t border-emerald-100 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setCloseConfirmOpen(true)}
                  disabled={isClosing}
                  className="btn-primary btn-sm text-xs bg-emerald-600 hover:bg-emerald-700 border-emerald-600 flex items-center gap-1.5 shadow-sm"
                >
                  {isClosing ? <Spinner size={12} className="text-white" /> : <ShieldCheck size={13} />}
                  Confirm CAPA Completion & Officially Close Incident
                </button>
              </div>
            )}
          </div>
        )}

        {/* Trainer Assignments List */}
        {trainers.map((t, idx) => (
          <div
            key={t.id || idx}
            className="p-4 rounded-xl border bg-slate-50/80 border-slate-200 space-y-3"
          >
            <div className="flex items-start justify-between gap-2 flex-wrap">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-bold text-slate-800">
                    Trainer: {t.trainer_name}
                  </span>
                  {t.trainer_code && (
                    <span className="text-[10px] font-mono px-1.5 py-0.5 bg-white border border-slate-200 rounded text-slate-600">
                      {t.trainer_code}
                    </span>
                  )}
                  <span className="text-[10px] text-slate-500">
                    {[t.trainer_designation, t.trainer_department].filter(Boolean).join(' • ')}
                  </span>
                </div>
                <h4 className="text-xs font-semibold text-indigo-900 mt-1">
                  Topic: {t.training_topic}
                </h4>
                {t.trainee_name && (
                  <p className="text-[11px] text-slate-700 mt-0.5 font-medium flex items-center gap-1">
                    <Users size={12} className="text-indigo-600" />
                    Trainee(s): <strong>{t.trainee_name}</strong>
                    {t.trainee_department ? ` (${t.trainee_department})` : ''}
                  </p>
                )}
                {t.instructions && (
                  <p className="text-[11px] text-slate-600 mt-0.5 italic">
                    Instructions: &quot;{t.instructions}&quot;
                  </p>
                )}
                {(t.target_completion_date || t.target_date || t.allowed_days) && (() => {
                  const dueIso = t.target_completion_date || t.target_date;
                  const daysDiff = diffIsoDaysFromTodayIst(dueIso);
                  const isPendingSubmission = ['assigned', 'rework_requested'].includes(t.status);
                  const isOverdue = isPendingSubmission && daysDiff !== null && daysDiff < 0;
                  const canModifyDays =
                    isStrictConvenor &&
                    isPendingSubmission &&
                    !['resolved', 'closed', 'withdrawn'].includes(incident?.status);

                  return (
                    <div className="mt-1.5 flex items-center gap-2 flex-wrap text-[11px]">
                      <span className="inline-flex items-center gap-1 text-slate-700 font-semibold bg-white px-2 py-0.5 rounded border border-slate-200">
                        <Clock size={11} className="text-indigo-600" />
                        Due: {formatDate(dueIso)}
                        {t.allowed_days ? ` (${t.allowed_days}d)` : ''}
                      </span>
                      {isOverdue && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-600 text-white">
                          Overdue by {Math.abs(daysDiff)}d
                        </span>
                      )}
                      {isPendingSubmission && daysDiff !== null && daysDiff >= 0 && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-blue-50 text-blue-700 border border-blue-200">
                          {daysDiff === 0 ? 'Due Today' : `${daysDiff}d left`}
                        </span>
                      )}
                      {t.reminder_1_sent_at && (
                        <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-semibold">
                          Reminder 1 Sent
                        </span>
                      )}
                      {t.reminder_2_sent_at && (
                        <span className="px-1.5 py-0.5 rounded bg-red-100 text-red-900 border border-red-300 text-[10px] font-semibold">
                          Reminder 2 Escalated to Mgmt Office
                        </span>
                      )}
                      {canModifyDays && (
                        <button
                          type="button"
                          onClick={() => setModifyDeadlineTarget(t)}
                          className="px-2 py-0.5 rounded text-[10px] font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 inline-flex items-center gap-1"
                        >
                          <CalendarClock size={11} /> Modify Days Limit
                        </button>
                      )}
                    </div>
                  );
                })()}
              </div>

              {/* Status Badge */}
              <div className="shrink-0">
                {t.status === 'assigned' && (
                  <span className="text-[10px] font-semibold text-blue-700 bg-blue-100 px-2 py-0.5 rounded-full border border-blue-200">
                    Assigned
                  </span>
                )}
                {t.status === 'completed' && (
                  <span className="text-[10px] font-semibold text-purple-700 bg-purple-100 px-2 py-0.5 rounded-full border border-purple-200">
                    Report Submitted
                  </span>
                )}
                {(t.status === 'verified' || t.status === 'verified_by_imc') && (
                  <span className="text-[10px] font-semibold text-emerald-700 bg-emerald-100 px-2 py-0.5 rounded-full border border-emerald-200">
                    Verified by IMC
                  </span>
                )}
                {t.status === 'rework_requested' && (
                  <span className="text-[10px] font-semibold text-rose-700 bg-rose-100 px-2 py-0.5 rounded-full border border-rose-200">
                    Re-session Requested
                  </span>
                )}
                {t.status === 'closed' && (
                  <span className="text-[10px] font-semibold text-slate-700 bg-slate-100 px-2 py-0.5 rounded-full border border-slate-200">
                    Closed by Management
                  </span>
                )}
              </div>
            </div>

            {/* Official Appointment Letter Row */}
            {isPrivileged && (t.letter_reference_number || t.appointment_letter_id) && (
              <div className="bg-indigo-50/70 border border-indigo-200/80 rounded-lg p-2.5 flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[11px] font-bold text-indigo-900 bg-white px-2 py-0.5 rounded border border-indigo-200">
                    {t.letter_reference_number || 'JPHRC/TRN'}
                  </span>
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">
                    <CheckCircle2 size={10} /> Dispatched to Trainer
                  </span>
                </div>
                <div className="flex items-center gap-2 ml-auto flex-wrap">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedLetterAssignment(t);
                      setViewAppointmentLetterModal(true);
                    }}
                    className="btn-secondary btn-sm text-[11px] flex items-center gap-1 hover:border-indigo-400 hover:text-indigo-700 shadow-xs"
                  >
                    <Eye size={12} /> View / Print Appointment Letter
                  </button>
                  {t.appointment_letter_id && (
                    <button
                      type="button"
                      disabled={downloadingLetterId === t.appointment_letter_id}
                      onClick={() => handleDownloadAppointmentPdf(t)}
                      className="btn-secondary btn-sm text-[11px] flex items-center gap-1 hover:border-indigo-400 hover:text-indigo-700 shadow-xs"
                    >
                      {downloadingLetterId === t.appointment_letter_id ? <Spinner size={12} /> : <Download size={12} />}
                      Download Official PDF
                    </button>
                  )}
                </div>
              </div>
            )}
            {!isPrivileged && (t.letter_dispatched || t.letter_reference_number || t.appointment_letter_id) && (
              <div className="bg-emerald-50/60 border border-emerald-200/80 rounded-lg px-2.5 py-2 flex items-center gap-2">
                <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800">
                  <CheckCircle2 size={12} className="text-emerald-600" /> Appointment Letter Dispatched
                </span>
              </div>
            )}

            {/* Completion Report Details (if submitted) */}
            {t.status !== 'assigned' && (
              <div className="bg-white p-3 rounded-lg border border-slate-200 text-xs space-y-2.5">
                <div className="flex items-center justify-between text-[11px] text-slate-500 border-b border-slate-100 pb-2 flex-wrap gap-2">
                  <span>
                    Conducted on: <strong className="text-slate-700">{formatDate(t.completion_date || t.conducted_at)}</strong>
                  </span>
                  <span>
                    Duration: <strong className="text-slate-700">{t.duration_minutes || (t.duration_hours ? Math.round(Number(t.duration_hours) * 60) : 60)} mins</strong>
                  </span>
                  {t.venue && (
                    <span className="flex items-center gap-1">
                      <MapPin size={11} className="text-slate-400" />
                      Venue: <strong className="text-slate-700">{t.venue}</strong>
                    </span>
                  )}
                  <span>
                    Methodology: <strong className="text-slate-700">{t.methodology || 'Practical demonstration'}</strong>
                  </span>
                </div>

                {/* Structured Competency Assessment Badges */}
                {(t.pre_assessment || t.post_assessment) && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px]">
                    {t.pre_assessment && (
                      <div className="p-2 bg-amber-50/70 border border-amber-200/80 rounded-lg text-amber-900">
                        <span className="font-bold block text-[10px] text-amber-700 uppercase">Pre-Training Competency:</span>
                        <span>{t.pre_assessment}</span>
                      </div>
                    )}
                    {t.post_assessment && (
                      <div className="p-2 bg-emerald-50/70 border border-emerald-200/80 rounded-lg text-emerald-900">
                        <span className="font-bold block text-[10px] text-emerald-700 uppercase">Post-Training Certification:</span>
                        <span className="font-medium">{t.post_assessment}</span>
                      </div>
                    )}
                  </div>
                )}

                <p className="text-slate-700 text-xs leading-relaxed whitespace-pre-line">
                  <strong>Summary & Findings:</strong> {t.summary || t.trainer_report_text || 'Training conducted as instructed.'}
                </p>

                {t.capa_recommendations && (
                  <div className="p-2 bg-amber-50/60 border border-amber-200/70 rounded-lg text-[11px] text-amber-950 flex items-start gap-1.5">
                    <Lightbulb size={13} className="text-amber-600 shrink-0 mt-0.5" />
                    <div>
                      <span className="font-bold text-amber-900">Trainer CAPA Recommendation: </span>
                      {t.capa_recommendations}
                    </div>
                  </div>
                )}

                {(() => {
                  const evidenceFiles = Array.isArray(t.report_attachments) && t.report_attachments.length > 0
                    ? t.report_attachments
                    : ((t.report_attachment_id || t.trainer_attachment_id)
                      ? [{
                          id: t.report_attachment_id || t.trainer_attachment_id,
                          original_filename: t.report_original_filename || t.report_file_name || 'Evaluation Attachment',
                          file_size: t.report_file_size,
                        }]
                      : []);
                  if (evidenceFiles.length === 0) return null;
                  return (
                    <div className="pt-2 border-t border-slate-100 text-[11px] space-y-1.5">
                      <span className="text-slate-600 flex items-center gap-1 font-semibold">
                        <FileText size={13} className="text-indigo-600" />
                        Attendance Sheet &amp; Evidence ({evidenceFiles.length})
                      </span>
                      <div className="space-y-1">
                        {evidenceFiles.map((att, fileIdx) => (
                          <div
                            key={att.id || fileIdx}
                            className="flex items-center justify-between gap-2 bg-slate-50 px-2.5 py-1.5 rounded-lg border border-slate-200/70"
                          >
                            <span className="text-slate-700 font-medium truncate">
                              {att.original_filename || `Evidence File ${fileIdx + 1}`}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleDownloadAttachment(att.id)}
                              className="text-indigo-600 hover:text-indigo-800 font-semibold flex items-center gap-1 shrink-0"
                            >
                              <Download size={12} /> Download Evidence
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })()}
              </div>
            )}
          </div>
        ))}
      </div>

      {/* --- IMC VERIFY MODAL --- */}
      {verifyModal && (
        <Modal
          open={verifyModal}
          onClose={() => setVerifyModal(false)}
          title="Verify Training Evidence & Forward to Management"
          size="md"
          footer={
            <>
              <button onClick={() => setVerifyModal(false)} className="btn-secondary text-xs">
                Cancel
              </button>
              <button
                onClick={handleImcVerify}
                disabled={isVerifying}
                className="btn-primary text-xs bg-purple-600 hover:bg-purple-700 border-purple-600"
              >
                {isVerifying ? <Spinner size={12} className="text-white" /> : <ShieldCheck size={13} />}
                Confirm Verification & Forward to Management
              </button>
            </>
          }
        >
          <div className="space-y-3">
            <Alert type="info" message="Confirm that you have reviewed the training summary and verified the uploaded attendance sheet. This will forward the incident to Executive Management for final closure." />
            <div>
              <label className="field-label text-xs">IMC Verification Remarks / Quality Sign-off</label>
              <textarea
                value={verifyNotes}
                onChange={e => setVerifyNotes(e.target.value)}
                className="textarea text-xs"
                rows={3}
                placeholder="e.g. Attendance verified. Trainee demonstrated practical competency in equipment handling. Protocol compliance achieved."
              />
            </div>
          </div>
        </Modal>
      )}

      {/* --- IMC REWORK MODAL --- */}
      {reworkModal && (
        <Modal
          open={reworkModal}
          onClose={() => setReworkModal(false)}
          title="Request Follow-Up / Re-session from Trainer"
          size="md"
          footer={
            <>
              <button onClick={() => setReworkModal(false)} className="btn-secondary text-xs">
                Cancel
              </button>
              <button
                onClick={handleImcRework}
                disabled={isVerifying || !reworkReason.trim()}
                className="btn-danger text-xs"
              >
                {isVerifying ? <Spinner size={12} className="text-white" /> : <RefreshCw size={13} />}
                Return to Trainer for Re-session
              </button>
            </>
          }
        >
          <div className="space-y-3">
            <Alert type="warning" message="This will return the training status back to 'training_in_progress' and notify the trainer that additional evidence or a follow-up session is required." />
            <div>
              <label className="field-label field-required text-xs">Reason for Re-session / Required Corrections</label>
              <textarea
                value={reworkReason}
                onChange={e => setReworkReason(e.target.value)}
                className="textarea text-xs"
                rows={4}
                placeholder="Specify what was inadequate (e.g. Attendance sheet unsigned, practical duration too short, or participant failed competency check)..."
              />
            </div>
            <div>
              <label className="field-label text-xs">New Allowed Days from Today (Optional, 1–365)</label>
              <input
                type="number"
                min="1"
                max="365"
                value={reworkNewDays}
                onChange={e => setReworkNewDays(e.target.value)}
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
      )}

      {/* --- TRAINER APPOINTMENT LETTER MODAL --- */}
      {isPrivileged && viewAppointmentLetterModal && (selectedLetterAssignment || activeAssignment) && (() => {
        const letterTarget = selectedLetterAssignment || activeAssignment;
        return (
          <Modal
            open={viewAppointmentLetterModal}
            onClose={() => setViewAppointmentLetterModal(false)}
            title="Official Trainer Appointment Letter"
            size="xl"
            footer={
              <div className="flex items-center justify-between w-full gap-2 flex-wrap">
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="btn-secondary text-xs flex items-center gap-1.5"
                  >
                    <Printer size={13} /> Print Official Letter
                  </button>
                  {letterTarget.appointment_letter_id && (
                    <button
                      type="button"
                      disabled={downloadingLetterId === letterTarget.appointment_letter_id}
                      onClick={() => handleDownloadAppointmentPdf(letterTarget)}
                      className="btn-primary text-xs flex items-center gap-1.5"
                    >
                      {downloadingLetterId === letterTarget.appointment_letter_id ? <Spinner size={12} className="text-white" /> : <Download size={13} />}
                      Download Official PDF
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setViewAppointmentLetterModal(false)}
                  className="btn-secondary text-xs"
                >
                  Close
                </button>
              </div>
            }
          >
            <div className="bg-white p-6 rounded-lg border border-slate-200 space-y-5 text-slate-800 font-sans shadow-xs">
              {/* Header letterhead */}
              <div className="border-b-2 border-indigo-900 pb-4 text-center">
                <h2 className="text-lg font-black text-indigo-950 uppercase tracking-wide">
                  JAIPRAKASH HOSPITALS & RESEARCH CENTRE
                </h2>
                <p className="text-xs font-semibold text-indigo-700 tracking-wider uppercase mt-0.5">
                  Incident Management Committee (IMC) — Quality Assurance & Patient Safety
                </p>
                <p className="text-[10px] text-slate-500 mt-0.5">
                  Near Dandiapali, Rourkela, Odisha 769004 | Email: imc@jaiprakashhospitals.com
                </p>
              </div>

              {/* Reference and Date */}
              <div className="flex items-center justify-between text-xs font-bold border-b border-slate-200 pb-2">
                <div>Ref: <span className="font-mono text-indigo-900">{letterTarget.letter_reference_number || 'JPHRC/TRN'}</span></div>
                <div>Date: <span>{formatDate(letterTarget.letter_date || new Date())}</span></div>
              </div>

              {/* Recipient */}
              <div className="text-xs space-y-0.5">
                <div className="font-semibold text-slate-500">To,</div>
                <div className="font-bold text-sm text-slate-900">{letterTarget.trainer_name}</div>
                <div className="text-slate-600">{letterTarget.trainer_designation || 'Specialist / Lead Trainer'}</div>
                <div className="text-slate-600">{letterTarget.trainer_department || 'Clinical / Hospital Operations'}</div>
              </div>

              {/* Subject */}
              <div className="text-xs font-bold text-slate-900 bg-slate-50 p-2.5 rounded border border-slate-200">
                Subject: {letterTarget.letter_subject || `Trainer Appointment - Incident ${incident?.reference_id}`}
              </div>

              {/* Salutation & Body */}
              <div className="text-xs space-y-3 leading-relaxed">
                {letterTarget.letter_salutation && String(letterTarget.letter_salutation).trim() ? (
                  <p className="font-semibold">{letterTarget.letter_salutation}</p>
                ) : null}
                <div className="whitespace-pre-wrap font-normal text-slate-700">
                  {letterTarget.letter_body_text || letterTarget.training_instructions}
                </div>
              </div>

              {/* Verification and Sign-off */}
              <div className="pt-4 border-t border-slate-200 flex items-end justify-between gap-4 flex-wrap">
                <div className="flex items-center gap-3">
                  {letterTarget.letter_qr_code_url && (
                    <div className="text-center">
                      <img
                        src={letterTarget.letter_qr_code_url}
                        alt="IMS QR Code"
                        className="w-20 h-20 border border-slate-200 p-1 rounded bg-white shadow-xs"
                      />
                      <div className="text-[9px] text-slate-500 mt-1 font-mono">Scan to Verify</div>
                    </div>
                  )}
                  <div className="text-[11px] text-slate-500 max-w-xs space-y-0.5">
                    <div className="font-semibold text-slate-700">Digital Authentication</div>
                    <div>This official appointment directive is authenticated under JPHRC Clinical Governance & CAPA Protocol.</div>
                  </div>
                </div>

                <div className="text-right text-xs space-y-1">
                  <div className="font-bold text-slate-900">For Incident Management Committee</div>
                  <div className="text-[11px] text-slate-600">Convenor / Lead — Incident Management</div>
                  <div className="text-[10px] text-slate-400">Jaiprakash Hospitals & Research Centre</div>
                </div>
              </div>

              {/* CC List */}
              {(() => {
                let rawCc = [];
                if (Array.isArray(letterTarget.letter_cc_recipients)) {
                  rawCc = letterTarget.letter_cc_recipients;
                } else if (typeof letterTarget.letter_cc_recipients === 'string') {
                  try { rawCc = JSON.parse(letterTarget.letter_cc_recipients || '[]'); } catch { rawCc = []; }
                }
                const formattedCc = rawCc.map(formatCcDisplay).filter(Boolean);
                if (formattedCc.length === 0) return null;
                return (
                  <div className="pt-3 border-t border-slate-100 text-[10px] text-slate-500 space-y-0.5">
                    <div className="font-semibold text-slate-700">Carbon Copy (CC):</div>
                    <ol className="list-decimal list-inside space-y-0.5 text-slate-600">
                      {formattedCc.map((entry, idx) => (
                        <li key={idx}>{entry}</li>
                      ))}
                    </ol>
                  </div>
                );
              })()}
            </div>
          </Modal>
        );
      })()}

      <ModifyDeadlineModal
        open={Boolean(modifyDeadlineTarget)}
        onClose={() => setModifyDeadlineTarget(null)}
        title="Modify Training Allowed Days Limit"
        assigneeLabel={modifyDeadlineTarget?.trainer_name || ''}
        currentAllowedDays={modifyDeadlineTarget?.allowed_days}
        currentDueDate={modifyDeadlineTarget?.target_completion_date || modifyDeadlineTarget?.target_date}
        baseDate={modifyDeadlineTarget?.deadline_base_date || modifyDeadlineTarget?.assigned_at}
        onSubmit={handleModifyTrainerDeadline}
        isPending={isModifyingDeadline}
      />

      <ConfirmDialog
        open={closeConfirmOpen}
        onClose={() => setCloseConfirmOpen(false)}
        onConfirm={() => {
          setCloseConfirmOpen(false);
          executeManagementClose();
        }}
        title="Confirm Training Completion & Close Incident"
        message="Confirm training completion and officially close this incident file?"
        confirmLabel="Confirm & Close"
      />
    </>
  );
}
