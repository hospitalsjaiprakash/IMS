import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { adminApi } from '../../api';
import { Spinner, Pagination, Alert } from '../../components/ui';
import { ShieldCheck, Activity, Users, Lock } from 'lucide-react';
import { formatDateTimeIST, getTodayIstIsoDate, ROLE_CONFIG, getApiErrorMessage, getModuleMeta } from '../../utils/helpers';
import toast from 'react-hot-toast';

const ACTION_COLORS = {
  LOGIN: 'badge-green',
  INCIDENT_CREATED: 'badge-blue',
  INCIDENT_RESOLVED: 'badge-green',
  INCIDENT_CLOSED: 'badge-green',
  INCIDENT_WITHDRAWN: 'badge-gray',
  INCIDENT_REOPENED: 'badge-yellow',
  HOD_FEEDBACK_SUBMITTED: 'badge-yellow',
  IMC_FEEDBACK_SUBMITTED: 'badge-blue',
  IMC_CLAIM: 'badge-blue',
  ROLE_ASSIGNED: 'badge-purple',
  ROLE_ASSIGNED_IMC: 'badge-purple',
  IMC_ACCESS_STOPPED: 'badge-red',
  CONFIG_UPDATED: 'badge-red',
  CATEGORY_FEEDBACK_STAFF_MAPPED: 'badge-blue',
  CATEGORY_FEEDBACK_STAFF_REMOVED: 'badge-yellow',
  PRIORITY_ESCALATED: 'badge-red',
  ACCOUNT_REGISTERED: 'badge-green',
  ROLE_SWITCH: 'badge-purple',
  SUO_MOTO_DESIGNATION_ELIGIBILITY_UPDATED: 'badge-yellow',
  SUO_MOTO_USER_ELIGIBILITY_OVERRIDE: 'badge-purple',
};

function formatAuditActionLabel(action) {
  if (!action) return '';
  if (action === 'HOD_FEEDBACK_SUBMITTED') return 'DEPARTMENT FEEDBACK SUBMITTED';
  if (action === 'HOD_REMINDER_SENT') return 'DEPARTMENT FEEDBACK REMINDER SENT';
  return action.replace(/_/g, ' ');
}

