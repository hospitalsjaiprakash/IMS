import { useState, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Calendar, Clock, MapPin, Plus, Pencil, CheckCircle2, XCircle,
  Paperclip, Eye, Download, Trash2, Search, AlertTriangle,
  FileText, RefreshCw, Users, Sparkles
} from 'lucide-react';
import toast from 'react-hot-toast';
import { meetingsApi, attachmentsApi } from '../../api';
import { useAuthStore } from '../../store/authStore';
import { Modal, Spinner, EmptyState, Alert, AttachmentViewerModal } from '../../components/ui';
import {
  formatDate,
  formatHHMM12h,
  getTodayIstIsoDate,
  getApiErrorMessage,
} from '../../utils/helpers';

const MAX_MINUTES_FILES = 5;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const ALLOWED_EXTS = new Set(['.pdf', '.jpg', '.jpeg', '.png', '.webp']);

const STATUS_META = {
  scheduled: { label: 'Scheduled', cls: 'bg-blue-50 text-blue-700 border-blue-200' },
  rescheduled: { label: 'Rescheduled', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
  completed: { label: 'Completed', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  cancelled: { label: 'Cancelled', cls: 'bg-rose-50 text-rose-700 border-rose-200' },
};

const TABS = [
  { key: 'upcoming', label: 'Upcoming / Active' },
  { key: 'completed', label: 'Completed' },
  { key: 'cancelled', label: 'Cancelled' },
  { key: 'all', label: 'All Meetings' },
];

function getNowIstHHMM() {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const h = parts.find((p) => p.type === 'hour')?.value || '00';
  const m = parts.find((p) => p.type === 'minute')?.value || '00';
  return `${h}:${m}`;
}

function isFutureIst(dateStr, startHHMM) {
  if (!dateStr || !startHHMM) return false;
  const today = getTodayIstIsoDate();
  if (dateStr > today) return true;
  if (dateStr < today) return false;
  return startHHMM.slice(0, 5) > getNowIstHHMM();
}

function hhmmToMinutes(val) {
  if (!val) return 0;
  const [h, m] = String(val).slice(0, 5).split(':').map((n) => parseInt(n, 10) || 0);
  return h * 60 + m;
}

function formatIsoOnly(val) {
  if (!val) return '';
  const s = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export default function ImcMeetingsPage() {
  const { user } = useAuthStore();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();

  const isImcConvenor =
    user?.role === 'imc' && Boolean(user?.isImcLead || user?.is_imc_lead);

  const [activeTab, setActiveTab] = useState('upcoming');
  const [search, setSearch] = useState('');

  // Schedule / Edit modal state (auto-open if navigated with ?schedule=1 as Convenor)
  const [editorOpen, setEditorOpen] = useState(
    () => isImcConvenor && searchParams.get('schedule') === '1'
  );
  const [editingMeeting, setEditingMeeting] = useState(null);
  const [title, setTitle] = useState('');
  const [meetingDate, setMeetingDate] = useState('');
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');
  const [venue, setVenue] = useState('');
  const [agenda, setAgenda] = useState('');
  const [editReason, setEditReason] = useState('');

  // Complete / Manage Minutes modal state
  const [minutesTarget, setMinutesTarget] = useState(null); // { mode: 'complete' | 'edit', meeting }
  const [meetingNotes, setMeetingNotes] = useState('');
  const [selectedFiles, setSelectedFiles] = useState([]);

  // Cancel modal state
  const [cancelTarget, setCancelTarget] = useState(null);
  const [cancelReason, setCancelReason] = useState('');

  // Delete minutes file confirmation state
  const [deleteFileTarget, setDeleteFileTarget] = useState(null); // { meeting, att }

  // Viewer modal state
  const [viewerFile, setViewerFile] = useState(null);
  const [viewerOpen, setViewerOpen] = useState(false);

  const [submitting, setSubmitting] = useState(false);

  const {
    data,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: ['imc-meetings'],
    queryFn: () => meetingsApi.list({ status: 'all' }).then((r) => r.data),
    staleTime: 10000,
    refetchInterval: 30000,
  });

  const allMeetings = useMemo(() => data?.meetings || [], [data?.meetings]);
  const counts = data?.counts || {
    all: 0,
    upcoming: 0,
    awaitingCompletion: 0,
    active: 0,
    completed: 0,
    cancelled: 0,
  };

  // Filter & sort client-side for instant tab switching & search
  const visibleMeetings = useMemo(() => {
    let list = [...allMeetings];
    if (activeTab === 'upcoming') {
      list = list.filter((m) => ['scheduled', 'rescheduled'].includes(m.status));
      list.sort((a, b) => {
        if (Boolean(a.is_awaiting_completion) !== Boolean(b.is_awaiting_completion)) {
          return a.is_awaiting_completion ? -1 : 1;
        }
        const dc = formatIsoOnly(a.meeting_date).localeCompare(formatIsoOnly(b.meeting_date));
        if (dc !== 0) return dc;
        return String(a.start_time || '').localeCompare(String(b.start_time || ''));
      });
    } else if (activeTab === 'completed') {
      list = list.filter((m) => m.status === 'completed');
    } else if (activeTab === 'cancelled') {
      list = list.filter((m) => m.status === 'cancelled');
    }

    const q = search.trim().toLowerCase();
    if (q) {
      list = list.filter((m) => {
        const hay = `${m.meeting_ref || ''} ${m.title || ''} ${m.venue || ''} ${m.agenda || ''} ${m.meeting_notes || ''}`.toLowerCase();
        return hay.includes(q);
      });
    }
    return list;
  }, [allMeetings, activeTab, search]);

  // Live non-blocking overlap detection in Schedule / Edit modal
  const liveOverlaps = useMemo(() => {
    if (!editorOpen || !meetingDate || !startTime) return [];
    const newStart = hhmmToMinutes(startTime);
    const newEnd = endTime ? hhmmToMinutes(endTime) : newStart + 60;
    if (endTime && newEnd <= newStart) return [];

    return allMeetings.filter((m) => {
      if (!['scheduled', 'rescheduled'].includes(m.status)) return false;
      if (editingMeeting && m.id === editingMeeting.id) return false;
      if (formatIsoOnly(m.meeting_date) !== meetingDate) return false;
      const existStart = hhmmToMinutes(m.start_time);
      const existEnd = m.end_time ? hhmmToMinutes(m.end_time) : existStart + 60;
      return newStart < existEnd && existStart < newEnd;
    });
  }, [editorOpen, meetingDate, startTime, endTime, allMeetings, editingMeeting]);

  const invalidateMeetings = () => {
    queryClient.invalidateQueries({ queryKey: ['imc-meetings'] });
    queryClient.invalidateQueries({ queryKey: ['upcoming-imc-meetings'] });
    queryClient.invalidateQueries({ queryKey: ['notifications'] });
  };

  const clearScheduleQueryParam = () => {
    if (searchParams.get('schedule')) {
      const next = new URLSearchParams(searchParams);
      next.delete('schedule');
      setSearchParams(next, { replace: true });
    }
  };

  const openScheduleModal = () => {
    setEditingMeeting(null);
    setTitle('');
    setMeetingDate('');
    setStartTime('');
    setEndTime('');
    setVenue('');
    setAgenda('');
    setEditReason('');
    setEditorOpen(true);
  };

  const openEditModal = (mtg) => {
    setEditingMeeting(mtg);
    setTitle(mtg.title || '');
    setMeetingDate(formatIsoOnly(mtg.meeting_date));
    setStartTime(String(mtg.start_time || '').slice(0, 5));
    setEndTime(mtg.end_time ? String(mtg.end_time).slice(0, 5) : '');
    setVenue(mtg.venue || '');
    setAgenda(mtg.agenda || '');
    setEditReason('');
    setEditorOpen(true);
  };

  const closeEditorModal = () => {
    setEditorOpen(false);
    setEditingMeeting(null);
    clearScheduleQueryParam();
  };

  const openCompleteModal = (mtg) => {
    setMinutesTarget({ mode: 'complete', meeting: mtg });
    setMeetingNotes('');
    setSelectedFiles([]);
  };

  const openEditMinutesModal = (mtg) => {
    setMinutesTarget({ mode: 'edit', meeting: mtg });
    setMeetingNotes(mtg.meeting_notes || '');
    setSelectedFiles([]);
  };

  const handleSaveMeeting = async () => {
    const cleanTitle = title.trim();
    const cleanVenue = venue.trim();
    const cleanAgenda = agenda.trim();

    if (!cleanTitle || !meetingDate || !startTime || !cleanVenue || !cleanAgenda) {
      toast.error('Please fill in Meeting Title, Date, Start Time, Venue, and Agenda.');
      return;
    }
    if (endTime && endTime <= startTime) {
      toast.error('End time must be after start time.');
      return;
    }
    if (!isFutureIst(meetingDate, startTime)) {
      toast.error('Meeting date and start time must be in the future (IST).');
      return;
    }

    setSubmitting(true);
    try {
      if (editingMeeting) {
        const res = await meetingsApi.update(editingMeeting.id, {
          title: cleanTitle,
          meetingDate,
          startTime,
          endTime: endTime || null,
          venue: cleanVenue,
          agenda: cleanAgenda,
          reason: editReason.trim() || undefined,
        });
        toast.success(res.data?.message || 'IMC meeting updated.');
      } else {
        const res = await meetingsApi.schedule({
          title: cleanTitle,
          meetingDate,
          startTime,
          endTime: endTime || null,
          venue: cleanVenue,
          agenda: cleanAgenda,
        });
        toast.success(res.data?.message || 'IMC meeting scheduled.');
      }
      closeEditorModal();
      invalidateMeetings();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Failed to save IMC meeting.'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleMinutesFileSelection = (fileList) => {
    const picked = Array.from(fileList || []);
    if (picked.length === 0) return;

    const existingCount =
      minutesTarget?.mode === 'edit'
        ? (Array.isArray(minutesTarget.meeting?.attachments) ? minutesTarget.meeting.attachments.length : 0)
        : 0;
    const remainingSlots = Math.max(0, MAX_MINUTES_FILES - existingCount);

    if (picked.length > remainingSlots) {
      toast.error(
        remainingSlots === 0
          ? `Maximum ${MAX_MINUTES_FILES} minutes files already attached. Remove a file first to upload another.`
          : `You can add at most ${remainingSlots} more file(s) (maximum ${MAX_MINUTES_FILES} files per meeting).`
      );
      return;
    }

    for (const f of picked) {
      const ext = `.${String(f.name || '').split('.').pop()?.toLowerCase() || ''}`;
      if (!ALLOWED_EXTS.has(ext)) {
        toast.error(`"${f.name}" is not allowed. Upload PDF, JPG, PNG, or WebP files only.`);
        return;
      }
      if (f.size > MAX_FILE_BYTES) {
        toast.error(`"${f.name}" exceeds the 2 MB file size limit.`);
        return;
      }
    }

    setSelectedFiles(picked);
  };

  const handleSaveMinutes = async () => {
    if (!minutesTarget?.meeting) return;
    setSubmitting(true);
    try {
      const fd = new FormData();
      fd.append('meetingNotes', meetingNotes.trim());
      selectedFiles.forEach((f) => fd.append('attachments', f));

      if (minutesTarget.mode === 'complete') {
        const res = await meetingsApi.complete(minutesTarget.meeting.id, fd);
        toast.success(res.data?.message || 'Meeting marked as completed.');
      } else {
        const res = await meetingsApi.updateMinutes(minutesTarget.meeting.id, fd);
        toast.success(res.data?.message || 'Meeting minutes updated.');
      }
      setMinutesTarget(null);
      setMeetingNotes('');
      setSelectedFiles([]);
      invalidateMeetings();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Failed to save meeting minutes.'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmDeleteFile = async () => {
    if (!deleteFileTarget) return;
    const { meeting, att } = deleteFileTarget;
    setSubmitting(true);
    try {
      const res = await meetingsApi.deleteMinutesFile(meeting.id, att.id);
      toast.success(res.data?.message || 'Minutes file removed.');
      // Keep the Manage Minutes modal synced if open for the same meeting
      if (minutesTarget?.meeting?.id === meeting.id && res.data?.meeting) {
        setMinutesTarget((prev) => (prev ? { ...prev, meeting: res.data.meeting } : null));
      }
      setDeleteFileTarget(null);
      invalidateMeetings();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Failed to remove minutes file.'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelMeeting = async () => {
    if (!cancelTarget) return;
    if (!cancelReason.trim()) {
      toast.error('Please enter a reason for cancelling this meeting.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await meetingsApi.cancel(cancelTarget.id, { reason: cancelReason.trim() });
      toast.success(res.data?.message || 'IMC meeting cancelled.');
      setCancelTarget(null);
      setCancelReason('');
      invalidateMeetings();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Failed to cancel IMC meeting.'));
    } finally {
      setSubmitting(false);
    }
  };

  const handlePreviewAttachment = async (att) => {
    try {
      const res = await attachmentsApi.getPreviewUrl(att.id);
      if (res.data?.url) {
        setViewerFile({ url: res.data.url, name: att.original_filename, mimeType: att.mime_type });
        setViewerOpen(true);
      }
    } catch {
      toast.error('Failed to preview file.');
    }
  };

  const handleDownloadAttachment = async (att) => {
    try {
      const res = await attachmentsApi.getDownloadUrl(att.id);
      if (res.data?.url) {
        window.open(res.data.url, '_blank', 'noopener,noreferrer');
      }
    } catch {
      toast.error('Failed to download file.');
    }
  };

  const todayIst = getTodayIstIsoDate();

  const existingModalFiles =
    minutesTarget?.mode === 'edit' && Array.isArray(minutesTarget.meeting?.attachments)
      ? minutesTarget.meeting.attachments
      : [];
  const remainingFileSlots = Math.max(0, MAX_MINUTES_FILES - existingModalFiles.length);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Spinner size={32} />
      </div>
    );
  }

  if (isError) {
    return (
      <div className="space-y-4">
        <Alert
          type="error"
          title="Unable to load IMC Meetings"
          message={getApiErrorMessage(error, 'There was a problem loading IMC committee meetings.')}
        />
        <button type="button" onClick={() => refetch()} className="btn-secondary inline-flex items-center gap-2">
          <RefreshCw size={15} /> Retry
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="page-header flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="page-title flex items-center gap-2.5">
            <Calendar size={24} className="text-indigo-600" />
            IMC Committee Meetings
          </h1>
          <p className="page-subtitle">
            Schedule and manage offline (in-person) committee sessions, notices, and meeting minutes.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => refetch()}
            className="btn-secondary text-xs flex items-center gap-1.5"
            title="Refresh meetings"
          >
            <RefreshCw size={14} /> Refresh
          </button>
          {isImcConvenor && (
            <button
              type="button"
              onClick={openScheduleModal}
              className="btn-primary text-xs flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700"
            >
              <Plus size={15} /> Schedule Meeting
            </button>
          )}
        </div>
      </div>

      {/* Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="card p-4 border-l-4 border-l-indigo-500">
          <p className="text-xs font-medium text-slate-500">Upcoming</p>
          <p className="text-2xl font-bold text-slate-900 mt-1">{counts.upcoming}</p>
          <p className="text-[11px] text-slate-400 mt-0.5">Scheduled / Rescheduled</p>
        </div>
        <div className={`card p-4 border-l-4 ${counts.awaitingCompletion > 0 ? 'border-l-amber-500 bg-amber-50/40' : 'border-l-slate-300'}`}>
          <p className="text-xs font-medium text-slate-500">Awaiting Completion</p>
          <p className={`text-2xl font-bold mt-1 ${counts.awaitingCompletion > 0 ? 'text-amber-700' : 'text-slate-900'}`}>
            {counts.awaitingCompletion}
          </p>
          <p className="text-[11px] text-slate-400 mt-0.5">Past date, pending closure</p>
        </div>
        <div className="card p-4 border-l-4 border-l-emerald-500">
          <p className="text-xs font-medium text-slate-500">Completed</p>
          <p className="text-2xl font-bold text-slate-900 mt-1">{counts.completed}</p>
          <p className="text-[11px] text-slate-400 mt-0.5">Sessions concluded</p>
        </div>
        <div className="card p-4 border-l-4 border-l-rose-400">
          <p className="text-xs font-medium text-slate-500">Cancelled</p>
          <p className="text-2xl font-bold text-slate-900 mt-1">{counts.cancelled}</p>
          <p className="text-[11px] text-slate-400 mt-0.5">Cancelled with reason</p>
        </div>
      </div>

      {/* Info Banner */}
      <div className="p-3.5 rounded-xl bg-indigo-50/70 border border-indigo-200/80 text-xs text-indigo-900 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Users size={15} className="text-indigo-600 shrink-0" />
          <span>
            Every scheduled, rescheduled, or cancelled meeting automatically notifies <strong>all active IMC Committee members</strong> (Email + In-App) with a 1-day-before 08:00 AM IST reminder.
          </span>
        </div>
        {!isImcConvenor && (
          <span className="text-[11px] font-semibold bg-white text-indigo-700 px-2.5 py-1 rounded-full border border-indigo-200">
            View-Only Access · Managed by IMC Lead / Convenor
          </span>
        )}
      </div>

      {/* Filter Bar */}
      <div className="card p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {TABS.map((tab) => {
            const tabCount =
              tab.key === 'upcoming'
                ? counts.active
                : tab.key === 'completed'
                  ? counts.completed
                  : tab.key === 'cancelled'
                    ? counts.cancelled
                    : counts.all;
            const isSelected = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setActiveTab(tab.key)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors flex items-center gap-1.5 ${
                  isSelected
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold ${
                    isSelected ? 'bg-white/20 text-white' : 'bg-white text-slate-600'
                  }`}
                >
                  {tabCount}
                </span>
              </button>
            );
          })}
        </div>

        <div className="relative w-full md:w-72">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search ref, title, venue, agenda..."
            className="input pl-9 text-xs w-full"
          />
        </div>
      </div>

      {/* Meetings List */}
      {visibleMeetings.length === 0 ? (
        <div className="card py-12">
          <EmptyState
            icon={Calendar}
            title={
              search
                ? 'No meetings match your search'
                : activeTab === 'upcoming'
                  ? 'No upcoming IMC meetings scheduled'
                  : `No ${activeTab === 'all' ? '' : `${activeTab} `}meetings found`
            }
            message={
              isImcConvenor && activeTab === 'upcoming' && !search
                ? 'Click "Schedule Meeting" to invite all active IMC Committee members to an in-person session.'
                : 'Meetings scheduled by the IMC Lead / Convenor will appear here.'
            }
            action={
              isImcConvenor && activeTab === 'upcoming' && !search ? (
                <button
                  type="button"
                  onClick={openScheduleModal}
                  className="btn-primary text-xs inline-flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700"
                >
                  <Plus size={14} /> Schedule Meeting
                </button>
              ) : null
            }
          />
        </div>
      ) : (
        <div className="space-y-4">
          {visibleMeetings.map((mtg) => {
            const meta = STATUS_META[mtg.status] || STATUS_META.scheduled;
            const isActive = ['scheduled', 'rescheduled'].includes(mtg.status);
            const isAwaiting = Boolean(mtg.is_awaiting_completion);
            const timeRange = mtg.end_time
              ? `${formatHHMM12h(mtg.start_time)} – ${formatHHMM12h(mtg.end_time)}`
              : formatHHMM12h(mtg.start_time);
            const mtgAttachments = Array.isArray(mtg.attachments) ? mtg.attachments : [];

            return (
              <div
                key={mtg.id}
                className={`card p-5 space-y-3.5 transition-shadow hover:shadow-md ${
                  isAwaiting ? 'border-amber-300 bg-amber-50/20' : ''
                }`}
              >
                {/* Top row: ref, badges, title, actions */}
                <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono text-xs font-bold text-indigo-700 bg-indigo-50 border border-indigo-200 px-2.5 py-0.5 rounded-md">
                        {mtg.meeting_ref}
                      </span>
                      <span className={`text-[11px] font-bold uppercase px-2.5 py-0.5 rounded-full border ${meta.cls}`}>
                        {meta.label}
                      </span>
                      {isAwaiting && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-bold uppercase px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300">
                          <AlertTriangle size={11} /> Awaiting Completion
                        </span>
                      )}
                      {mtg.reminder_1d_sent_at && isActive && (
                        <span className="text-[10px] font-medium text-blue-700 bg-blue-50 border border-blue-200 px-2 py-0.5 rounded-full">
                          1-Day Reminder Sent
                        </span>
                      )}
                    </div>

                    <h2 className="text-base font-bold text-slate-900 leading-snug">
                      {mtg.title}
                    </h2>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-600 pt-0.5">
                      <span className="inline-flex items-center gap-1.5 font-medium text-slate-800">
                        <Calendar size={14} className="text-indigo-500" />
                        {formatDate(mtg.meeting_date)}
                      </span>
                      <span className="inline-flex items-center gap-1.5 font-medium text-slate-800">
                        <Clock size={14} className="text-indigo-500" />
                        {timeRange} IST
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <MapPin size={14} className="text-indigo-500" />
                        {mtg.venue}
                      </span>
                    </div>
                  </div>

                  {/* Strictly Convenor-only actions */}
                  {isImcConvenor && (
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {isActive && (
                        <>
                          <button
                            type="button"
                            onClick={() => openEditModal(mtg)}
                            className="btn-secondary py-1.5 px-3 text-xs flex items-center gap-1.5"
                          >
                            <Pencil size={13} /> Reschedule / Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => openCompleteModal(mtg)}
                            className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-1.5 shadow-2xs"
                          >
                            <CheckCircle2 size={13} /> Mark Completed
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setCancelTarget(mtg);
                              setCancelReason('');
                            }}
                            className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 flex items-center gap-1.5"
                          >
                            <XCircle size={13} /> Cancel
                          </button>
                        </>
                      )}
                      {mtg.status === 'completed' && (
                        <button
                          type="button"
                          onClick={() => openEditMinutesModal(mtg)}
                          className="btn-secondary py-1.5 px-3 text-xs flex items-center gap-1.5 text-indigo-700 border-indigo-200 hover:bg-indigo-50"
                        >
                          <FileText size={13} /> Edit Notes / Minutes ({mtgAttachments.length}/{MAX_MINUTES_FILES})
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Agenda */}
                <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-3 text-xs text-slate-700">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">Agenda</p>
                  <p className="whitespace-pre-wrap leading-relaxed">{mtg.agenda}</p>
                </div>

                {/* Reschedule / Update Note */}
                {mtg.reschedule_reason && mtg.status !== 'cancelled' && (
                  <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
                    <strong>Update / Reschedule Note:</strong> {mtg.reschedule_reason}
                  </div>
                )}

                {/* Cancellation Reason */}
                {mtg.status === 'cancelled' && mtg.cancel_reason && (
                  <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-900">
                    <strong>Cancellation Reason:</strong> {mtg.cancel_reason}
                    {mtg.cancelled_by_name ? ` — Cancelled by ${mtg.cancelled_by_name}` : ''}
                  </div>
                )}

                {/* Meeting Notes & Minutes Attachments */}
                {(mtg.meeting_notes || mtgAttachments.length > 0) && (
                  <div className="p-3.5 rounded-xl bg-emerald-50/60 border border-emerald-200 space-y-2.5">
                    {mtg.meeting_notes && (
                      <div className="text-xs text-emerald-950">
                        <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 mb-1">
                          Meeting Notes / Minutes
                        </p>
                        <p className="whitespace-pre-wrap leading-relaxed">{mtg.meeting_notes}</p>
                      </div>
                    )}

                    {mtgAttachments.length > 0 && (
                      <div className="space-y-1.5">
                        <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 flex items-center gap-1">
                          <Paperclip size={11} /> Minutes Files ({mtgAttachments.length}/{MAX_MINUTES_FILES})
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {mtgAttachments.map((att) => (
                            <div
                              key={att.id}
                              className="inline-flex items-center gap-2 bg-white border border-emerald-200 rounded-lg px-2.5 py-1.5 text-xs shadow-2xs"
                            >
                              <Paperclip size={12} className="text-emerald-600 shrink-0" />
                              <span className="font-medium text-slate-800 max-w-[200px] truncate" title={att.original_filename}>
                                {att.original_filename}
                              </span>
                              <span className="text-[10px] text-slate-400">({formatBytes(att.file_size)})</span>
                              <button
                                type="button"
                                onClick={() => handlePreviewAttachment(att)}
                                className="p-1 text-indigo-600 hover:bg-indigo-50 rounded"
                                title="Preview file"
                              >
                                <Eye size={13} />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDownloadAttachment(att)}
                                className="p-1 text-emerald-700 hover:bg-emerald-50 rounded"
                                title="Download file"
                              >
                                <Download size={13} />
                              </button>
                              {isImcConvenor && (
                                <button
                                  type="button"
                                  onClick={() => setDeleteFileTarget({ meeting: mtg, att })}
                                  className="p-1 text-rose-600 hover:bg-rose-50 rounded"
                                  title="Remove minutes file"
                                >
                                  <Trash2 size={13} />
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Footer audit info */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400 pt-1 border-t border-slate-100">
                  <span>
                    Scheduled by <strong className="text-slate-600">{mtg.scheduled_by_name || 'IMC Convenor'}</strong>
                    {mtg.completed_by_name ? ` · Completed by ${mtg.completed_by_name}` : ''}
                  </span>
                  <span>Updated {formatDate(mtg.updated_at || mtg.created_at)}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* SCHEDULE / RESCHEDULE MODAL */}
      <Modal
        open={editorOpen}
        onClose={closeEditorModal}
        title={
          editingMeeting
            ? `Reschedule / Edit Meeting (${editingMeeting.meeting_ref})`
            : 'Schedule Offline IMC Committee Meeting'
        }
        size="lg"
        footer={
          <>
            <button type="button" onClick={closeEditorModal} className="btn-secondary text-xs">
              Close
            </button>
            <button
              type="button"
              onClick={handleSaveMeeting}
              disabled={submitting}
              className="btn-primary text-xs bg-indigo-600 hover:bg-indigo-700 flex items-center gap-1.5"
            >
              {submitting ? <Spinner size={13} className="text-white" /> : <Sparkles size={13} />}
              {editingMeeting ? 'Save & Notify IMC Members' : 'Schedule & Notify IMC Members'}
            </button>
          </>
        }
      >
        <div className="space-y-4 text-xs">
          <div className="p-3 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-900 leading-relaxed">
            {editingMeeting ? (
              <span>
                Changing <strong>Date, Time, or Venue</strong> marks this meeting as <strong>Rescheduled</strong>, resets the 1-day reminder, and emails all active IMC members with Old vs. New details. Changing only <strong>Title or Agenda</strong> keeps the status as-is and notifies IMC members of the update.
              </span>
            ) : (
              <span>
                An automatic meeting reference (e.g., <code>IMC/MTG/2026/001</code>) will be assigned, and <strong>all active IMC Committee members</strong> will be notified immediately by Email and In-App alert.
              </span>
            )}
          </div>

          <div>
            <label className="field-label field-required text-xs">Meeting Title / Subject</label>
            <input
              type="text"
              maxLength={200}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Monthly IMC Case Review & Quality Audit"
              className="input text-xs"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="field-label field-required text-xs">Meeting Date (IST)</label>
              <input
                type="date"
                min={todayIst}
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

          {/* Non-blocking overlap warning */}
          {liveOverlaps.length > 0 && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 flex items-start gap-2.5">
              <AlertTriangle size={16} className="text-amber-600 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-bold">Heads up — Time Overlap Detected</p>
                <p>
                  Another active IMC meeting is already scheduled around this time on {formatDate(meetingDate)}. You can still proceed if intentional:
                </p>
                <ul className="list-disc pl-4 space-y-0.5">
                  {liveOverlaps.map((ov) => (
                    <li key={ov.id}>
                      <strong>{ov.meeting_ref}</strong> — {ov.title} ({formatHHMM12h(ov.start_time)}
                      {ov.end_time ? ` – ${formatHHMM12h(ov.end_time)}` : ''} IST at {ov.venue})
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          <div>
            <label className="field-label field-required text-xs">Venue / Location</label>
            <input
              type="text"
              value={venue}
              onChange={(e) => setVenue(e.target.value)}
              placeholder="e.g. Board Room, 2nd Floor Administrative Block"
              className="input text-xs"
            />
          </div>

          <div>
            <label className="field-label field-required text-xs">Meeting Agenda</label>
            <textarea
              rows={3}
              value={agenda}
              onChange={(e) => setAgenda(e.target.value)}
              placeholder="Outline key discussion points, cases to review, or decisions needed..."
              className="textarea text-xs"
            />
          </div>

          {editingMeeting && (
            <div>
              <label className="field-label text-xs">Reason / Note for Update (Optional)</label>
              <input
                type="text"
                value={editReason}
                onChange={(e) => setEditReason(e.target.value)}
                placeholder="e.g. Shifted to accommodate clinical rounds"
                className="input text-xs"
              />
            </div>
          )}
        </div>
      </Modal>

      {/* COMPLETE / MANAGE MINUTES MODAL */}
      <Modal
        open={Boolean(minutesTarget)}
        onClose={() => {
          setMinutesTarget(null);
          setSelectedFiles([]);
        }}
        title={
          minutesTarget?.mode === 'complete'
            ? `Mark Meeting Completed (${minutesTarget.meeting.meeting_ref})`
            : `Edit Notes & Minutes (${minutesTarget?.meeting?.meeting_ref || ''})`
        }
        size="lg"
        footer={
          <>
            <button
              type="button"
              onClick={() => {
                setMinutesTarget(null);
                setSelectedFiles([]);
              }}
              className="btn-secondary text-xs"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSaveMinutes}
              disabled={submitting}
              className="btn-primary text-xs bg-emerald-600 hover:bg-emerald-700 flex items-center gap-1.5"
            >
              {submitting ? <Spinner size={13} className="text-white" /> : <CheckCircle2 size={13} />}
              {minutesTarget?.mode === 'complete' ? 'Confirm Completed' : 'Save Minutes'}
            </button>
          </>
        }
      >
        <div className="space-y-4 text-xs">
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-slate-700">
            <p className="font-semibold text-slate-900">{minutesTarget?.meeting?.title}</p>
            <p className="text-[11px] text-slate-500 mt-0.5">
              {minutesTarget?.mode === 'complete'
                ? 'Notes and minutes files are optional — you can also add or update them anytime later. No email/notification is sent when saving minutes.'
                : 'You can update the meeting notes, upload additional minutes files (up to 5 total), or remove mistakenly uploaded files. No email/notification is sent.'}
            </p>
          </div>

          <div>
            <label className="field-label text-xs">Meeting Notes / Summary of Minutes (Optional)</label>
            <textarea
              rows={4}
              value={meetingNotes}
              onChange={(e) => setMeetingNotes(e.target.value)}
              placeholder="Key decisions taken, attendance summary, or action points..."
              className="textarea text-xs"
            />
          </div>

          {minutesTarget?.mode === 'edit' && existingModalFiles.length > 0 && (
            <div className="space-y-1.5">
              <label className="field-label text-xs">
                Currently Attached Minutes ({existingModalFiles.length}/{MAX_MINUTES_FILES})
              </label>
              <div className="space-y-1.5">
                {existingModalFiles.map((att) => (
                  <div
                    key={att.id}
                    className="flex items-center justify-between gap-2 p-2 rounded-lg bg-slate-50 border border-slate-200"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <Paperclip size={13} className="text-emerald-600 shrink-0" />
                      <span className="font-medium text-slate-800 truncate">{att.original_filename}</span>
                      <span className="text-[10px] text-slate-400">({formatBytes(att.file_size)})</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setDeleteFileTarget({ meeting: minutesTarget.meeting, att })}
                      className="text-rose-600 hover:bg-rose-50 px-2 py-1 rounded text-[11px] font-semibold flex items-center gap-1 shrink-0"
                    >
                      <Trash2 size={12} /> Remove
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div>
            <label className="field-label text-xs">
              {minutesTarget?.mode === 'complete'
                ? `Attach Minutes Files (Optional — up to ${MAX_MINUTES_FILES} PDF/Image files, 2 MB max each)`
                : remainingFileSlots > 0
                  ? `Upload Additional Minutes Files (${remainingFileSlots} slot${remainingFileSlots !== 1 ? 's' : ''} remaining — PDF/Image, 2 MB max each)`
                  : `File Limit Reached (${MAX_MINUTES_FILES}/${MAX_MINUTES_FILES} files attached)`}
            </label>
            {remainingFileSlots > 0 ? (
              <input
                type="file"
                multiple
                accept=".pdf,.jpg,.jpeg,.png,.webp"
                onChange={(e) => handleMinutesFileSelection(e.target.files)}
                className="block w-full text-xs text-slate-600 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-indigo-50 file:text-indigo-700 hover:file:bg-indigo-100"
              />
            ) : (
              <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-2.5">
                Remove an existing minutes file above if you want to upload a replacement.
              </p>
            )}
            {selectedFiles.length > 0 && (
              <div className="mt-2 space-y-1">
                {selectedFiles.map((f, idx) => (
                  <div key={`${f.name}-${idx}`} className="text-[11px] text-emerald-700 flex items-center gap-1.5">
                    <Paperclip size={11} /> {f.name} ({formatBytes(f.size)})
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </Modal>

      {/* CANCEL MEETING MODAL */}
      <Modal
        open={Boolean(cancelTarget)}
        onClose={() => {
          setCancelTarget(null);
          setCancelReason('');
        }}
        title={`Cancel IMC Meeting (${cancelTarget?.meeting_ref || ''})`}
        size="md"
        footer={
          <>
            <button
              type="button"
              onClick={() => {
                setCancelTarget(null);
                setCancelReason('');
              }}
              className="btn-secondary text-xs"
            >
              Keep Meeting
            </button>
            <button
              type="button"
              onClick={handleCancelMeeting}
              disabled={submitting || !cancelReason.trim()}
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white flex items-center gap-1.5"
            >
              {submitting ? <Spinner size={13} className="text-white" /> : <XCircle size={13} />}
              Confirm Cancellation
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-900">
            Cancelling <strong>{cancelTarget?.meeting_ref} — {cancelTarget?.title}</strong> will immediately notify all active IMC Committee members by Email and In-App alert.
          </div>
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

      {/* DELETE MINUTES FILE CONFIRMATION MODAL */}
      <Modal
        open={Boolean(deleteFileTarget)}
        onClose={() => setDeleteFileTarget(null)}
        title="Remove Minutes File"
        size="sm"
        footer={
          <>
            <button type="button" onClick={() => setDeleteFileTarget(null)} className="btn-secondary text-xs">
              Cancel
            </button>
            <button
              type="button"
              onClick={handleConfirmDeleteFile}
              disabled={submitting}
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-rose-600 hover:bg-rose-700 text-white flex items-center gap-1.5"
            >
              {submitting ? <Spinner size={13} className="text-white" /> : <Trash2 size={13} />}
              Remove File
            </button>
          </>
        }
      >
        <p className="text-xs text-slate-600 leading-relaxed">
          Are you sure you want to permanently remove{' '}
          <strong className="text-slate-900">{deleteFileTarget?.att?.original_filename}</strong> from{' '}
          <strong className="text-slate-900">{deleteFileTarget?.meeting?.meeting_ref}</strong>? This action is recorded in the Audit Log.
        </p>
      </Modal>

      {/* ATTACHMENT VIEWER MODAL */}
      <AttachmentViewerModal
        open={viewerOpen}
        onClose={() => {
          setViewerOpen(false);
          setViewerFile(null);
        }}
        file={viewerFile}
      />
    </div>
  );
}
