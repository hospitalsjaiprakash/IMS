import { useState } from 'react';
import { CalendarClock, AlertTriangle } from 'lucide-react';
import { Modal, Spinner } from '../ui';
import { addDaysToIsoDate, formatDate, getTodayIstIsoDate } from '../../utils/helpers';
import toast from 'react-hot-toast';

function ModifyDeadlineModalBody({
  onClose,
  title,
  assigneeLabel,
  currentAllowedDays,
  currentDueDate,
  baseDate,
  onSubmit,
  isPending,
}) {
  const [allowedDays, setAllowedDays] = useState(() =>
    currentAllowedDays ? String(currentAllowedDays) : ''
  );
  const [reason, setReason] = useState('');

  const todayIso = getTodayIstIsoDate();
  const effectiveBase = baseDate ? String(baseDate).slice(0, 10) : todayIso;
  const parsedDays = parseInt(String(allowedDays || '').trim(), 10);
  const validNum = Number.isInteger(parsedDays) && parsedDays >= 1 && parsedDays <= 365;
  const previewDueIso = validNum ? addDaysToIsoDate(effectiveBase, parsedDays) : '';
  const isPastDue = Boolean(previewDueIso && previewDueIso < todayIso);

  const handleConfirm = async () => {
    if (!validNum) {
      toast.error('Please enter a valid number of days (1 to 365).');
      return;
    }
    if (isPastDue) {
      toast.error(`New due date (${formatDate(previewDueIso)}) cannot be in the past.`);
      return;
    }
    if (!reason.trim()) {
      toast.error('Please provide a reason for changing the allowed days limit.');
      return;
    }
    await onSubmit({ allowedDays: parsedDays, reason: reason.trim() });
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      size="md"
      footer={
        <>
          <button type="button" onClick={onClose} className="btn-secondary text-xs">
            Cancel
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={isPending || !validNum || isPastDue || !reason.trim()}
            className="btn-primary text-xs flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700"
          >
            {isPending ? <Spinner size={13} className="text-white" /> : <CalendarClock size={13} />}
            Save Updated Limit
          </button>
        </>
      }
    >
      <div className="space-y-4 text-xs">
        <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
          {assigneeLabel && (
            <p className="text-slate-700">
              <strong>Assigned To:</strong> {assigneeLabel}
            </p>
          )}
          <p className="text-slate-700">
            <strong>Current Limit:</strong> {currentAllowedDays ? `${currentAllowedDays} day(s)` : 'Not set'}
            {currentDueDate ? ` · Due: ${formatDate(currentDueDate)}` : ''}
          </p>
          <p className="text-[11px] text-slate-500">
            Countdown starts from <strong>{formatDate(effectiveBase)}</strong>. Extending an overdue deadline into the future automatically resets Reminder 1 &amp; Reminder 2.
          </p>
        </div>

        <div>
          <label className="field-label field-required text-xs">New Allowed Days (1–365)</label>
          <input
            type="number"
            min="1"
            max="365"
            value={allowedDays}
            onChange={(e) => setAllowedDays(e.target.value)}
            placeholder="e.g. 10"
            className="input text-xs font-semibold"
          />
          {previewDueIso && (
            <div
              className={`mt-2 p-2.5 rounded-lg border text-xs flex items-center gap-2 ${
                isPastDue
                  ? 'bg-rose-50 border-rose-200 text-rose-800'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-800'
              }`}
            >
              {isPastDue ? <AlertTriangle size={14} className="shrink-0" /> : <CalendarClock size={14} className="shrink-0" />}
              <span>
                {isPastDue
                  ? `Calculated due date (${formatDate(previewDueIso)}) is in the past. Please enter more days.`
                  : `New Due Date: ${formatDate(previewDueIso)}`}
              </span>
            </div>
          )}
        </div>

        <div>
          <label className="field-label field-required text-xs">Reason for Modifying Time Limit</label>
          <textarea
            rows={3}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Explain why the time limit is being extended or adjusted..."
            className="textarea text-xs"
          />
        </div>
      </div>
    </Modal>
  );
}

export default function ModifyDeadlineModal({
  open,
  onClose,
  title = 'Modify Allowed Days Limit',
  assigneeLabel = '',
  currentAllowedDays = '',
  currentDueDate = null,
  baseDate = null,
  onSubmit,
  isPending = false,
}) {
  if (!open) return null;
  return (
    <ModifyDeadlineModalBody
      key={`${currentAllowedDays}-${currentDueDate || ''}`}
      onClose={onClose}
      title={title}
      assigneeLabel={assigneeLabel}
      currentAllowedDays={currentAllowedDays}
      currentDueDate={currentDueDate}
      baseDate={baseDate}
      onSubmit={onSubmit}
      isPending={isPending}
    />
  );
}
