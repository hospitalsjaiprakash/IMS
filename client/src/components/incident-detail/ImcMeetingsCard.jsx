import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  Calendar, Clock, MapPin, Plus, RefreshCw, CheckCircle2,
  XCircle, FileText, Paperclip, Users, Download
} from 'lucide-react';
import { Modal, Spinner } from '../ui';
import { meetingsApi, attachmentsApi } from '../../api';
import { formatDate, formatHHMM12h, getApiErrorMessage, getTodayIstIsoDate } from '../../utils/helpers';
import FileUploadArea from './FileUploadArea';
import toast from 'react-hot-toast';

const PRE_DEPT_FEEDBACK_STATUSES = new Set([
  'submitted',
  'with_hod',
  'with_hod_and_imc',
  'redirect_requested',
]);
const TERMINAL_STATUSES = new Set(['resolved', 'closed', 'withdrawn', 'locked']);

const STATUS_BADGE_MAP = {
  scheduled: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  rescheduled: 'bg-amber-50 text-amber-800 border-amber-200',
  completed: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  cancelled: 'bg-rose-50 text-rose-700 border-rose-200',
};

export default function ImcMeetingsCard({ incident, meetings = [], user, onRefetch, onViewAttachment }) {
  const queryClient = useQueryClient();

  const isPrivileged = ['imc', 'head_management', 'system_admin'].includes(user?.role);
  // Strictly IMC Lead / Convenor ONLY (F1.1 A — System Admin cannot schedule/reschedule/complete/cancel)
  const isStrictConvenor = Boolean(user?.role === 'imc' && (user?.is_imc_lead || user?.isImcLead));

  const [showScheduleModal, setShowScheduleModal] = useState(false);
  const [rescheduleTarget, setRescheduleTarget] = useState(null);
  const [completeTarget, setCompleteTarget] = useState(null);
  const [cancelTarget, setCancelTarget] = useState(null);

  const [meetingDate, setMeetingDate] = useState('');
  const [startTime, setStartTime] = useState('11:00');
  const [endTime, setEndTime] = useState('');
  const [venue, setVenue] = useState('');
  const [agenda, setAgenda] = useState('');
  const [rescheduleReason, setRescheduleReason] = useState('');
  const [meetingNotes, setMeetingNotes] = useState('');
  const [minutesFiles, setMinutesFiles] = useState([]);
  const [cancelReason, setCancelReason] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  if (!isPrivileged) return null;

  const isPreDeptFeedback = PRE_DEPT_FEEDBACK_STATUSES.has(incident?.status);
  const isTerminal = TERMINAL_STATUSES.has(incident?.status);
  const canScheduleNew = isStrictConvenor && !isPreDeptFeedback && !isTerminal;

  // Hide card completely before dept feedback unless historical meetings exist
  if (isPreDeptFeedback && meetings.length === 0) {
    return null;
  }
  if (isTerminal && meetings.length === 0) {
    return null;
  }

  const invalidateAll = () => {
    queryClient.invalidateQueries({ queryKey: ['incident', String(incident?.id)] });
    queryClient.invalidateQueries({ queryKey: ['upcoming-imc-meetings'] });
    if (onRefetch) onRefetch();
  };

  const openScheduleModal = () => {
    setMeetingDate(getTodayIstIsoDate());
    setStartTime('11:00');
    setEndTime('');
    setVenue('');
    setAgenda('');
    setShowScheduleModal(true);
  };

  const openRescheduleModal = (mtg) => {
    setMeetingDate(mtg.meeting_date ? String(mtg.meeting_date).slice(0, 10) : getTodayIstIsoDate());
    setStartTime(mtg.start_time ? String(mtg.start_time).slice(0, 5) : '11:00');
    setEndTime(mtg.end_time ? String(mtg.end_time).slice(0, 5) : '');
    setVenue(mtg.venue || '');
    setAgenda(mtg.agenda || '');
    setRescheduleReason('');
    setRescheduleTarget(mtg);
  };

  const openCompleteModal = (mtg) => {
    setMeetingNotes('');
    setMinutesFiles([]);
    setCompleteTarget(mtg);
  };

  const openCancelModal = (mtg) => {
    setCancelReason('');
    setCancelTarget(mtg);
  };

  const handleSchedule = async () => {
    if (!meetingDate || !startTime || !venue.trim() || !agenda.trim()) {
      toast.error('Please enter date, start time, venue, and agenda.');
      return;
    }
    setIsSubmitting(true);
    try {
      const res = await meetingsApi.schedule(incident.id, {
        meetingDate,
        startTime,
        endTime: endTime.trim() || null,
        venue: venue.trim(),
        agenda: agenda.trim(),
      });
      toast.success(res.data?.message || 'IMC Committee meeting scheduled.');
      setShowScheduleModal(false);
      invalidateAll();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Failed to schedule IMC meeting.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleReschedule = async () => {
    if (!rescheduleTarget) return;
    if (!meetingDate || !startTime || !venue.trim() || !agenda.trim()) {
      toast.error('Please enter updated date, start time, venue, and agenda.');
      return;
    }
    setIsSubmitting(true);
    try {
      const res = await meetingsApi.reschedule(incident.id, rescheduleTarget.id, {
        meetingDate,
        startTime,
        endTime: endTime.trim() || null,
        venue: venue.trim(),
        agenda: agenda.trim(),
        reason: rescheduleReason.trim() || null,
      });
      toast.success(res.data?.message || 'Meeting rescheduled.');
      setRescheduleTarget(null);
      invalidateAll();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Failed to reschedule meeting.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleComplete = async () => {
    if (!completeTarget) return;
    setIsSubmitting(true);
    try {
      const fd = new FormData();
      if (meetingNotes.trim()) fd.append('meetingNotes', meetingNotes.trim());
      minutesFiles.forEach((f) => fd.append('attachments', f));
      const res = await meetingsApi.complete(incident.id, completeTarget.id, fd);
      toast.success(res.data?.message || 'Meeting marked as completed.');
      setCompleteTarget(null);
      invalidateAll();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Failed to complete meeting.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCancel = async () => {
    if (!cancelTarget) return;
    if (!cancelReason.trim()) {
      toast.error('Please provide a reason for cancelling the meeting.');
      return;
    }
    setIsSubmitting(true);
    try {
      const res = await meetingsApi.cancel(incident.id, cancelTarget.id, { reason: cancelReason.trim() });
      toast.success(res.data?.message || 'Meeting cancelled.');
      setCancelTarget(null);
      invalidateAll();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Failed to cancel meeting.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDownloadMinutes = async (att) => {
    try {
      const res = await attachmentsApi.getDownloadUrl(att.id);
      const url = res.data?.url;
      if (url) window.open(url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Failed to download meeting file.'));
    }
  };

  return (
    <>
      <div className="card p-5 border border-indigo-200 bg-white shadow-sm space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-indigo-100 flex items-center justify-center text-indigo-700">
              <Users size={18} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-bold text-slate-800">Offline IMC Committee Meetings</h2>
                {meetings.length > 0 && (
                  <span className="text-[11px] font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded-full">
                    {meetings.length} Meeting{meetings.length === 1 ? '' : 's'}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-500">
                In-person committee review sessions (visible only to IMC, Management &amp; System Admin)
              </p>
            </div>
          </div>

          {canScheduleNew && (
            <button
              type="button"
              onClick={openScheduleModal}
              className="btn-primary btn-sm text-xs flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 shadow-sm"
            >
              <Plus size={14} /> Schedule IMC Meeting
            </button>
          )}
        </div>

        {meetings.length === 0 ? (
          <div className="p-4 rounded-xl bg-slate-50 border border-dashed border-slate-200 text-center text-xs text-slate-500">
            No offline IMC Committee meetings scheduled for this incident yet.
            {canScheduleNew && ' Click "Schedule IMC Meeting" to notify all active IMC members.'}
          </div>
        ) : (
          <div className="space-y-3">
            {meetings.map((mtg) => {
              const isOpenMeeting = ['scheduled', 'rescheduled'].includes(mtg.status);
              const badgeCls = STATUS_BADGE_MAP[mtg.status] || 'bg-slate-100 text-slate-700 border-slate-200';
              const timeText = mtg.end_time
                ? `${formatHHMM12h(mtg.start_time)} – ${formatHHMM12h(mtg.end_time)}`
                : formatHHMM12h(mtg.start_time);

              return (
                <div
                  key={mtg.id}
                  className="p-4 rounded-xl border border-slate-200 bg-slate-50/50 space-y-2.5 text-xs"
                >
                  <div className="flex items-start justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-slate-900">Meeting #{mtg.meeting_number}</span>
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border ${badgeCls}`}>
                        {mtg.status}
                      </span>
                      {mtg.reminder_1d_sent_at && isOpenMeeting && (
                        <span className="text-[10px] text-indigo-700 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded-full font-medium">
                          1-Day Reminder Sent
                        </span>
                      )}
                    </div>

                    {isStrictConvenor && isOpenMeeting && !isTerminal && (
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <button
                          type="button"
                          onClick={() => openRescheduleModal(mtg)}
                          className="btn-secondary btn-sm text-[11px] py-1 px-2 flex items-center gap-1"
                        >
                          <RefreshCw size={11} /> Reschedule
                        </button>
                        <button
                          type="button"
                          onClick={() => openCompleteModal(mtg)}
                          className="btn-primary btn-sm text-[11px] py-1 px-2 bg-emerald-600 hover:bg-emerald-700 border-emerald-600 flex items-center gap-1"
                        >
                          <CheckCircle2 size={11} /> Mark Completed
                        </button>
                        <button
                          type="button"
                          onClick={() => openCancelModal(mtg)}
                          className="btn-secondary btn-sm text-[11px] py-1 px-2 text-rose-700 border-rose-200 hover:bg-rose-50 flex items-center gap-1"
                        >
                          <XCircle size={11} /> Cancel
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-slate-700">
                    <div className="flex items-center gap-1.5">
                      <Calendar size={13} className="text-indigo-600 shrink-0" />
                      <span><strong>Date:</strong> {formatDate(mtg.meeting_date)}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Clock size={13} className="text-indigo-600 shrink-0" />
                      <span><strong>Time:</strong> {timeText} IST</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <MapPin size={13} className="text-indigo-600 shrink-0" />
                      <span><strong>Venue:</strong> {mtg.venue}</span>
                    </div>
                  </div>

                  <div className="text-slate-700 bg-white p-2.5 rounded-lg border border-slate-200/80">
                    <strong className="text-slate-800">Agenda:</strong> {mtg.agenda}
                  </div>

                  {mtg.reschedule_reason && (
                    <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                      <strong>Reschedule Note:</strong> {mtg.reschedule_reason}
                    </p>
                  )}

                  {mtg.status === 'cancelled' && mtg.cancel_reason && (
                    <p className="text-[11px] text-rose-800 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1.5">
                      <strong>Cancellation Reason:</strong> {mtg.cancel_reason}
                      {mtg.cancelled_by_name ? ` (by ${mtg.cancelled_by_name})` : ''}
                    </p>
                  )}

                  {mtg.status === 'completed' && (
                    <div className="bg-emerald-50/60 border border-emerald-200 rounded-lg p-2.5 space-y-1.5">
                      <div className="flex items-center gap-1.5 font-semibold text-emerald-900">
                        <FileText size={13} className="text-emerald-700" />
                        Meeting Notes / Minutes
                        {mtg.completed_by_name && (
                          <span className="text-[10px] font-normal text-emerald-700">
                            · Recorded by {mtg.completed_by_name}
                          </span>
                        )}
                      </div>
                      <p className="text-slate-700 whitespace-pre-line">
                        {mtg.meeting_notes || 'Marked completed (no additional written notes).'}
                      </p>
                      {Array.isArray(mtg.attachments) && mtg.attachments.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {mtg.attachments.map((att) => (
                            <div
                              key={att.id}
                              className="inline-flex items-center gap-1.5 bg-white border border-emerald-200 rounded-md px-2 py-1 text-[11px]"
                            >
                              <Paperclip size={11} className="text-emerald-600" />
                              <button
                                type="button"
                                onClick={() => (onViewAttachment ? onViewAttachment(att) : handleDownloadMinutes(att))}
                                className="text-indigo-700 hover:underline font-medium"
                              >
                                {att.original_filename}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDownloadMinutes(att)}
                                className="text-slate-500 hover:text-slate-800"
                                title="Download file"
                              >
                                <Download size={11} />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Schedule Modal */}
      <Modal
        open={showScheduleModal}
        onClose={() => setShowScheduleModal(false)}
        title="Schedule Offline IMC Committee Meeting"
        size="md"
        footer={
          <>
            <button type="button" onClick={() => setShowScheduleModal(false)} className="btn-secondary text-xs">
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSchedule}
              disabled={isSubmitting}
              className="btn-primary text-xs bg-indigo-600 hover:bg-indigo-700 flex items-center gap-1.5"
            >
              {isSubmitting ? <Spinner size={13} className="text-white" /> : <Calendar size={13} />}
              Schedule &amp; Notify All IMC Members
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <p className="text-[11px] text-slate-600 bg-indigo-50 border border-indigo-200 rounded-lg p-2.5">
            All active IMC Committee members will immediately receive an Email &amp; In-App invitation, plus a 1-day-before 08:00 AM reminder.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="field-label field-required text-xs">Meeting Date</label>
              <input
                type="date"
                min={getTodayIstIsoDate()}
                value={meetingDate}
                onChange={(e) => setMeetingDate(e.target.value)}
                className="input text-xs"
              />
            </div>
            <div>
              <label className="field-label field-required text-xs">Start Time (IST)</label>
              <input
                type="time"
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                className="input text-xs"
              />
            </div>
            <div>
              <label className="field-label text-xs">End Time (Optional)</label>
              <input
                type="time"
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
                className="input text-xs"
              />
            </div>
          </div>
          <div>
            <label className="field-label field-required text-xs">Venue / Room</label>
            <input
              type="text"
              value={venue}
              onChange={(e) => setVenue(e.target.value)}
              placeholder="e.g. Board Room, 3rd Floor Administrative Block"
              className="input text-xs"
            />
          </div>
          <div>
            <label className="field-label field-required text-xs">Agenda / Purpose</label>
            <textarea
              rows={3}
              value={agenda}
              onChange={(e) => setAgenda(e.target.value)}
              placeholder="Specify discussion points and objective of this committee meeting..."
              className="textarea text-xs"
            />
          </div>
        </div>
      </Modal>

      {/* Reschedule Modal */}
      <Modal
        open={Boolean(rescheduleTarget)}
        onClose={() => setRescheduleTarget(null)}
        title={`Reschedule IMC Meeting #${rescheduleTarget?.meeting_number || ''}`}
        size="md"
        footer={
          <>
            <button type="button" onClick={() => setRescheduleTarget(null)} className="btn-secondary text-xs">
              Cancel
            </button>
            <button
              type="button"
              onClick={handleReschedule}
              disabled={isSubmitting}
              className="btn-primary text-xs bg-amber-600 hover:bg-amber-700 border-amber-600 flex items-center gap-1.5"
            >
              {isSubmitting ? <Spinner size={13} className="text-white" /> : <RefreshCw size={13} />}
              Save Changes &amp; Notify IMC
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2.5">
            All active IMC Committee members will be notified showing the old vs. updated meeting details, and the 1-day-before reminder will reset for the new date.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="field-label field-required text-xs">New Date</label>
              <input
                type="date"
                min={getTodayIstIsoDate()}
                value={meetingDate}
                onChange={(e) => setMeetingDate(e.target.value)}
                className="input text-xs"
              />
            </div>
            <div>
              <label className="field-label field-required text-xs">Start Time (IST)</label>
              <input
                type="time"
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                className="input text-xs"
              />
            </div>
            <div>
              <label className="field-label text-xs">End Time (Optional)</label>
              <input
                type="time"
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
                className="input text-xs"
              />
            </div>
          </div>
          <div>
            <label className="field-label field-required text-xs">Venue / Room</label>
            <input
              type="text"
              value={venue}
              onChange={(e) => setVenue(e.target.value)}
              className="input text-xs"
            />
          </div>
          <div>
            <label className="field-label field-required text-xs">Agenda / Purpose</label>
            <textarea
              rows={2}
              value={agenda}
              onChange={(e) => setAgenda(e.target.value)}
              className="textarea text-xs"
            />
          </div>
          <div>
            <label className="field-label text-xs">Reason for Rescheduling (Optional)</label>
            <input
              type="text"
              value={rescheduleReason}
              onChange={(e) => setRescheduleReason(e.target.value)}
              placeholder="e.g. Key committee member in OT"
              className="input text-xs"
            />
          </div>
        </div>
      </Modal>

      {/* Complete Modal */}
      <Modal
        open={Boolean(completeTarget)}
        onClose={() => setCompleteTarget(null)}
        title={`Mark IMC Meeting #${completeTarget?.meeting_number || ''} Completed`}
        size="md"
        footer={
          <>
            <button type="button" onClick={() => setCompleteTarget(null)} className="btn-secondary text-xs">
              Cancel
            </button>
            <button
              type="button"
              onClick={handleComplete}
              disabled={isSubmitting}
              className="btn-primary text-xs bg-emerald-600 hover:bg-emerald-700 border-emerald-600 flex items-center gap-1.5"
            >
              {isSubmitting ? <Spinner size={13} className="text-white" /> : <CheckCircle2 size={13} />}
              Confirm Completed
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <div>
            <label className="field-label text-xs">Meeting Notes / Minutes (Optional)</label>
            <textarea
              rows={4}
              value={meetingNotes}
              onChange={(e) => setMeetingNotes(e.target.value)}
              placeholder="Record key takeaways, attendance, or decisions discussed in the meeting..."
              className="textarea text-xs"
            />
          </div>
          <FileUploadArea
            label="Upload Signed Attendance / Minutes (Optional, up to 5 files)"
            hint="Max 2MB per file (PDF, JPG, PNG, WebP)"
            files={minutesFiles}
            setFiles={setMinutesFiles}
          />
        </div>
      </Modal>

      {/* Cancel Modal */}
      <Modal
        open={Boolean(cancelTarget)}
        onClose={() => setCancelTarget(null)}
        title={`Cancel IMC Meeting #${cancelTarget?.meeting_number || ''}`}
        size="sm"
        footer={
          <>
            <button type="button" onClick={() => setCancelTarget(null)} className="btn-secondary text-xs">
              Keep Meeting
            </button>
            <button
              type="button"
              onClick={handleCancel}
              disabled={isSubmitting || !cancelReason.trim()}
              className="btn-primary text-xs bg-rose-600 hover:bg-rose-700 border-rose-600 flex items-center gap-1.5"
            >
              {isSubmitting ? <Spinner size={13} className="text-white" /> : <XCircle size={13} />}
              Cancel Meeting &amp; Notify IMC
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <p className="text-slate-600">
            All active IMC Committee members will be notified by Email &amp; In-App that Meeting #{cancelTarget?.meeting_number} has been cancelled.
          </p>
          <div>
            <label className="field-label field-required text-xs">Cancellation Reason</label>
            <textarea
              rows={3}
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="Explain why this meeting is being cancelled..."
              className="textarea text-xs"
            />
          </div>
        </div>
      </Modal>
    </>
  );
}
