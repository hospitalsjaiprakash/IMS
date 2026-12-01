import { useState, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { teamsApi, incidentsApi } from '../../api';
import { EmptyState, SkeletonCard, SkeletonTable, Alert, SeverityBadge, StatusBadge, Pagination } from '../../components/ui';
import {
  Users, User, Phone, Mail, AlertCircle, ArrowLeft, Briefcase, Building,
  FileText, RefreshCw, Search, Layers, CheckCircle2, Clock, X
} from 'lucide-react';
import { formatDate, getApiErrorMessage } from '../../utils/helpers';
import { Link } from 'react-router-dom';

const PAGE_LIMIT = 24;

export default function MyTeamPage() {
  const [selectedMember, setSelectedMember] = useState(null);
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [selectedDept, setSelectedDept] = useState('');
  const [page, setPage] = useState(1);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [searchInput]);

  const { data: teamData, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['hodTeam', debouncedSearch, selectedDept, page],
    queryFn: () =>
      teamsApi
        .getHodTeam({
          includeMeta: 'true',
          search: debouncedSearch || undefined,
          department: selectedDept || undefined,
          page,
          limit: PAGE_LIMIT,
        })
        .then((res) => res.data),
  });

  const members = Array.isArray(teamData) ? teamData : (teamData?.members || []);
  const groupNames = Array.isArray(teamData) ? [] : (teamData?.groupNames || []);
  const departments = Array.isArray(teamData) ? [] : (teamData?.departments || []);
  const deptBreakdown = Array.isArray(teamData) ? [] : (teamData?.departmentBreakdown || []);
  const ownDepartment = Array.isArray(teamData) ? '' : (teamData?.ownDepartment || '');
  const total = Array.isArray(teamData) ? teamData.length : (teamData?.total ?? members.length);
  const totalPages = Array.isArray(teamData) ? 1 : (teamData?.totalPages || 1);
  const registeredCount = Array.isArray(teamData)
    ? teamData.length
    : (teamData?.registeredCount ?? members.filter((m) => m.is_registered).length);
  const unregisteredCount = Array.isArray(teamData)
    ? 0
    : (teamData?.unregisteredCount ?? Math.max(0, total - registeredCount));

  const hasFilters = Boolean(debouncedSearch || selectedDept);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-800 font-display">
            {selectedMember ? 'Team Member Profile' : 'My Team'}
          </h1>
          <p className="text-sm text-slate-500">
            {selectedMember
              ? 'View detailed profile and incident history for this team member.'
              : 'View active HR staff across your department group and track their incident activity.'}
          </p>
        </div>
        {selectedMember && (
          <button
            type="button"
            onClick={() => setSelectedMember(null)}
            className="btn-secondary bg-white flex items-center gap-2 shrink-0"
          >
            <ArrowLeft size={16} />
            Back to Team
          </button>
        )}
      </div>

      {selectedMember ? (
        <MemberProfileView member={selectedMember} />
      ) : (
        <>
          {/* Department Group Context Banner & Filter Toolbar */}
          {!isError && (
            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  {groupNames.length > 0 ? (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-teal-50 text-teal-800 border border-teal-200 text-xs font-bold">
                      <Layers size={13} className="text-teal-600" />
                      {groupNames.join(' · ')}
                    </span>
                  ) : ownDepartment ? (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-800 border border-indigo-200 text-xs font-bold">
                      <Building size={13} className="text-indigo-600" />
                      {ownDepartment}
                    </span>
                  ) : null}

                  {departments.length > 1 && (
                    <span className="text-xs font-semibold text-slate-500">
                      {departments.length} Sub-Departments
                    </span>
                  )}
                </div>

                {!isLoading && (
                  <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
                    <span className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700">
                      {total} Active Staff
                    </span>
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200/70">
                      <CheckCircle2 size={12} /> {registeredCount} Registered
                    </span>
                    {unregisteredCount > 0 && (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-50 text-slate-600 border border-slate-200">
                        <Clock size={12} /> {unregisteredCount} Not Registered
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div className="flex flex-col sm:flex-row gap-2.5 pt-2 border-t border-slate-100">
                <div className="relative flex-1">
                  <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    placeholder="Search team by name, employee ID, designation, or email..."
                    className="input pl-9 pr-8 py-2 text-sm w-full"
                  />
                  {searchInput && (
                    <button
                      type="button"
                      onClick={() => setSearchInput('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                      title="Clear search"
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>

                {departments.length > 1 && (
                  <select
                    value={selectedDept}
                    onChange={(e) => {
                      setSelectedDept(e.target.value);
                      setPage(1);
                    }}
                    className="select text-sm py-2 sm:w-80"
                  >
                    <option value="">All Sub-Departments ({departments.length})</option>
                    {departments.map((dept) => {
                      const match = deptBreakdown.find(
                        (b) => b.department?.trim().toLowerCase() === dept.trim().toLowerCase()
                      );
                      return (
                        <option key={dept} value={dept}>
                          {dept}{match ? ` (${match.count})` : ''}
                        </option>
                      );
                    })}
                  </select>
                )}

                {hasFilters && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchInput('');
                      setDebouncedSearch('');
                      setSelectedDept('');
                      setPage(1);
                    }}
                    className="btn-secondary btn-sm shrink-0"
                  >
                    Reset
                  </button>
                )}
              </div>
            </div>
          )}

          {isError ? (
            <div className="space-y-3">
              <Alert type="error" title="Failed to load team" message={getApiErrorMessage(error, 'Could not load department team members.')} />
              <button type="button" onClick={() => refetch()} className="btn-secondary flex items-center gap-2">
                <RefreshCw size={15} /> Retry
              </button>
            </div>
          ) : isLoading ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {[1, 2, 3, 4, 5, 6].map((i) => <SkeletonCard key={i} />)}
            </div>
          ) : !members.length ? (
            <EmptyState
              icon={Users}
              title="No Team Members Found"
              message={
                hasFilters
                  ? 'No active staff matched your current search or sub-department filter.'
                  : 'Your department group currently has no active HR staff listed.'
              }
            />
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {members.map((member) => (
                  <div
                    key={member.id}
                    onClick={() => setSelectedMember(member)}
                    className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm hover:shadow-md hover:border-indigo-300 transition-all cursor-pointer group flex flex-col justify-between gap-3"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2 mb-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="h-11 w-11 rounded-full bg-indigo-100 text-indigo-600 flex items-center justify-center font-bold text-base font-display shrink-0">
                            {member.full_name?.charAt(0) || 'U'}
                          </div>
                          <div className="min-w-0">
                            <h3 className="text-slate-800 font-semibold group-hover:text-indigo-600 transition-colors truncate" title={member.full_name}>
                              {member.full_name}
                            </h3>
                            <p className="text-xs text-slate-500 truncate" title={member.designation || 'Employee'}>
                              {member.designation || 'Employee'}
                            </p>
                          </div>
                        </div>
                        {member.is_registered ? (
                          <span className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                            Registered
                          </span>
                        ) : (
                          <span className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-500 border border-slate-200">
                            Not Registered
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 mb-3">
                        <span className="text-[11px] font-mono bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded">
                          {member.employee_id}
                        </span>
                        {member.department && (
                          <span className="inline-flex items-center gap-1 text-[11px] text-teal-800 bg-teal-50/70 border border-teal-200/60 px-2 py-0.5 rounded max-w-full truncate" title={member.department}>
                            <Building size={11} className="shrink-0 text-teal-600" />
                            <span className="truncate">{member.department}</span>
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="space-y-1.5 text-xs text-slate-600 pt-2.5 border-t border-slate-100">
                      <div className="flex items-center truncate" title={member.email || 'N/A'}>
                        <Mail className="w-3.5 h-3.5 mr-2 text-slate-400 shrink-0" />
                        <span className="truncate">{member.email || 'N/A'}</span>
                      </div>
                      <div className="flex items-center">
                        <Phone className="w-3.5 h-3.5 mr-2 text-slate-400 shrink-0" />
                        <span>{member.phone || 'N/A'}</span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {totalPages > 1 && (
                <div className="pt-2">
                  <Pagination page={page} totalPages={totalPages} onPageChange={(p) => setPage(p)} />
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

function MemberProfileView({ member }) {
  const { data: incidentsData, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['memberIncidents', member.id, member.employee_id],
    queryFn: () =>
      incidentsApi
        .list({
          teamMemberId: member.user_id || member.id,
          teamMemberEmpId: member.employee_id,
          teamMemberName: member.full_name,
          limit: 100,
        })
        .then((res) => res.data),
  });

  const incidents = incidentsData?.incidents || [];
  const totalCount = incidentsData?.total ?? incidents.length;
  const reported = member.user_id ? incidents.filter((i) => i.reporter_id === member.user_id) : [];
  const responsible = member.user_id ? incidents.filter((i) => i.reporter_id !== member.user_id) : incidents;

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Profile Card */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-sm">
        <div className="flex items-start gap-5">
          <div className="w-16 h-16 rounded-full bg-indigo-100 flex items-center justify-center flex-shrink-0 text-indigo-700 font-bold text-2xl uppercase shadow-inner">
            {member.full_name?.charAt(0)}
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2.5 mb-1">
              <h3 className="text-2xl font-bold text-slate-800">{member.full_name}</h3>
              {member.is_registered ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                  <CheckCircle2 size={12} /> Registered on IMS
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-600 border border-slate-200">
                  <Clock size={12} /> Not Registered Yet (HR Directory)
                </span>
              )}
            </div>
            <div className="text-sm font-mono text-slate-500 mb-4 inline-block bg-slate-100 px-2 py-0.5 rounded">
              {member.employee_id}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 text-sm">
              <div className="flex items-center gap-2 text-slate-700 bg-slate-50 p-2.5 rounded-lg border border-slate-100">
                <Briefcase size={16} className="text-slate-400 shrink-0" />
                <span className="font-medium truncate">{member.designation || 'N/A'}</span>
              </div>
              <div className="flex items-center gap-2 text-slate-700 bg-slate-50 p-2.5 rounded-lg border border-slate-100">
                <Building size={16} className="text-slate-400 shrink-0" />
                <span className="font-medium truncate" title={member.department || 'N/A'}>
                  {member.department || 'N/A'}
                </span>
              </div>
              <div className="flex items-center gap-2 text-slate-700 bg-slate-50 p-2.5 rounded-lg border border-slate-100">
                <Phone size={16} className="text-slate-400 shrink-0" />
                <span className="font-medium">{member.phone || 'N/A'}</span>
              </div>
              <div className="flex items-center gap-2 font-semibold text-indigo-700 bg-indigo-50 p-2.5 rounded-lg border border-indigo-100">
                <FileText size={16} className="shrink-0" />
                Total Involved: {totalCount}
              </div>
            </div>
          </div>
        </div>
      </div>

      {isError ? (
        <div className="space-y-3">
          <Alert type="error" title="Failed to load member incidents" message={getApiErrorMessage(error, 'Could not load incident history for this team member.')} />
          <button type="button" onClick={() => refetch()} className="btn-secondary flex items-center gap-2">
            <RefreshCw size={15} /> Retry
          </button>
        </div>
      ) : isLoading ? (
        <div className="space-y-8">
          <SkeletonTable rows={3} />
          <SkeletonTable rows={3} />
        </div>
      ) : (
        <>
          {totalCount > incidents.length && (
            <Alert
              type="info"
              title="Showing recent 100 incidents"
              message={`Displayed the most recent ${incidents.length} of ${totalCount} matching incidents for ${member.full_name}.`}
            />
          )}

          {/* Reported Section */}
          <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/50">
              <h4 className="text-base font-bold text-slate-800 flex items-center gap-2">
                <AlertCircle size={18} className="text-slate-400" />
                Reported Incidents ({reported.length})
              </h4>
            </div>

            {reported.length > 0 ? (
              <IncidentDetailedTable incidents={reported} />
            ) : (
              <div className="text-center p-12 bg-white">
                <div className="w-16 h-16 rounded-full bg-slate-50 flex items-center justify-center mx-auto mb-4">
                  <FileText size={24} className="text-slate-300" />
                </div>
                <p className="text-sm font-medium text-slate-600">No incidents reported</p>
                <p className="text-xs text-slate-400 mt-1">
                  {member.is_registered
                    ? 'This member has not submitted any incident reports yet.'
                    : 'This employee has not registered an IMS account yet.'}
                </p>
              </div>
            )}
          </div>

          {/* Responsible Section */}
          <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden mt-6">
            <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/50">
              <h4 className="text-base font-bold text-slate-800 flex items-center gap-2">
                <User size={18} className="text-slate-400" />
                Assigned / Responsible Incidents ({responsible.length})
              </h4>
            </div>

            {responsible.length > 0 ? (
              <IncidentDetailedTable incidents={responsible} />
            ) : (
              <div className="text-center p-12 bg-white">
                <div className="w-16 h-16 rounded-full bg-slate-50 flex items-center justify-center mx-auto mb-4">
                  <User size={24} className="text-slate-300" />
                </div>
                <p className="text-sm font-medium text-slate-600">No assigned incidents</p>
                <p className="text-xs text-slate-400 mt-1">This member is not marked as responsible for any incidents.</p>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function IncidentDetailedTable({ incidents }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left border-collapse">
        <thead className="bg-slate-50 border-b border-slate-200">
          <tr>
            <th className="py-3 px-6 text-xs font-semibold text-slate-500 uppercase tracking-wider">Ref ID</th>
            <th className="py-3 px-6 text-xs font-semibold text-slate-500 uppercase tracking-wider">Date</th>
            <th className="py-3 px-6 text-xs font-semibold text-slate-500 uppercase tracking-wider">Category &amp; Type</th>
            <th className="py-3 px-6 text-xs font-semibold text-slate-500 uppercase tracking-wider">Severity</th>
            <th className="py-3 px-6 text-xs font-semibold text-slate-500 uppercase tracking-wider">Status</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {incidents.map((inc) => (
            <tr key={inc.id} className="hover:bg-slate-50 transition-colors group">
              <td className="py-3 px-6 text-sm font-mono text-slate-700">
                <Link to={`/incidents/${encodeURIComponent(inc.id)}`} className="text-indigo-600 hover:text-indigo-800 font-medium hover:underline">
                  {inc.reference_id}
                </Link>
              </td>
              <td className="py-3 px-6 text-sm text-slate-600 whitespace-nowrap">{formatDate(inc.incident_date || inc.created_at)}</td>
              <td className="py-3 px-6 text-sm text-slate-800">
                {inc.incident_category && <div className="font-medium text-slate-700">{inc.incident_category}</div>}
                <div className="text-xs text-slate-500 line-clamp-1" title={inc.incident_type}>{inc.incident_type}</div>
              </td>
              <td className="py-3 px-6">
                {inc.severity && inc.severity !== 'Pending' ? (
                  <SeverityBadge severity={inc.severity} />
                ) : (
                  <span className="text-slate-400">—</span>
                )}
              </td>
              <td className="py-3 px-6">
                <StatusBadge status={inc.status} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
