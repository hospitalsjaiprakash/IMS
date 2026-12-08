import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  ClipboardCheck, Clock, Upload, CheckCircle2, AlertTriangle, Paperclip, Download
} from 'lucide-react';
import { Modal, Spinner } from '../ui';
import { lettersApi, attachmentsApi } from '../../api';
import { diffIsoDaysFromTodayIst, formatDate, getApiErrorMessage } from '../../utils/helpers';
import FileUploadArea from './FileUploadArea';
import toast from 'react-hot-toast';

/**
 * Privacy-safe Follow-Up Action Card shown STRICTLY to the assigned primary letter recipient (F3.4 A, F3.8 C).
 * Preserves Portal Letter Lockdown: never displays letter reference numbers, subjects, body text, PDFs, or penalties.
 */
export default function LetterFollowupActionCard({ incident, myLetterFollowups = [], onRefetch, onViewAttachment }) {
  const queryClient = useQueryClient();
  const [activeItem, setActiveItem] = useState(null);
  const [responseText, setResponseText] = useState('');
  const [files, setFiles] = useState([]);
  const [isSubmitting, setIsSubmitting] = useState(false);

  if (!Array.isArray(myLetterFollowups) || myLetterFollowups.length === 0) {
    return null;
  }

  const openSubmitModal = (item) => {
    setResponseText(item.followup_response_text || '');
    setFiles([]);
    setActiveItem(item);
  };

  const handleSubmit = async () => {
    if (!activeItem) return;
    if (!responseText.trim()) {
      toast.error('Please enter your completion outcome / action notes.');
      return;
    }
    if (files.length === 0) {
      toast.error('Please upload at least one supporting evidence file.');
      return;
    }

    setIsSubmitting(true);
    try {
      const fd = new FormData();
      fd.append('responseText', responseText.trim());
      files.forEach((f) => fd.append('attachments', f));
      const res = await lettersApi.submitFollowupEvidence(incident.id, activeItem.followup_id, fd);
      toast.success(res.data?.message || 'Follow-up evidence submitted successfully.');
      setActiveItem(null);
      setResponseText('');
      setFiles([]);
      queryClient.invalidateQueries({ queryKey: ['incident', String(incident?.id)] });
      queryClient.invalidateQueries({ queryKey: ['incidents'] });
      if (onRefetch) onRefetch();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Failed to submit follow-up evidence.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDownload = async (att) => {
    try {
      const res = await attachmentsApi.getDownloadUrl(att.id);
      if (res.data?.url) window.open(res.data.url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Failed to download attachment.'));
    }
  };

  return (
    <>
      <div className="card p-5 border-2 border-amber-300 bg-white shadow-sm space-y-4">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-amber-100 flex items-center justify-center text-amber-700">
            <ClipboardCheck size={18} />
          </div>
          <div>
            <h2 className="text-sm font-bold text-slate-900">Action / Follow-Up Required</h2>
            <p className="text-[11px] text-slate-500">
              Submit your completion outcome and supporting evidence for the official directive emailed to you.
            </p>
          </div>
        </div>

        <div className="space-y-3">
          {myLetterFollowups.map((item) => {
            const daysDiff = diffIsoDaysFromTodayIst(item.followup_due_date);
            const canSubmit =
              ['pending', 'rework_requested'].includes(item.followup_status) &&
              !['closed', 'resolved', 'withdrawn'].includes(incident?.status);
            const isOverdue = canSubmit && daysDiff !== null && daysDiff < 0;

            return (
              <div
                key={item.followup_id}
                className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2.5 text-xs"
              >
                <div className="flex items-start justify-between gap-2 flex-wrap">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-slate-900">
                        Follow-Up Action{myLetterFollowups.length > 1 ? ` #${item.item_number}` : ''}
                      </span>

                      {item.followup_status === 'pending' && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                          Awaiting Your Submission
                        </span>
                      )}
                      {item.followup_status === 'rework_requested' && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-200">
                          Rework Requested
                        </span>
                      )}
                      {item.followup_status === 'submitted' && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-purple-100 text-purple-800 border border-purple-200">
                          Submitted — Awaiting IMC Verification
                        </span>
                      )}
                      {['verified_by_imc', 'closed'].includes(item.followup_status) && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200 inline-flex items-center gap-1">
                          <CheckCircle2 size={10} /> Verified
                        </span>
                      )}

                      {isOverdue && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-600 text-white">
                          Overdue by {Math.abs(daysDiff)} day{Math.abs(daysDiff) === 1 ? '' : 's'}
                        </span>
                      )}
                      {canSubmit && daysDiff !== null && daysDiff >= 0 && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-blue-50 text-blue-700 border border-blue-200">
                          {daysDiff === 0 ? 'Due Today' : `${daysDiff} day${daysDiff === 1 ? '' : 's'} remaining`}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-3 text-[11px] text-slate-600">
                      <span className="inline-flex items-center gap-1">
                        <Clock size={12} className="text-slate-400" />
                        <strong>Due Date:</strong> {formatDate(item.followup_due_date)}
                        {item.followup_allowed_days ? ` (${item.followup_allowed_days} days)` : ''}
                      </span>
                    </div>
                  </div>

                  {canSubmit && (
                    <button
                      type="button"
                      onClick={() => openSubmitModal(item)}
                      className="btn-primary btn-sm text-xs bg-emerald-600 hover:bg-emerald-700 border-emerald-600 flex items-center gap-1.5 shadow-sm"
                    >
                      <Upload size={13} />
                      {item.followup_status === 'rework_requested' ? 'Resubmit Follow-Up Evidence' : 'Submit Follow-Up Evidence'}
                    </button>
                  )}
                </div>

                <p className="text-slate-700 bg-white p-2.5 rounded-lg border border-slate-200">
                  <strong>Action Expected:</strong>{' '}
                  {item.followup_instructions || 'Please submit completion outcome and supporting evidence for the official directive emailed to you.'}
                </p>

                {item.followup_status === 'rework_requested' && item.followup_rework_notes && (
                  <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-900 flex items-start gap-2">
                    <AlertTriangle size={14} className="text-rose-600 shrink-0 mt-0.5" />
                    <div>
                      <strong>IMC Rework Remarks:</strong> {item.followup_rework_notes}
                    </div>
                  </div>
                )}

                {item.followup_response_text && (
                  <div className="p-2.5 rounded-lg bg-emerald-50/50 border border-emerald-200 space-y-1.5">
                    <div className="font-semibold text-emerald-900">Your Submitted Response</div>
                    <p className="text-slate-700 whitespace-pre-line">{item.followup_response_text}</p>
                    {Array.isArray(item.followup_attachments) && item.followup_attachments.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {item.followup_attachments.map((att) => (
                          <div
                            key={att.id}
                            className="inline-flex items-center gap-1.5 bg-white border border-emerald-200 rounded-md px-2 py-1 text-[11px]"
                          >
                            <Paperclip size={11} className="text-emerald-600" />
                            <button
                              type="button"
                              onClick={() => (onViewAttachment ? onViewAttachment(att) : handleDownload(att))}
                              className="text-indigo-700 hover:underline font-medium"
                            >
                              {att.original_filename}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDownload(att)}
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
      </div>

      <Modal
        open={Boolean(activeItem)}
        onClose={() => setActiveItem(null)}
        title="Submit Follow-Up Outcome & Evidence"
        size="md"
        footer={
          <>
            <button type="button" onClick={() => setActiveItem(null)} className="btn-secondary text-xs">
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSubmit}
              disabled={isSubmitting || !responseText.trim() || files.length === 0}
              className="btn-primary text-xs bg-emerald-600 hover:bg-emerald-700 border-emerald-600 flex items-center gap-1.5"
            >
              {isSubmitting ? <Spinner size={13} className="text-white" /> : <Upload size={13} />}
              Submit Evidence for IMC Review
            </button>
          </>
        }
      >
        <div className="space-y-4 text-xs">
          {activeItem?.followup_instructions && (
            <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-900">
              <strong>Action Expected:</strong> {activeItem.followup_instructions}
            </div>
          )}
          <div>
            <label className="field-label field-required text-xs">Completion Outcome &amp; Action Notes</label>
            <textarea
              rows={4}
              value={responseText}
              onChange={(e) => setResponseText(e.target.value)}
              placeholder="Describe the corrective actions completed and summarize the supporting evidence attached..."
              className="textarea text-xs"
            />
          </div>
          <FileUploadArea
            label="Supporting Evidence Files (Mandatory — up to 5 files)"
            hint="Max 2MB per file (PDF, JPG, PNG, WebP)"
            files={files}
            setFiles={setFiles}
          />
        </div>
      </Modal>
    </>
  );
}
