import { useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Scale, Search, CheckCircle2, XCircle, Sparkles, Save, RotateCcw,
  Users, UserCheck, ShieldAlert, AlertCircle
} from 'lucide-react';
import { adminApi } from '../../api';
import { Spinner, Alert } from '../ui';
import EmployeeAutocomplete from './EmployeeAutocomplete';
import { formatDateTimeIST, getApiErrorMessage } from '../../utils/helpers';
import toast from 'react-hot-toast';

export default function DesignationEligibilityTab({ masterEmployees = [], isLoadingMaster = false }) {
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState('all'); // 'all' | 'eligible' | 'not_eligible' | 'new_sync'
  const [draftChanges, setDraftChanges] = useState({}); // { [id]: boolean }

  // Individual override form
  const [overrideEmpId, setOverrideEmpId] = useState('');
  const [overrideChoice, setOverrideChoice] = useState('grant'); // 'grant' | 'deny' | 'reset'
  const [overrideReason, setOverrideReason] = useState('');

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['suo-moto-designations'],
    queryFn: () => adminApi.getSuoMotoDesignations().then((r) => r.data),
  });

  const designations = data?.designations || [];
  const overrides = data?.overrides || [];
  const summary = data?.summary || {
    totalDesignations: 0,
    eligibleDesignations: 0,
    newUnreviewedCount: 0,
    eligibleStaffCount: 0,
    overrideCount: 0,
  };

  const saveChecklistMutation = useMutation({
    mutationFn: (updates) => adminApi.updateSuoMotoDesignations(updates),
    onSuccess: (res) => {
      toast.success(res.data?.message || 'Suo Moto designation eligibility saved.');
      setDraftChanges({});
      qc.invalidateQueries({ queryKey: ['suo-moto-designations'] });
      qc.invalidateQueries({ queryKey: ['platform-hub-summary'] });
    },
    onError: (err) => toast.error(getApiErrorMessage(err, 'Failed to save eligibility checklist.')),
  });

  const overrideMutation = useMutation({
    mutationFn: ({ id, payload }) => adminApi.setUserSuoMotoOverride(id, payload),
    onSuccess: (res) => {
      toast.success(res.data?.message || 'Employee Suo Moto override updated.');
      setOverrideEmpId('');
      setOverrideReason('');
      setOverrideChoice('grant');
      qc.invalidateQueries({ queryKey: ['suo-moto-designations'] });
      qc.invalidateQueries({ queryKey: ['platform-hub-summary'] });
    },
    onError: (err) => toast.error(getApiErrorMessage(err, 'Failed to update employee override.')),
  });

  const effectiveValue = (row) =>
    Object.prototype.hasOwnProperty.call(draftChanges, row.id)
      ? draftChanges[row.id]
      : Boolean(row.is_eligible);

  const toggleDesignation = (row) => {
    const nextVal = !effectiveValue(row);
    setDraftChanges((prev) => {
      const updated = { ...prev };
      if (nextVal === Boolean(row.is_eligible)) {
        delete updated[row.id];
      } else {
        updated[row.id] = nextVal;
      }
      return updated;
    });
  };

  const pendingChangeIds = Object.keys(draftChanges);
  const newUnreviewedRows = designations.filter((d) => d.is_new_from_sync);

  const handleSaveChanges = () => {
    const updates = pendingChangeIds.map((idStr) => ({
      id: Number(idStr),
      isEligible: Boolean(draftChanges[idStr]),
    }));
    if (updates.length === 0) return;
    saveChecklistMutation.mutate(updates);
  };

  const handleMarkNewReviewed = () => {
    if (newUnreviewedRows.length === 0) return;
    const updates = newUnreviewedRows.map((row) => ({
      id: row.id,
      isEligible: effectiveValue(row),
    }));
    saveChecklistMutation.mutate(updates);
  };

  const handleOverrideSubmit = (e) => {
    e.preventDefault();
    if (!overrideEmpId.trim()) {
      toast.error('Please select an employee first.');
      return;
    }
    const overrideVal = overrideChoice === 'grant' ? true : overrideChoice === 'deny' ? false : null;
    if (overrideVal !== null && !overrideReason.trim()) {
      toast.error('Please provide a reason for granting or denying this individual override.');
      return;
    }
    overrideMutation.mutate({
      id: overrideEmpId.trim(),
      payload: { override: overrideVal, reason: overrideReason.trim() },
    });
  };

  const filteredDesignations = useMemo(() => {
    const term = search.trim().toLowerCase();
    return designations.filter((row) => {
      const isElig = effectiveValue(row);
      if (filterMode === 'eligible' && !isElig) return false;
      if (filterMode === 'not_eligible' && isElig) return false;
      if (filterMode === 'new_sync' && !row.is_new_from_sync) return false;
      if (term && !String(row.designation_name || '').toLowerCase().includes(term)) return false;
      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [designations, draftChanges, search, filterMode]);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Spinner size={32} />
      </div>
    );
  }

  if (isError) {
    return (
      <div className="space-y-4">
        <Alert
          type="error"
          title="Could not load Suo Moto Designation Eligibility"
          message={getApiErrorMessage(error, 'Failed to fetch HR designations.')}
        />
        <button type="button" onClick={() => refetch()} className="btn-secondary">
          Retry
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-in fade-in duration-200">
      {/* Explainer & Summary Banner */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-4">
        <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-lg font-bold text-slate-900 font-display flex items-center gap-2">
              <Scale size={19} className="text-amber-600" />
              Suo Moto Eligibility Checklist (In-Charge &amp; Above)
            </h2>
            <p className="text-xs text-slate-600 max-w-3xl leading-relaxed">
              Check the exact OfficePortal HR designations that represent <strong>In-Charge &amp; above</strong> leadership. Only employees with a checked designation (or an explicit individual override / governance role) can see the Suo Moto module on the Governance Hub. All unchecked designations remain hidden and blocked by default.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 flex-shrink-0">
            {pendingChangeIds.length > 0 && (
              <button
                type="button"
                onClick={() => setDraftChanges({})}
                disabled={saveChecklistMutation.isPending}
                className="btn-secondary btn-sm inline-flex items-center gap-1.5"
              >
                <RotateCcw size={13} /> Discard ({pendingChangeIds.length})
              </button>
            )}
            <button
              type="button"
              onClick={handleSaveChanges}
              disabled={pendingChangeIds.length === 0 || saveChecklistMutation.isPending}
              className="btn-primary btn-sm inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              {saveChecklistMutation.isPending ? <Spinner size={14} className="text-white" /> : <Save size={14} />}
              Save Changes {pendingChangeIds.length > 0 ? `(${pendingChangeIds.length})` : ''}
            </button>
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">HR Designations</p>
            <p className="text-xl font-black text-slate-900 mt-0.5">{summary.totalDesignations}</p>
          </div>
          <div className="rounded-xl bg-emerald-50/70 border border-emerald-200/80 p-3">
            <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-700">Checked Eligible</p>
            <p className="text-xl font-black text-emerald-800 mt-0.5">{summary.eligibleDesignations}</p>
          </div>
          <div className="rounded-xl bg-blue-50/70 border border-blue-200/80 p-3">
            <p className="text-[10px] font-bold uppercase tracking-wider text-blue-700">Eligible Active Staff</p>
            <p className="text-xl font-black text-blue-800 mt-0.5">{summary.eligibleStaffCount}</p>
          </div>
          <div className={`rounded-xl border p-3 ${summary.newUnreviewedCount > 0 ? 'bg-amber-50 border-amber-300' : 'bg-slate-50 border-slate-200/80'}`}>
            <p className={`text-[10px] font-bold uppercase tracking-wider ${summary.newUnreviewedCount > 0 ? 'text-amber-800' : 'text-slate-400'}`}>
              New From HR Sync
            </p>
            <p className={`text-xl font-black mt-0.5 ${summary.newUnreviewedCount > 0 ? 'text-amber-800' : 'text-slate-700'}`}>
              {summary.newUnreviewedCount}
            </p>
          </div>
          <div className="rounded-xl bg-indigo-50/70 border border-indigo-200/80 p-3">
            <p className="text-[10px] font-bold uppercase tracking-wider text-indigo-700">Individual Overrides</p>
            <p className="text-xl font-black text-indigo-800 mt-0.5">{summary.overrideCount}</p>
          </div>
        </div>

        {newUnreviewedRows.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-xs text-amber-900">
            <div className="flex items-center gap-2">
              <Sparkles size={15} className="text-amber-600 flex-shrink-0" />
              <span>
                <strong>{newUnreviewedRows.length} newly synced HR designation(s)</strong> default to Not Eligible. Review them below, check any that should have Suo Moto access, and save.
              </span>
            </div>
            <button
              type="button"
              onClick={handleMarkNewReviewed}
              disabled={saveChecklistMutation.isPending}
              className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs transition-colors"
            >
              Confirm &amp; Mark New Reviewed
            </button>
          </div>
        )}
      </div>

      {/* Checklist Filter & Table */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3 bg-slate-50/60">
          <div className="relative flex-1 max-w-md">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter HR designations (e.g. Incharge, Manager, HOD, Head)..."
              className="input pl-9 text-sm w-full bg-white"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { key: 'all', label: `All (${designations.length})` },
              { key: 'eligible', label: `Eligible (${summary.eligibleDesignations})` },
              { key: 'not_eligible', label: `Not Eligible (${designations.length - summary.eligibleDesignations})` },
              { key: 'new_sync', label: `New Sync (${summary.newUnreviewedCount})` },
            ].map((pill) => (
              <button
                type="button"
                key={pill.key}
                onClick={() => setFilterMode(pill.key)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                  filterMode === pill.key
                    ? 'bg-slate-900 text-white'
                    : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
                }`}
              >
                {pill.label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto max-h-[460px] overflow-y-auto">
          <table className="w-full text-left border-collapse">
            <thead className="bg-slate-50 border-b border-slate-200 sticky top-0 z-10">
              <tr className="text-[11px] uppercase tracking-wider text-slate-500 font-bold">
                <th className="py-3 pl-5 w-14">Allow</th>
                <th className="py-3 px-4">OfficePortal HR Designation</th>
                <th className="py-3 px-4 text-right">Active Staff</th>
                <th className="py-3 px-4">Access Status</th>
                <th className="py-3 pr-5">Last Reviewed</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredDesignations.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-12 text-center text-sm text-slate-400">
                    No HR designations match your current filter.
                  </td>
                </tr>
              ) : (
                filteredDesignations.map((row) => {
                  const checked = effectiveValue(row);
                  const isDirty = Object.prototype.hasOwnProperty.call(draftChanges, row.id);
                  return (
                    <tr
                      key={row.id}
                      onClick={() => toggleDesignation(row)}
                      className={`cursor-pointer transition-colors ${
                        isDirty
                          ? 'bg-amber-50/70 hover:bg-amber-50'
                          : checked
                            ? 'bg-emerald-50/30 hover:bg-emerald-50/60'
                            : 'hover:bg-slate-50'
                      }`}
                    >
                      <td className="py-3 pl-5" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleDesignation(row)}
                          aria-label={`Toggle Suo Moto eligibility for ${row.designation_name}`}
                          className="w-4 h-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                        />
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-slate-900">
                            {row.designation_name}
                          </span>
                          {row.is_new_from_sync && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-300">
                              NEW FROM HR SYNC
                            </span>
                          )}
                          {isDirty && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-100 text-blue-800 border border-blue-200">
                              Unsaved
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-right">
                        <span className="inline-flex items-center gap-1 text-xs font-bold text-slate-700 bg-slate-100 px-2.5 py-0.5 rounded-full">
                          <Users size={11} className="text-slate-400" />
                          {row.active_staff_count || 0}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        {checked ? (
                          <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 rounded-full">
                            <CheckCircle2 size={12} /> Eligible (Visible)
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-500 bg-slate-100 border border-slate-200 px-2.5 py-0.5 rounded-full">
                            <XCircle size={12} /> Hidden
                          </span>
                        )}
                      </td>
                      <td className="py-3 pr-5 text-xs text-slate-500 whitespace-nowrap">
                        {row.updated_by_name ? (
                          <div>
                            <p className="font-semibold text-slate-700">{row.updated_by_name}</p>
                            <p className="text-[10px] text-slate-400">{formatDateTimeIST(row.updated_at)}</p>
                          </div>
                        ) : (
                          <span className="text-slate-400">Default</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Individual Employee Override Section */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
        <form
          onSubmit={handleOverrideSubmit}
          className="lg:col-span-2 bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-4"
        >
          <div>
            <h3 className="text-base font-bold text-slate-900 font-display flex items-center gap-2">
              <UserCheck size={17} className="text-indigo-600" />
              Individual Employee Override
            </h3>
            <p className="text-xs text-slate-500 mt-1">
              Use for rare exceptions (e.g., an Acting In-Charge temporarily granted access, or an eligible title temporarily restricted). Every override is permanently recorded in Audit Logs.
            </p>
          </div>

          <EmployeeAutocomplete
            employees={masterEmployees}
            isLoading={isLoadingMaster}
            value={overrideEmpId}
            onChange={(empId) => setOverrideEmpId(empId)}
            label="Select Registered Employee"
            placeholder="Search by name, Employee ID, or designation..."
            accentColor="amber"
          />

          <div>
            <label className="field-label field-required font-bold">Override Action</label>
            <select
              value={overrideChoice}
              onChange={(e) => setOverrideChoice(e.target.value)}
              className="select w-full mt-1 text-sm font-semibold"
            >
              <option value="grant">Grant Suo Moto Access (Override HR Designation)</option>
              <option value="deny">Deny Suo Moto Access (Block Even If Designation Eligible)</option>
              <option value="reset">Reset to HR Designation Default</option>
            </select>
          </div>

          {overrideChoice !== 'reset' && (
            <div>
              <label className="field-label field-required font-bold">Reason (Mandatory for Audit)</label>
              <textarea
                rows={3}
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
                placeholder="e.g., Acting Ward In-Charge approved by Nursing Superintendent..."
                className="input w-full mt-1 text-sm"
                required
              />
            </div>
          )}

          <button
            type="submit"
            disabled={!overrideEmpId.trim() || overrideMutation.isPending}
            className="btn-primary w-full justify-center disabled:opacity-50"
          >
            {overrideMutation.isPending ? <Spinner size={15} className="text-white" /> : <ShieldAlert size={15} />}
            Apply Employee Override
          </button>
        </form>

        {/* Active Overrides Table */}
        <div className="lg:col-span-3 bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden flex flex-col">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50/60">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Active Individual Overrides</h3>
              <p className="text-xs text-slate-500">Employees whose Suo Moto access differs from their HR designation default</p>
            </div>
            <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
              {overrides.length} Active
            </span>
          </div>

          <div className="flex-1 overflow-x-auto">
            {overrides.length === 0 ? (
              <div className="py-14 px-6 text-center text-slate-400 space-y-2">
                <AlertCircle size={26} className="mx-auto text-slate-300" />
                <p className="text-sm font-medium text-slate-600">No individual overrides active</p>
                <p className="text-xs">All employees currently follow the HR Designation Checklist above.</p>
              </div>
            ) : (
              <table className="w-full text-left border-collapse">
                <thead className="bg-slate-50 border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-500 font-bold">
                  <tr>
                    <th className="py-3 pl-5">Employee</th>
                    <th className="py-3 px-3">Override</th>
                    <th className="py-3 px-3">Reason &amp; Audit</th>
                    <th className="py-3 pr-5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {overrides.map((ov) => (
                    <tr key={ov.id} className="hover:bg-slate-50">
                      <td className="py-3 pl-5">
                        <p className="font-bold text-slate-900">{ov.full_name}</p>
                        <p className="font-mono text-[11px] text-slate-500">
                          {ov.employee_id} &middot; {ov.designation || 'Staff'}
                        </p>
                      </td>
                      <td className="py-3 px-3">
                        {ov.suo_moto_eligibility_override ? (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                            GRANTED
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-200">
                            DENIED
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3 max-w-xs">
                        <p className="text-slate-700 leading-snug">{ov.suo_moto_eligibility_override_reason || '—'}</p>
                        <p className="text-[10px] text-slate-400 mt-0.5">
                          By {ov.override_by_name || 'Admin'} &middot; {formatDateTimeIST(ov.suo_moto_eligibility_override_at)}
                        </p>
                      </td>
                      <td className="py-3 pr-5 text-right">
                        <button
                          type="button"
                          onClick={() =>
                            overrideMutation.mutate({
                              id: ov.id,
                              payload: { override: null, reason: 'Reset to HR Designation Default' },
                            })
                          }
                          disabled={overrideMutation.isPending}
                          className="text-xs font-bold text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 px-2.5 py-1 rounded-lg transition-colors"
                        >
                          Reset
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