export default function AdminAuditPage() {
  const [activeTab, setActiveTab] = useState('system'); // 'system' | 'role_audit'
  const [page, setPage] = useState(1);
  const [roleAuditPage, setRoleAuditPage] = useState(1);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [action, setAction] = useState('');
  const [moduleFilter, setModuleFilter] = useState('');
  const [isExporting, setIsExporting] = useState(false);

  const { data: actionOptions = [] } = useQuery({
    queryKey: ['audit-log-actions'],
    queryFn: () => adminApi.getAuditActions().then((r) => r.data || []),
  });

  const {
    data: systemAuditData,
    isLoading: isLoadingSystem,
    isError: isSystemError,
  } = useQuery({
    queryKey: ['audit-logs', page, dateFrom, dateTo, action, moduleFilter],
    queryFn: () =>
      adminApi
        .getAuditLogs({
          page,
          limit: 50,
          dateFrom,
          dateTo,
          action,
          ...(moduleFilter ? { module: moduleFilter } : {}),
        })
        .then((r) => r.data),
    enabled: activeTab === 'system',
  });

  const {
    data: roleAuditRes,
    isLoading: isLoadingRoleAudit,
    isError: isRoleAuditError,
  } = useQuery({
    queryKey: ['role-audit', roleAuditPage],
    queryFn: () => adminApi.getRoleAudit({ page: roleAuditPage, limit: 20 }).then((r) => r.data),
    enabled: activeTab === 'role_audit',
  });

  const roleAuditData = Array.isArray(roleAuditRes) ? roleAuditRes : (roleAuditRes?.logs || []);
  const roleAuditTotal = Array.isArray(roleAuditRes) ? roleAuditRes.length : (roleAuditRes?.total ?? roleAuditData.length);
  const roleAuditTotalPages = Array.isArray(roleAuditRes) ? 1 : (roleAuditRes?.totalPages || 1);

  const handleExport = async () => {
    try {
      setIsExporting(true);
      const res = await adminApi.exportAuditLogs({
        ...(action ? { action } : {}),
        ...(moduleFilter ? { module: moduleFilter } : {}),
        ...(dateFrom ? { dateFrom } : {}),
        ...(dateTo ? { dateTo } : {}),
      });
      const blob = new Blob([res.data], { type: 'text/csv;charset=utf-8;' });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `audit_logs_${getTodayIstIsoDate()}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);
      toast.success('Audit logs exported successfully');
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Failed to export audit logs'));
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="space-y-6 pb-12 w-full">
      <div>
        <h1 className="text-2xl font-black text-slate-900 font-display">Audit &amp; Governance Ledger</h1>
        <p className="text-xs text-slate-500 mt-1">
          Immutable log of authentication, incident workflow transitions, and role governance modifications
        </p>
      </div>

      {/* Header Tabs */}
      <div className="flex bg-slate-100 p-1 rounded-xl border border-slate-200 w-fit">
        <button
          type="button"
          onClick={() => {
            setActiveTab('system');
            setPage(1);
          }}
          className={`px-4 py-2 rounded-lg font-bold text-xs transition-all flex items-center gap-2 ${
            activeTab === 'system'
              ? 'bg-white text-blue-600 shadow-sm border border-slate-200/50'
              : 'text-slate-500 hover:text-slate-700 hover:bg-slate-200/50'
          }`}
        >
          <Activity size={14} /> System Activity Ledger
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('role_audit')}
          className={`px-4 py-2 rounded-lg font-bold text-xs transition-all flex items-center gap-2 ${
            activeTab === 'role_audit'
              ? 'bg-white text-indigo-600 shadow-sm border border-slate-200/50'
              : 'text-slate-500 hover:text-slate-700 hover:bg-slate-200/50'
          }`}
        >
          <Lock size={14} /> Role Governance History
        </button>
      </div>

      {/* TAB 1: SYSTEM ACTIVITY LEDGER */}
      {activeTab === 'system' && (
        <div className="space-y-4 animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-sm flex flex-wrap items-center gap-3">
            <select
              value={moduleFilter}
              onChange={(e) => {
                setModuleFilter(e.target.value);
                setPage(1);
              }}
              className="select w-44 font-semibold text-xs py-2"
            >
              <option value="">All Modules</option>
              <option value="ims">IMS</option>
              <option value="suo_moto">Suo Moto</option>
              <option value="grievance">Grievance</option>
              <option value="platform">Platform / System</option>
            </select>

            <select
              value={action}
              onChange={(e) => {
                setAction(e.target.value);
                setPage(1);
              }}
              className="select w-64 font-semibold text-xs py-2"
            >
              <option value="">All Event Actions</option>
              {actionOptions.map((a) => (
                <option key={a} value={a}>
                  {formatAuditActionLabel(a)}
                </option>
              ))}
            </select>

            <div className="flex items-center gap-2 bg-slate-50 px-3 py-1.5 rounded-xl border border-slate-200">
              <span className="text-xs font-bold text-slate-500">From</span>
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => {
                  setDateFrom(e.target.value);
                  setPage(1);
                }}
                className="bg-transparent text-xs font-medium outline-none"
              />
            </div>

            <div className="flex items-center gap-2 bg-slate-50 px-3 py-1.5 rounded-xl border border-slate-200">
              <span className="text-xs font-bold text-slate-500">To</span>
              <input
                type="date"
                value={dateTo}
                onChange={(e) => {
                  setDateTo(e.target.value);
                  setPage(1);
                }}
                className="bg-transparent text-xs font-medium outline-none"
              />
            </div>

            {(action || moduleFilter || dateFrom || dateTo) && (
              <button
                type="button"
                onClick={() => {
                  setAction('');
                  setModuleFilter('');
                  setDateFrom('');
                  setDateTo('');
                  setPage(1);
                }}
                className="text-xs font-bold text-blue-600 hover:underline px-2"
              >
                Reset
              </button>
            )}

            <div className="ml-auto flex items-center gap-2">
              {typeof systemAuditData?.total === 'number' && (
                <span className="text-xs font-bold text-slate-500 bg-slate-100 px-3 py-1.5 rounded-xl border border-slate-200">
                  {systemAuditData.total.toLocaleString()} logged events
                </span>
              )}
              <button
                type="button"
                onClick={handleExport}
                disabled={isExporting}
                className="btn-primary py-1.5 px-3 text-xs flex items-center gap-1.5 bg-slate-800 hover:bg-slate-700 disabled:opacity-50"
              >
                <ShieldCheck size={14} /> {isExporting ? 'Exporting...' : 'CSV Export'}
              </button>
            </div>
          </div>

          {isSystemError && (
            <Alert type="error" title="Error" message="Failed to fetch audit logs." />
          )}

          <div className="bg-white rounded-2xl border border-slate-200/80 shadow-md overflow-hidden">
            {isLoadingSystem ? (
              <div className="flex items-center justify-center py-20">
                <Spinner size={32} />
              </div>
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="table w-full">
                    <thead>
                      <tr className="bg-slate-50/80 text-[11px] uppercase tracking-wider text-slate-500 font-bold border-b border-slate-200">
                        <th className="py-3.5 pl-6">Timestamp (IST)</th>
                        <th className="py-3.5">Module</th>
                        <th className="py-3.5">User</th>
                        <th className="py-3.5">Action Type</th>
                        <th className="py-3.5">Reference ID</th>
                        <th className="py-3.5">IP Address</th>
                        <th className="py-3.5 pr-6">Payload Details</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(systemAuditData?.logs || []).length === 0 ? (
                        <tr>
                          <td colSpan={7} className="text-center py-14 text-slate-400 font-medium">
                            No system audit logs match your filter criteria.
                          </td>
                        </tr>
                      ) : (
                        systemAuditData.logs.map((log) => {
                          const modMeta = getModuleMeta(log.module);
                          return (
                          <tr key={log.id} className="hover:bg-slate-50/60 transition-colors">
                            <td className="pl-6 py-4 text-xs font-mono font-medium text-slate-500 whitespace-nowrap">
                              {formatDateTimeIST(log.created_at)}
                            </td>
                            <td className="py-4 whitespace-nowrap">
                              <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${modMeta.badgeClass}`}>
                                {modMeta.label}
                              </span>
                            </td>
                            <td className="py-4">
                              <p className="text-xs font-bold text-slate-900">{log.full_name || 'System Account'}</p>
                              <p className="text-[10px] font-mono text-slate-400">ID: {log.employee_id || 'N/A'}</p>
                            </td>
                            <td className="py-4">
                              <span className={`badge font-bold text-[10px] ${ACTION_COLORS[log.action] || 'badge-gray'}`}>
                                {formatAuditActionLabel(log.action)}
                              </span>
                            </td>
                            <td className="font-mono text-xs font-bold text-blue-600 py-4">{log.reference_id || '—'}</td>
                            <td className="font-mono text-xs text-slate-500 py-4">{log.ip_address || '—'}</td>
                            <td className="pr-6 py-4 max-w-64">
                              {log.details && Object.keys(log.details).length > 0 ? (
                                <details>
                                  <summary className="text-xs font-bold text-blue-600 cursor-pointer hover:underline">
                                    Inspect Payload
                                  </summary>
                                  <pre className="text-[10px] font-mono text-slate-700 bg-slate-50 border border-slate-200 p-2.5 rounded-xl mt-1.5 overflow-auto max-h-32">
                                    {JSON.stringify(log.details, null, 2)}
                                  </pre>
                                </details>
                              ) : (
                                <span className="text-slate-400 text-xs">—</span>
                              )}
                            </td>
                          </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
                <div className="p-4 border-t border-slate-200 bg-slate-50/40">
                  <Pagination page={page} totalPages={systemAuditData?.totalPages || 1} onPageChange={setPage} />
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: ROLE & ACCESS GOVERNANCE HISTORY */}
      {activeTab === 'role_audit' && (
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-md p-6 sm:p-8 animate-in fade-in duration-200">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6 border-b border-slate-100 pb-5">
            <div>
              <h2 className="text-lg font-black text-slate-900 flex items-center gap-2">
                <Users size={20} className="text-indigo-600" />
                <span>Role Governance &amp; Access Modifications</span>
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Historical record of role reassignments, IMC authorizations, management appointments, and revocations
              </p>
            </div>
            <span className="text-xs font-bold text-indigo-700 bg-indigo-50 px-3 py-1.5 rounded-xl border border-indigo-200">
              {roleAuditTotal} Governance Records
            </span>
          </div>

          {isRoleAuditError && (
            <Alert type="error" title="Error" message="Failed to load role governance history." className="mb-4" />
          )}

          {isLoadingRoleAudit ? (
            <div className="flex items-center justify-center py-20">
              <Spinner size={32} />
            </div>
          ) : roleAuditData.length === 0 ? (
            <div className="py-16 text-center text-slate-400 text-sm font-medium bg-slate-50/50 rounded-2xl border border-dashed border-slate-200">
              No governance or role modification records found in the audit ledger.
            </div>
          ) : (
            <>
              <div className="space-y-3">
                {roleAuditData.map((a) => {
                  const prevLabel = ROLE_CONFIG[a.previous_role]?.label || a.previous_role || 'Employee';
                  const nextLabel = ROLE_CONFIG[a.new_role]?.label || a.new_role;
                  return (
                    <div
                      key={a.id}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs p-4 bg-gradient-to-r from-slate-50/80 to-white rounded-2xl border border-slate-200/80 shadow-2xs hover:shadow-sm transition-all"
                    >
                      <div className="flex items-center gap-3 flex-wrap">
                        <div className="w-9 h-9 rounded-xl bg-indigo-100 text-indigo-700 font-black text-xs flex items-center justify-center">
                          {a.employee_name?.charAt(0) || 'U'}
                        </div>
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-extrabold text-slate-900 text-sm">{a.employee_name}</span>
                            <span className="text-slate-500 font-mono text-xs bg-slate-100 px-1.5 py-0.5 rounded border border-slate-200">
                              ID: {a.employee_id}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 mt-1.5">
                            <span className="px-2.5 py-0.5 rounded-md bg-slate-200/80 text-slate-700 text-[10px] font-bold border border-slate-300">
                              {prevLabel}
                            </span>
                            <span className="text-slate-400 font-bold">→</span>
                            <span className="px-2.5 py-0.5 rounded-md bg-indigo-600 text-white text-[10px] font-black shadow-2xs">
                              {nextLabel}
                            </span>
                          </div>
                        </div>
                      </div>
                      <div className="flex flex-col sm:items-end text-[11px] text-slate-500 border-t sm:border-t-0 pt-2 sm:pt-0 border-slate-100">
                        <span>
                          Authorized by <strong className="text-slate-800 font-bold">{a.changed_by_name || 'System Admin'}</strong>
                        </span>
                        <span className="font-mono text-slate-400 text-[10px] mt-0.5">{formatDateTimeIST(a.created_at)}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="pt-4 mt-4 border-t border-slate-100">
                <Pagination page={roleAuditPage} totalPages={roleAuditTotalPages} onPageChange={setRoleAuditPage} />
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
