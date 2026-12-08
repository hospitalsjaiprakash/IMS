import { useState, useEffect, useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { FileText, Save, Eye, User, AlertTriangle, Clock } from 'lucide-react';
import { Modal, Spinner } from '../ui';
import { lettersApi } from '../../api';
import { formatDate, getApiErrorMessage } from '../../utils/helpers';
import HospitalLetterhead from './HospitalLetterhead';
import CcEmployeePicker from './CcEmployeePicker';
import toast from 'react-hot-toast';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (val) => typeof val === 'string' && UUID_REGEX.test(val.trim());

export default function LetterDraftingModal({
  show,
  onClose,
  incident,
  responsibleEmployees = [],
  initialEmployee = null,
  existingLetter = null,
  existingLetters = [],
  onSaveSuccess
}) {
  const queryClient = useQueryClient();
  const [selectedEmpId, setSelectedEmpId] = useState('');
  const [refNumber, setRefNumber] = useState('');
  const [letterDate, setLetterDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [subject, setSubject] = useState('');
  const [bodyContent, setBodyContent] = useState('');
  const [recipientEmpNo, setRecipientEmpNo] = useState('');
  const [recipientEmail, setRecipientEmail] = useState('');
  const [recipientDepartment, setRecipientDepartment] = useState('');
  const [recipientDesignation, setRecipientDesignation] = useState('');
  const [ccList, setCcList] = useState([]);
  const [requiresFollowup, setRequiresFollowup] = useState(false);
  const [followupAllowedDays, setFollowupAllowedDays] = useState('7');
  const [followupInstructions, setFollowupInstructions] = useState('');
  const [recipientIsRegistered, setRecipientIsRegistered] = useState(null);
  const [qrCodeUrl, setQrCodeUrl] = useState('');
  const [incidentUrl, setIncidentUrl] = useState('');
  const [activeTab, setActiveTab] = useState('editor'); // 'editor' | 'preview'
  const [isSaving, setIsSaving] = useState(false);
  const [isLoadingDefaults, setIsLoadingDefaults] = useState(false);

  const loadMetadataDefaults = useCallback(async (empId, { preserveRefAndDate = false } = {}) => {
    if (!incident?.id || !empId) return;
    setIsLoadingDefaults(true);
    try {
      const res = await lettersApi.getDefaults(incident.id, { employeeId: empId });
      const def = res.data;
      if (def) {
        if (!preserveRefAndDate) {
          setRefNumber(def.referenceNumber || def.refNumber || '');
          setLetterDate(def.letterDate || new Date().toISOString().split('T')[0]);
        }
        if (def.recipientEmpNo && !isUuid(def.recipientEmpNo)) {
          setRecipientEmpNo(def.recipientEmpNo);
        }
        setRecipientEmail(def.recipientEmail || '');
        setRecipientDepartment(def.recipientDepartment || '');
        setRecipientDesignation(def.recipientDesignation || '');
        if (typeof def.recipientIsRegistered === 'boolean') {
          setRecipientIsRegistered(def.recipientIsRegistered);
        }
        if (def.qrCodeUrl || def.qrCodeData) {
          setQrCodeUrl(def.qrCodeUrl || def.qrCodeData);
        }
        if (def.incidentUrl) {
          setIncidentUrl(def.incidentUrl);
        }
      }
    } catch (err) {
      console.error('Failed to load letter metadata defaults:', err);
    } finally {
      setIsLoadingDefaults(false);
    }
  }, [incident]);

  // Initialize state cleanly whenever modal opens for a new or existing draft
  useEffect(() => {
    if (!show) return;

    setActiveTab('editor');

    if (existingLetter) {
      setSelectedEmpId(existingLetter.employee_id || '');
      setRefNumber(existingLetter.ref_number || existingLetter.reference_number || '');
      setLetterDate(existingLetter.letter_date?.split('T')[0] || new Date().toISOString().split('T')[0]);
      setSubject(existingLetter.subject || '');

      // Seamlessly fold any legacy stored salutation into the top of the editable body
      const rawBody = existingLetter.body_content || existingLetter.body_text || '';
      const legacySalutation = String(existingLetter.salutation || '').trim();
      const mergedBody = legacySalutation && !rawBody.trimStart().toLowerCase().startsWith(legacySalutation.toLowerCase())
        ? `${legacySalutation}\n\n${rawBody}`
        : rawBody;
      setBodyContent(mergedBody);

      const rawEmpNo = existingLetter.recipient_emp_no || existingLetter.employee_code || existingLetter.employee_id;
      setRecipientEmpNo(rawEmpNo && !isUuid(rawEmpNo) ? rawEmpNo : '');
      setRecipientEmail(existingLetter.recipient_email || existingLetter.employee_email || '');
      setRecipientDepartment(existingLetter.recipient_department || existingLetter.employee_department || '');
      setRecipientDesignation(existingLetter.recipient_designation || existingLetter.employee_designation || '');

      setCcList(Array.isArray(existingLetter.cc_list || existingLetter.cc_recipients) ? (existingLetter.cc_list || existingLetter.cc_recipients) : []);
      setRequiresFollowup(Boolean(existingLetter.requires_followup));
      setFollowupAllowedDays(existingLetter.followup_allowed_days ? String(existingLetter.followup_allowed_days) : '7');
      setFollowupInstructions(existingLetter.followup_instructions || '');
      setRecipientIsRegistered(
        typeof existingLetter.recipient_is_registered === 'boolean'
          ? existingLetter.recipient_is_registered
          : null
      );
      setQrCodeUrl(existingLetter.qr_code_data || existingLetter.qr_code_url || '');
    } else {
      const targetEmpId = initialEmployee?.employee_id || initialEmployee?.id || responsibleEmployees[0]?.employee_id || responsibleEmployees[0]?.id || '';
      setSelectedEmpId(targetEmpId);

      const targetEmpObj = responsibleEmployees.find(e => (e.employee_id || e.id) === targetEmpId) || initialEmployee || {};
      const initialCode = targetEmpObj.emp_id || targetEmpObj.employee_code || targetEmpObj.employee_no || (targetEmpObj.employee_id && !isUuid(targetEmpObj.employee_id) ? targetEmpObj.employee_id : '');
      setRecipientEmpNo(initialCode || '');
      setRecipientEmail(targetEmpObj.email || '');
      setRecipientDepartment(targetEmpObj.department || targetEmpObj.department_name || '');
      setRecipientDesignation(targetEmpObj.designation || '');
      setRecipientIsRegistered(typeof targetEmpObj.is_registered === 'boolean' ? targetEmpObj.is_registered : null);

      setRefNumber('');
      setLetterDate(new Date().toISOString().split('T')[0]);
      setSubject('');
      setBodyContent('');
      setCcList([]);
      setRequiresFollowup(false);
      setFollowupAllowedDays('7');
      setFollowupInstructions('');
      setQrCodeUrl('');

      if (targetEmpId) {
        loadMetadataDefaults(targetEmpId);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show, existingLetter, initialEmployee, incident]);

  const handleEmployeeChange = (empId) => {
    setSelectedEmpId(empId);
    const emp = responsibleEmployees.find(e => (e.employee_id || e.id) === empId);
    if (emp) {
      const code = emp.emp_id || emp.employee_code || emp.employee_no || (emp.employee_id && !isUuid(emp.employee_id) ? emp.employee_id : '');
      setRecipientEmpNo(code || '');
      setRecipientEmail(emp.email || '');
      setRecipientDepartment(emp.department || emp.department_name || '');
      setRecipientDesignation(emp.designation || '');
      setRecipientIsRegistered(typeof emp.is_registered === 'boolean' ? emp.is_registered : null);
    } else {
      setRecipientEmpNo('');
      setRecipientEmail('');
      setRecipientDepartment('');
      setRecipientDesignation('');
      setRecipientIsRegistered(null);
    }
    if (empId) {
      loadMetadataDefaults(empId, { preserveRefAndDate: Boolean(refNumber) });
    }
  };

  const selectedEmployeeObj = responsibleEmployees.find(
    e => (e.employee_id || e.id) === selectedEmpId
  ) || {};

  // Find all letters already drafted for this specific employee
  const employeeDraftedLetters = (existingLetters || []).filter(
    l => (l.employee_id === selectedEmpId || l.recipient_name === (selectedEmployeeObj.full_name || selectedEmployeeObj.name)) && l.id !== existingLetter?.id
  );

  const handleSave = async () => {
    if (!selectedEmpId) {
      toast.error('Please select an employee for this letter.');
      return;
    }
    if (!subject.trim()) {
      toast.error('Please enter a subject.');
      return;
    }
    if (!bodyContent.trim()) {
      toast.error('Please enter the letter content.');
      return;
    }

    let parsedFollowupDays = null;
    if (requiresFollowup) {
      parsedFollowupDays = parseInt(String(followupAllowedDays || '').trim(), 10);
      if (!Number.isInteger(parsedFollowupDays) || parsedFollowupDays < 1 || parsedFollowupDays > 365) {
        toast.error('Please enter a valid number of Allowed Days (1 to 365) for follow-up action.');
        return;
      }
    }

    setIsSaving(true);
    const cleanEmpNo = recipientEmpNo || selectedEmployeeObj.emp_id || selectedEmployeeObj.employee_code || selectedEmployeeObj.employee_no || (selectedEmployeeObj.employee_id && !isUuid(selectedEmployeeObj.employee_id) ? selectedEmployeeObj.employee_id : '');

    try {
      await lettersApi.saveDraft(incident.id, {
        letterId: existingLetter?.id,
        employeeId: selectedEmpId,
        recipientName: selectedEmployeeObj.full_name || selectedEmployeeObj.name || existingLetter?.recipient_name,
        recipientEmpNo: cleanEmpNo,
        recipientEmail: recipientEmail.trim() || null,
        recipientDepartment: recipientDepartment.trim() || null,
        recipientDesignation: recipientDesignation.trim() || null,
        templateType: existingLetter?.template_type || existingLetter?.letter_type || 'manual_letter',
        letterType: existingLetter?.letter_type || existingLetter?.template_type || 'manual_letter',
        refNumber: refNumber.trim() || undefined,
        letterDate,
        subject: subject.trim(),
        salutation: null,
        bodyContent,
        penaltyAmount: null,
        penaltyAmountWords: null,
        ccList,
        requiresFollowup,
        followupAllowedDays: requiresFollowup ? parsedFollowupDays : null,
        followupInstructions: requiresFollowup ? (followupInstructions.trim() || null) : null
      });

      toast.success(existingLetter ? 'Letter draft updated.' : 'Letter draft saved successfully.');
      queryClient.invalidateQueries({ queryKey: ['incident', String(incident?.id)] });
      queryClient.invalidateQueries({ queryKey: ['incidents'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] });
      if (onSaveSuccess) onSaveSuccess();
      onClose();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Failed to save letter draft.'));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Modal
      open={show}
      onClose={onClose}
      title={existingLetter ? 'Edit Formal Letter Draft' : 'Draft Official Communication Letter'}
      size="full"
      footer={
        <div className="flex items-center justify-between w-full">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveTab(activeTab === 'editor' ? 'preview' : 'editor')}
              className="btn-secondary text-xs flex items-center gap-1.5"
            >
              {activeTab === 'editor' ? <Eye size={14} /> : <FileText size={14} />}
              {activeTab === 'editor' ? 'Preview Official Letterhead' : 'Back to Editor'}
            </button>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="btn-secondary text-xs">
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={isSaving || isLoadingDefaults}
              className="btn-primary text-xs flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700"
            >
              {isSaving ? <Spinner size={14} className="text-white" /> : <Save size={14} />}
              {existingLetter ? 'Update Draft' : 'Save Letter Draft'}
            </button>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        {/* Addressed Employee Selector */}
        <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 space-y-1.5">
          <label className="field-label field-required text-xs">Addressed Employee</label>
          <select
            value={selectedEmpId}
            onChange={(e) => handleEmployeeChange(e.target.value)}
            className="select w-full text-xs font-semibold"
            disabled={Boolean(existingLetter)}
          >
            <option value="">Select Responsible Employee...</option>
            {responsibleEmployees.map(emp => {
              const idVal = emp.employee_id || emp.id;
              const empCode = emp.emp_id || emp.employee_code || emp.employee_no || (emp.employee_id && emp.employee_id.length < 20 ? emp.employee_id : '') || '';
              return (
                <option key={idVal} value={idVal}>
                  {emp.full_name || emp.name} {empCode ? `(${empCode})` : ''} — {emp.designation || 'Staff'} ({emp.department || emp.department_name || ''})
                </option>
              );
            })}
          </select>

          {selectedEmpId && (
            <div className="pt-1 text-[11px]">
              {employeeDraftedLetters.length > 0 ? (
                <div className="text-amber-800 bg-amber-50 p-2 rounded-lg border border-amber-200 space-y-1">
                  <span className="font-semibold block">Already drafted for this employee ({employeeDraftedLetters.length}):</span>
                  <ul className="list-disc list-inside space-y-0.5 text-[10px]">
                    {employeeDraftedLetters.map(l => (
                      <li key={l.id}>
                        <strong>{l.ref_number || l.reference_number || 'Draft'}:</strong> {l.subject}
                      </li>
                    ))}
                  </ul>
                  <span className="text-[10px] text-amber-700 italic block">
                    You are drafting an additional letter for this same employee.
                  </span>
                </div>
              ) : (
                <span className="text-slate-500 text-[10px]">
                  No other letters drafted for this employee yet.
                </span>
              )}
            </div>
          )}
        </div>

        {/* Recipient Details & Email Verification Card */}
        {selectedEmpId && (
          <div className="p-3 bg-white border border-slate-200 rounded-xl space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-700 flex items-center gap-1.5">
                <User size={13} className="text-slate-500" /> Recipient Details &amp; Delivery Address
              </span>
              {!recipientEmail && (
                <span className="text-[10px] font-bold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded">
                  Email missing — enter email to enable digital dispatch
                </span>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <div>
                <label className="text-[10px] font-semibold text-slate-500 block mb-0.5">Designation</label>
                <input
                  type="text"
                  value={recipientDesignation}
                  onChange={e => setRecipientDesignation(e.target.value)}
                  className="input text-xs py-1"
                  placeholder="e.g. Staff Nurse / OT Tech"
                />
              </div>
              <div>
                <label className="text-[10px] font-semibold text-slate-500 block mb-0.5">Department</label>
                <input
                  type="text"
                  value={recipientDepartment}
                  onChange={e => setRecipientDepartment(e.target.value)}
                  className="input text-xs py-1"
                  placeholder="e.g. Critical Care / Nursing"
                />
              </div>
              <div>
                <label className="text-[10px] font-semibold text-slate-500 block mb-0.5">Email Address</label>
                <input
                  type="email"
                  value={recipientEmail}
                  onChange={e => setRecipientEmail(e.target.value)}
                  className={`input text-xs py-1 ${!recipientEmail ? 'border-amber-400 bg-amber-50/30' : ''}`}
                  placeholder="staff@jphrc.org"
                />
              </div>
            </div>
          </div>
        )}

        {isLoadingDefaults && (
          <div className="p-3 text-center text-xs text-indigo-600 flex items-center justify-center gap-2 bg-indigo-50/50 rounded-xl">
            <Spinner size={15} /> Loading employee details &amp; reference number...
          </div>
        )}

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
            <FileText size={14} /> Letter Content Editor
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

        {/* --- TAB 1: EDITOR --- */}
        {activeTab === 'editor' && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="field-label text-xs">Reference Number</label>
                <input
                  type="text"
                  value={refNumber}
                  onChange={e => setRefNumber(e.target.value)}
                  className="input font-mono text-xs"
                  placeholder="JPHRC/IMC/2026/001"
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

            <div>
              <label className="field-label field-required text-xs">Subject Line</label>
              <input
                type="text"
                value={subject}
                onChange={e => setSubject(e.target.value)}
                className="input text-xs font-semibold"
                placeholder="Enter letter subject manually..."
              />
            </div>

            <div>
              <label className="field-label field-required text-xs flex items-center justify-between flex-wrap gap-1">
                <span>Letter Body Content</span>
                <span className="text-[11px] font-normal text-slate-400">
                  Include salutation (e.g., Dear Rahul, / Dear Doctor,) directly in the body
                </span>
              </label>
              <textarea
                value={bodyContent}
                onChange={e => setBodyContent(e.target.value)}
                rows={11}
                className="textarea font-sans text-xs leading-relaxed"
                placeholder={'Dear [Name / Doctor],\n\nWrite the complete official letter content here...'}
              />
            </div>

            {/* Follow-Up Action & Evidence Tracking (Decided by IMC while drafting) */}
            <div className="p-3.5 rounded-xl border border-amber-200 bg-amber-50/40 space-y-3">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div>
                  <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                    <Clock size={14} className="text-amber-600" />
                    Follow-Up Action Required?
                  </span>
                  <p className="text-[11px] text-slate-600 mt-0.5">
                    Enable if the addressed employee must complete an action and upload evidence in IMS within a fixed number of days.
                  </p>
                </div>
                <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs font-semibold">
                  <button
                    type="button"
                    onClick={() => setRequiresFollowup(false)}
                    className={`px-3 py-1 rounded-md transition-colors ${!requiresFollowup ? 'bg-slate-800 text-white' : 'text-slate-600 hover:bg-slate-100'}`}
                  >
                    No
                  </button>
                  <button
                    type="button"
                    onClick={() => setRequiresFollowup(true)}
                    className={`px-3 py-1 rounded-md transition-colors ${requiresFollowup ? 'bg-amber-600 text-white' : 'text-slate-600 hover:bg-slate-100'}`}
                  >
                    Yes — Track Follow-Up
                  </button>
                </div>
              </div>

              {requiresFollowup && (
                <div className="space-y-3 pt-2 border-t border-amber-200/70">
                  {recipientIsRegistered === false && (
                    <div className="p-2.5 rounded-lg bg-amber-100/80 border border-amber-300 text-[11px] text-amber-950 flex items-start gap-2">
                      <AlertTriangle size={14} className="text-amber-700 shrink-0 mt-0.5" />
                      <span>
                        <strong>Employee Not Registered in IMS Yet:</strong> You can still dispatch this letter. The dispatch email and reminders will instruct them to activate their IMS account using their official HR email so they can upload follow-up evidence themselves.
                      </span>
                    </div>
                  )}
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <div>
                      <label className="field-label field-required text-xs">Allowed Days (1–365)</label>
                      <input
                        type="number"
                        min="1"
                        max="365"
                        value={followupAllowedDays}
                        onChange={(e) => setFollowupAllowedDays(e.target.value)}
                        className="input text-xs font-semibold"
                        placeholder="e.g. 7"
                      />
                      <span className="text-[10px] text-slate-500 mt-0.5 block">
                        Countdown starts once Executive Management approves &amp; dispatches this letter.
                      </span>
                    </div>
                    <div className="md:col-span-2">
                      <label className="field-label text-xs">Action / Evidence Expected (Optional — Non-Confidential)</label>
                      <input
                        type="text"
                        maxLength={500}
                        value={followupInstructions}
                        onChange={(e) => setFollowupInstructions(e.target.value)}
                        className="input text-xs"
                        placeholder="e.g. Submit signed acknowledgment & revised checklist compliance proof"
                      />
                      <span className="text-[10px] text-slate-500 mt-0.5 block">
                        Shown on the employee&apos;s portal action card without revealing locked letter contents or penalty details.
                      </span>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* CC List Management — Active Employee Search Only */}
            <CcEmployeePicker
              selected={ccList}
              onChange={setCcList}
              excludeIds={[
                selectedEmpId,
                recipientEmpNo,
                selectedEmployeeObj.employee_id,
                selectedEmployeeObj.emp_id,
                selectedEmployeeObj.id,
              ]}
            />
          </div>
        )}

        {/* --- TAB 2: LIVE LETTERHEAD PREVIEW --- */}
        {activeTab === 'preview' && (
          <HospitalLetterhead
            refNumber={refNumber}
            letterDate={letterDate}
            recipientName={selectedEmployeeObj.full_name || selectedEmployeeObj.name || existingLetter?.recipient_name}
            recipientEmpNo={
              recipientEmpNo ||
              selectedEmployeeObj.emp_id ||
              selectedEmployeeObj.employee_code ||
              selectedEmployeeObj.employee_no ||
              (selectedEmployeeObj.employee_id && !isUuid(selectedEmployeeObj.employee_id)
                ? selectedEmployeeObj.employee_id
                : '')
            }
            recipientDepartment={recipientDepartment}
            recipientDesignation={recipientDesignation}
            subject={subject}
            salutation=""
            bodyContent={bodyContent || 'No letter content written yet. Switch to Editor tab to write content.'}
            contextBanner={
              <>
                <strong>Incident Context:</strong> {incident?.reference_id} • Occurred on {formatDate(incident?.incident_date)}
              </>
            }
            status="draft"
            ccList={ccList}
            qrCodeUrl={qrCodeUrl}
            verifyUrl={incidentUrl || `${window.location.origin}/incidents/${incident?.id}`}
            maxDeskHeightClass="max-h-[70vh]"
          />
        )}
      </div>
    </Modal>
  );
}
