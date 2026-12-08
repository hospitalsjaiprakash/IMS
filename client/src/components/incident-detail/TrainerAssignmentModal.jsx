import { useState, useEffect, useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { GraduationCap, CheckSquare, Square, Users, Eye, FileText } from 'lucide-react';
import { Modal, Spinner, Alert } from '../ui';
import { trainersApi, lettersApi } from '../../api';
import { addDaysToIsoDate, formatDate, getApiErrorMessage, getTodayIstIsoDate } from '../../utils/helpers';
import ResponsibleEmployeePicker from './ResponsibleEmployeePicker';
import CcEmployeePicker from './CcEmployeePicker';
import HospitalLetterhead from './HospitalLetterhead';
import toast from 'react-hot-toast';

export default function TrainerAssignmentModal({
  show,
  onClose,
  incident,
  responsibleEmployees = [],
  onSuccess
}) {
  const queryClient = useQueryClient();
  const [selectedTrainer, setSelectedTrainer] = useState([]);
  const [selectedTraineeIds, setSelectedTraineeIds] = useState([]);
  const [topic, setTopic] = useState('');
  const [allowedDays, setAllowedDays] = useState('');
  const [refNumber, setRefNumber] = useState('');
  const [letterDate, setLetterDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [letterSubject, setLetterSubject] = useState('');
  const [letterBody, setLetterBody] = useState('');
  const [ccRecipients, setCcRecipients] = useState([]);
  const [qrCodeUrl, setQrCodeUrl] = useState('');
  const [incidentUrl, setIncidentUrl] = useState('');
  const [activeTab, setActiveTab] = useState('editor'); // 'editor' | 'preview'
  const [isLoadingMeta, setIsLoadingMeta] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const loadTrainerLetterMeta = useCallback(async (trainerEmpId) => {
    if (!incident?.id || !trainerEmpId) return;
    setIsLoadingMeta(true);
    try {
      const res = await lettersApi.getDefaults(incident.id, {
        employeeId: trainerEmpId,
        category: 'trainer'
      });
      const def = res.data;
      if (def) {
        setRefNumber((prev) => prev || def.referenceNumber || def.refNumber || '');
        setLetterDate((prev) => prev || def.letterDate || new Date().toISOString().split('T')[0]);
        if (def.qrCodeUrl || def.qrCodeData) {
          setQrCodeUrl(def.qrCodeUrl || def.qrCodeData);
        }
        if (def.incidentUrl) {
          setIncidentUrl(def.incidentUrl);
        }
      }
    } catch (err) {
      console.error('Failed to load trainer appointment metadata:', err);
    } finally {
      setIsLoadingMeta(false);
    }
  }, [incident]);

  // Reset all written fields completely blank whenever modal opens
  useEffect(() => {
    if (!show) {
      setSelectedTrainer([]);
      setTopic('');
      setAllowedDays('');
      setRefNumber('');
      setLetterDate(new Date().toISOString().split('T')[0]);
      setLetterSubject('');
      setLetterBody('');
      setCcRecipients([]);
      setQrCodeUrl('');
      setActiveTab('editor');
      return;
    }

    setActiveTab('editor');
    setTopic('');
    setAllowedDays('');
    setRefNumber('');
    setLetterDate(new Date().toISOString().split('T')[0]);
    setLetterSubject('');
    setLetterBody('');
    setCcRecipients([]);
    setQrCodeUrl('');

    if (responsibleEmployees.length > 0) {
      const trainingMandatedEmps = responsibleEmployees.filter(e =>
        e.needs_training ||
        (Array.isArray(e.outcomes) && e.outcomes.some(o => o.toLowerCase().includes('training') || o.toLowerCase().includes('counselling')))
      );
      if (trainingMandatedEmps.length > 0) {
        setSelectedTraineeIds(trainingMandatedEmps.map(e => e.employee_id || e.emp_id || e.id));
      } else {
        setSelectedTraineeIds(responsibleEmployees.map(e => e.employee_id || e.emp_id || e.id));
      }
    }
  }, [show, responsibleEmployees]);

  const handleTrainerSelect = (list) => {
    const nextList = list.slice(-1);
    setSelectedTrainer(nextList);
    const chosen = nextList[0];
    if (chosen) {
      const lookupId = chosen.employee_id || chosen.emp_id || chosen.id;
      if (lookupId) {
        loadTrainerLetterMeta(lookupId);
      }
    }
  };

  const toggleTrainee = (empId) => {
    if (selectedTraineeIds.includes(empId)) {
      if (selectedTraineeIds.length === 1) {
        toast.error('At least one trainee must be assigned.');
        return;
      }
      setSelectedTraineeIds(selectedTraineeIds.filter(id => id !== empId));
    } else {
      setSelectedTraineeIds([...selectedTraineeIds, empId]);
    }
  };

  const handleSubmit = async () => {
    if (selectedTrainer.length === 0) {
      toast.error('Please search and select a trainer.');
      return;
    }
    if (!topic.trim()) {
      toast.error('Please specify the training topic.');
      return;
    }
    const parsedAllowedDays = parseInt(String(allowedDays || '').trim(), 10);
    if (!Number.isInteger(parsedAllowedDays) || parsedAllowedDays < 1 || parsedAllowedDays > 365) {
      toast.error('Please enter Allowed Days to complete training (1 to 365).');
      return;
    }
    if (!letterSubject.trim()) {
      toast.error('Please enter the appointment letter subject.');
      return;
    }
    if (!letterBody.trim()) {
      toast.error('Please enter the appointment letter content.');
      return;
    }

    const trainerUser = selectedTrainer[0];
    const trainerId = trainerUser.id || trainerUser.employee_id;

    const chosenTrainees = responsibleEmployees.filter(e =>
      selectedTraineeIds.includes(e.employee_id || e.emp_id || e.id)
    );

    const traineeName = chosenTrainees.map(t => t.full_name || t.name).join(', ') || 'Concerned Staff';
    const traineeDept = [...new Set(chosenTrainees.map(t => t.department_name || t.department).filter(Boolean))].join(', ');
    const traineeDesig = [...new Set(chosenTrainees.map(t => t.designation).filter(Boolean))].join(', ');
    const primaryTraineeId = chosenTrainees[0]?.employee_id || chosenTrainees[0]?.id || 'COHORT';

    setIsSubmitting(true);
    try {
      await trainersApi.assignTrainer(incident.id, {
        trainerId,
        trainingTopic: topic.trim(),
        allowedDays: parsedAllowedDays,
        referenceNumber: refNumber.trim() || undefined,
        letterDate,
        letterSubject: letterSubject.trim(),
        letterBody,
        traineeEmployeeId: primaryTraineeId,
        traineeName,
        traineeDepartment: traineeDept,
        traineeDesignation: traineeDesig,
        traineeIds: selectedTraineeIds,
        ccRecipients
      });

      toast.success('Trainer successfully assigned. Appointment letter dispatched.');
      queryClient.invalidateQueries({ queryKey: ['incident', String(incident?.id)] });
      queryClient.invalidateQueries({ queryKey: ['incidents'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] });
      if (onSuccess) onSuccess();
      onClose();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Failed to assign trainer.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const trainerObj = selectedTrainer[0] || {};
  const parsedDaysPreview = parseInt(String(allowedDays || '').trim(), 10);
  const validAllowedDays = Number.isInteger(parsedDaysPreview) && parsedDaysPreview >= 1 && parsedDaysPreview <= 365;
  const calculatedDueIso = validAllowedDays ? addDaysToIsoDate(getTodayIstIsoDate(), parsedDaysPreview) : '';

  return (
    <Modal
      open={show}
      onClose={onClose}
      title="Assign Dedicated Trainer & Draft Appointment Letter"
      size="full"
      footer={
        <div className="flex items-center justify-between w-full">
          <button
            type="button"
            onClick={() => setActiveTab(activeTab === 'editor' ? 'preview' : 'editor')}
            className="btn-secondary text-xs flex items-center gap-1.5"
          >
            {activeTab === 'editor' ? <Eye size={14} /> : <FileText size={14} />}
            {activeTab === 'editor' ? 'Preview Official Letterhead' : 'Back to Editor'}
          </button>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="btn-secondary text-xs">
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSubmit}
              disabled={
                isSubmitting ||
                selectedTrainer.length === 0 ||
                !topic.trim() ||
                !validAllowedDays ||
                !letterSubject.trim() ||
                !letterBody.trim()
              }
              className="btn-primary text-xs flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700"
            >
              {isSubmitting ? <Spinner size={14} className="text-white" /> : <GraduationCap size={14} />}
              Confirm Assignment &amp; Dispatch Letter
            </button>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        <Alert
          type="info"
          message="Management has mandated corrective training. Select the trainer and draft the official appointment letter manually before dispatching."
        />

        {/* Tab Toggle */}
        <div className="flex border-b border-slate-200">
          <button
            type="button"
            onClick={() => setActiveTab('editor')}
            className={`px-4 py-2 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 ${
              activeTab === 'editor'
                ? 'border-indigo-600 text-indigo-700'
                : 'border-transparent text-slate-500 hover:text-slate-700'
            }`}
          >
            <FileText size={14} /> Assignment &amp; Letter Editor
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('preview')}
            className={`px-4 py-2 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 ${
              activeTab === 'preview'
                ? 'border-indigo-600 text-indigo-700'
                : 'border-transparent text-slate-500 hover:text-slate-700'
            }`}
          >
            <Eye size={14} /> Official Hospital Letterhead Preview
          </button>
        </div>

        {activeTab === 'editor' && (
          <div className="space-y-4">
            {/* Trainees Roster Selection */}
            {responsibleEmployees.length > 0 && (
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
                <label className="field-label text-xs flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-slate-800 font-bold">
                    <Users size={14} className="text-indigo-600" />
                    Select Trainee(s) to Undergo Training ({selectedTraineeIds.length} of {responsibleEmployees.length})
                  </span>
                  <span className="text-[10px] text-slate-500">
                    Staff involved in incident
                  </span>
                </label>

                <div className="space-y-1.5">
                  {responsibleEmployees.map(emp => {
                    const idVal = emp.employee_id || emp.emp_id || emp.id;
                    const isChecked = selectedTraineeIds.includes(idVal);
                    const isTrainingMandated = emp.needs_training || (Array.isArray(emp.outcomes) && emp.outcomes.some(o => o.toLowerCase().includes('training') || o.toLowerCase().includes('counselling')));

                    return (
                      <button
                        key={idVal}
                        type="button"
                        onClick={() => toggleTrainee(idVal)}
                        className={`w-full flex items-center justify-between p-2 rounded-lg border text-left transition-all ${
                          isChecked
                            ? 'bg-white border-indigo-300 shadow-2xs'
                            : 'bg-slate-100/60 border-slate-200 opacity-70'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          {isChecked ? (
                            <CheckSquare size={16} className="text-indigo-600 shrink-0" />
                          ) : (
                            <Square size={16} className="text-slate-400 shrink-0" />
                          )}
                          <div>
                            <span className="font-semibold text-xs text-slate-900">
                              {emp.full_name || emp.name}
                            </span>
                            <span className="text-[10px] text-slate-500 ml-1.5 font-mono">
                              ({emp.emp_id || emp.employee_id || 'ID'})
                            </span>
                            <p className="text-[10px] text-slate-500">
                              {[emp.designation, emp.department_name || emp.department].filter(Boolean).join(' • ')}
                            </p>
                          </div>
                        </div>
                        {isTrainingMandated ? (
                          <span className="text-[10px] font-semibold text-emerald-800 bg-emerald-50 border border-emerald-300 px-2 py-0.5 rounded">
                            Training Mandated
                          </span>
                        ) : (
                          <span className="text-[10px] font-semibold text-slate-600 bg-slate-100 border border-slate-200 px-2 py-0.5 rounded">
                            Involved Staff
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Trainer Selector */}
            <div>
              <ResponsibleEmployeePicker
                label="Search & Select Dedicated Trainer"
                required
                requireRegistered
                selected={selectedTrainer}
                onChange={handleTrainerSelect}
                placeholder="Search educator, senior consultant, coordinator, or trainer name..."
              />
              {trainerObj?.status === 'noticePeriod' && (
                <div className="mt-2 p-2.5 rounded-lg bg-amber-50 border border-amber-300 text-xs text-amber-900 font-medium">
                  <strong>Notice Period Warning:</strong> {trainerObj.full_name || trainerObj.name} is currently serving a notice period
                  {trainerObj.notice_period_end_date ? ` (ending ${String(trainerObj.notice_period_end_date).slice(0, 10)})` : ''}. Please verify they will remain available through the target completion date.
                </div>
              )}
            </div>

            {isLoadingMeta && (
              <div className="p-2.5 text-center text-xs text-indigo-600 flex items-center justify-center gap-2 bg-indigo-50/50 rounded-xl">
                <Spinner size={14} /> Loading appointment letter reference number...
              </div>
            )}

            {/* Training Topic & Mandatory Allowed Days (Auto-Calculates Due Date — F3.1 A) */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="md:col-span-2">
                <label className="field-label field-required text-xs">Training Topic / Module</label>
                <input
                  type="text"
                  value={topic}
                  onChange={e => setTopic(e.target.value)}
                  className="input text-xs font-semibold"
                  placeholder="Enter training topic / module manually..."
                />
              </div>
              <div>
                <label className="field-label field-required text-xs">Allowed Days to Complete Training</label>
                <input
                  type="number"
                  min="1"
                  max="365"
                  value={allowedDays}
                  onChange={e => setAllowedDays(e.target.value)}
                  placeholder="e.g. 7"
                  className="input text-xs font-semibold"
                />
                <span className="text-[10px] mt-1 block font-medium text-indigo-700">
                  {calculatedDueIso
                    ? `Due Date: ${formatDate(calculatedDueIso)} (countdown starts on dispatch)`
                    : 'Enter 1–365 days; due date calculates automatically.'}
                </span>
              </div>
            </div>

            {/* Letter Reference & Date */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="field-label text-xs">Appointment Letter Reference Number</label>
                <input
                  type="text"
                  value={refNumber}
                  onChange={e => setRefNumber(e.target.value)}
                  className="input font-mono text-xs"
                  placeholder="JPHRC/TRN/2026/001"
                />
              </div>
              <div>
                <label className="field-label text-xs">Letter Date</label>
                <input
                  type="date"
                  value={letterDate}
                  onChange={e => setLetterDate(e.target.value)}
                  className="input text-xs"
                />
              </div>
            </div>

            {/* Manual Appointment Letter Subject */}
            <div>
              <label className="field-label field-required text-xs">Appointment Letter Subject</label>
              <input
                type="text"
                value={letterSubject}
                onChange={e => setLetterSubject(e.target.value)}
                className="input text-xs font-semibold"
                placeholder="Enter appointment letter subject manually..."
              />
            </div>

            {/* Manual Appointment Letter Body (Salutation Included in Body) */}
            <div>
              <label className="field-label field-required text-xs flex items-center justify-between flex-wrap gap-1">
                <span>Appointment Letter Body Content</span>
                <span className="text-[11px] font-normal text-slate-400">
                  Include salutation (e.g., Dear Doctor, / Dear Name,) directly in the body
                </span>
              </label>
              <textarea
                value={letterBody}
                onChange={e => setLetterBody(e.target.value)}
                rows={9}
                className="textarea font-sans text-xs leading-relaxed"
                placeholder={'Dear [Trainer Name / Doctor],\n\nWrite the complete trainer appointment letter content here...'}
              />
            </div>

            <CcEmployeePicker
              label="Copy Forwarded To (CC Staff — Optional)"
              selected={ccRecipients}
              onChange={setCcRecipients}
              excludeIds={selectedTrainer.flatMap(t => [t.id, t.employee_id, t.emp_id].filter(Boolean))}
            />
          </div>
        )}

        {activeTab === 'preview' && (
          <HospitalLetterhead
            refNumber={refNumber || `JPHRC/TRN/${new Date().getFullYear()}/001`}
            letterDate={letterDate}
            recipientName={trainerObj.full_name || trainerObj.name || '[Select Trainer]'}
            recipientEmpNo={trainerObj.employee_id || trainerObj.emp_id || ''}
            recipientDepartment={trainerObj.department || trainerObj.department_name || ''}
            recipientDesignation={trainerObj.designation || ''}
            subject={letterSubject}
            salutation=""
            bodyContent={letterBody || 'No appointment letter content written yet. Switch to Editor tab to write content.'}
            contextBanner={
              <>
                <strong>Incident Context:</strong> {incident?.reference_id} • Occurred on {formatDate(incident?.incident_date)}
              </>
            }
            status="approved"
            ccList={ccRecipients}
            qrCodeUrl={qrCodeUrl}
            verifyUrl={incidentUrl || `${window.location.origin}/incidents/${incident?.id}`}
            maxDeskHeightClass="max-h-[70vh]"
          />
        )}
      </div>
    </Modal>
  );
}
