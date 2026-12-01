import { useState, useMemo } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { adminApi } from '../../api';
import { Spinner, Modal, Alert, ConfirmDialog, EmptyState } from '../ui';
import {
  Layers, Search, Plus, Pencil, Trash2, Users, Building2, Check, X,
  RefreshCw, ChevronDown, ChevronUp, Info
} from 'lucide-react';
import toast from 'react-hot-toast';
import { getApiErrorMessage } from '../../utils/helpers';

export default function DepartmentGroupsTab({
  tabSearch = '',
  onTabSearchChange,
}) {
  const qc = useQueryClient();
  const [localSearch, setLocalSearch] = useState('');
  const searchVal = onTabSearchChange ? tabSearch : localSearch;
  const setSearchVal = onTabSearchChange || setLocalSearch;

  const [showStandaloneList, setShowStandaloneList] = useState(false);

  // Create / Edit modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState(null);
  const [groupName, setGroupName] = useState('');
  const [groupDesc, setGroupDesc] = useState('');
  const [selectedDepts, setSelectedDepts] = useState([]);
  const [deptPickerSearch, setDeptPickerSearch] = useState('');
  const [deptPickerFilter, setDeptPickerFilter] = useState('all'); // 'all' | 'standalone' | 'selected'

  // Delete confirmation target
  const [deleteTarget, setDeleteTarget] = useState(null);

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['department-groups'],
    queryFn: () => adminApi.getDepartmentGroups().then((r) => r.data || { groups: [], availableDepartments: [] }),
  });

  const groups = useMemo(() => data?.groups || [], [data]);
  const availableDepartments = useMemo(() => data?.availableDepartments || [], [data]);

  const invalidateGroupQueries = () => {
    qc.invalidateQueries({ queryKey: ['department-groups'] });
    qc.invalidateQueries({ queryKey: ['hodTeam'] });
  };

  const saveMutation = useMutation({
    mutationFn: ({ id, payload }) =>
      id ? adminApi.updateDepartmentGroup(id, payload) : adminApi.createDepartmentGroup(payload),
    onSuccess: (res) => {
      toast.success(res?.data?.message || 'Department group saved successfully.');
      closeModal();
      invalidateGroupQueries();
    },
    onError: (err) => toast.error(getApiErrorMessage(err, 'Failed to save department group.')),
  });

  const deleteMutation = useMutation({
    mutationFn: (id) => adminApi.deleteDepartmentGroup(id),
    onSuccess: (res) => {
      toast.success(res?.data?.message || 'Department group deleted.');
      setDeleteTarget(null);
      invalidateGroupQueries();
    },
    onError: (err) => toast.error(getApiErrorMessage(err, 'Failed to delete department group.')),
  });

  const openCreateModal = (preselectedDepts = []) => {
    setEditingGroup(null);
    setGroupName('');
    setGroupDesc('');
    setSelectedDepts(preselectedDepts);
    setDeptPickerSearch('');
    setDeptPickerFilter('all');
    setModalOpen(true);
  };

  const openEditModal = (group) => {
    setEditingGroup(group);
    setGroupName(group.name || '');
    setGroupDesc(group.description || '');
    setSelectedDepts(group.departmentNames || (group.departments || []).map((d) => d.name));
    setDeptPickerSearch('');
    setDeptPickerFilter('all');
    setModalOpen(true);
  };

  const closeModal = () => {
    setModalOpen(false);
    setEditingGroup(null);
    setGroupName('');
    setGroupDesc('');
    setSelectedDepts([]);
    setDeptPickerSearch('');
    setDeptPickerFilter('all');
  };

  const selectedLowerSet = useMemo(
    () => new Set(selectedDepts.map((d) => d.trim().toLowerCase())),
    [selectedDepts]
  );

  const toggleDept = (deptName) => {
    const key = deptName.trim().toLowerCase();
    setSelectedDepts((prev) => {
      const exists = prev.some((d) => d.trim().toLowerCase() === key);
      if (exists) {
        return prev.filter((d) => d.trim().toLowerCase() !== key);
      }
      return [...prev, deptName].sort((a, b) => a.localeCompare(b));
    });
  };

  const handleSave = (e) => {
    e?.preventDefault();
    if (!groupName.trim()) {
      toast.error('Please enter a group name.');
      return;
    }
    if (selectedDepts.length === 0) {
      toast.error('Please select at least one HR department.');
      return;
    }
    saveMutation.mutate({
      id: editingGroup?.id || null,
      payload: {
        name: groupName.trim(),
        description: groupDesc.trim(),
        departments: selectedDepts,
      },
    });
  };

  const standaloneDepartments = useMemo(
    () => availableDepartments.filter((d) => !d.groupIds || d.groupIds.length === 0),
    [availableDepartments]
  );

  const groupedDeptCount = useMemo(
    () => availableDepartments.filter((d) => d.groupIds && d.groupIds.length > 0).length,
    [availableDepartments]
  );

  const filteredGroups = useMemo(() => {
    const q = searchVal.trim().toLowerCase();
    if (!q) return groups;
    return groups.filter((g) => {
      if (g.name?.toLowerCase().includes(q)) return true;
      if (g.description?.toLowerCase().includes(q)) return true;
      return (g.departments || []).some((d) => d.name.toLowerCase().includes(q));
    });
  }, [groups, searchVal]);

  const pickerDepartments = useMemo(() => {
    const q = deptPickerSearch.trim().toLowerCase();
    return availableDepartments.filter((d) => {
      const key = d.name.trim().toLowerCase();
      const isSelected = selectedLowerSet.has(key);
      const otherGroups = (d.groupIds || []).filter((gid) => gid !== editingGroup?.id);

      if (deptPickerFilter === 'selected' && !isSelected) return false;
      if (deptPickerFilter === 'standalone' && otherGroups.length > 0) return false;
      if (q && !d.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [availableDepartments, deptPickerSearch, deptPickerFilter, selectedLowerSet, editingGroup]);

  const selectedActiveStaffTotal = useMemo(() => {
    const countMap = new Map(
      availableDepartments.map((d) => [d.name.trim().toLowerCase(), d.activeStaffCount || 0])
    );
    return selectedDepts.reduce((sum, d) => sum + (countMap.get(d.trim().toLowerCase()) || 0), 0);
  }, [selectedDepts, availableDepartments]);

  if (isLoading) {
    return (
      <div className="bg-white border border-slate-200 rounded-2xl p-12 flex flex-col items-center justify-center gap-3">
        <Spinner size={28} />
        <p className="text-sm text-slate-500 font-medium">Loading HR department groups…</p>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="space-y-3">
        <Alert
          type="error"
          title="Unable to load Department Groups"
          message={getApiErrorMessage(error, 'Failed to fetch department groups.')}
        />
        <button type="button" onClick={() => refetch()} className="btn-secondary btn-sm flex items-center gap-1.5">
          <RefreshCw size={14} /> Retry
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Info & Summary Header */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-2xs space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-lg font-bold text-slate-800 flex items-center gap-2">
              <Layers size={19} className="text-teal-600" />
              Department Groups (Smart My Team)
            </h2>
            <p className="text-xs text-slate-500 max-w-3xl leading-relaxed">
              Group related HR departments and sub-units so every Reviewer in a group sees all active HR staff across those peer departments under <strong>My Team</strong>. Add or remove any department anytime—ungrouped departments automatically stay standalone.
            </p>
          </div>
          <button
            type="button"
            onClick={() => openCreateModal()}
            className="btn-primary btn-sm self-start lg:self-auto shrink-0 flex items-center gap-1.5"
          >
            <Plus size={15} /> New Group
          </button>
        </div>

        {/* Metrics + Search */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pt-2 border-t border-slate-100">
          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
            <span className="px-2.5 py-1 rounded-lg bg-teal-50 text-teal-800 border border-teal-200">
              {groups.length} Active Group{groups.length === 1 ? '' : 's'}
            </span>
            <span className="px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-800 border border-indigo-200">
              {groupedDeptCount} Grouped HR Depts
            </span>
            <button
              type="button"
              onClick={() => setShowStandaloneList((v) => !v)}
              className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200/80 text-slate-700 border border-slate-200 flex items-center gap-1 transition-colors"
            >
              <span>{standaloneDepartments.length} Standalone Depts</span>
              {showStandaloneList ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </button>
          </div>

          <div className="relative w-full md:w-80">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchVal}
              onChange={(e) => setSearchVal(e.target.value)}
              placeholder="Search groups or HR departments..."
              className="input pl-9 pr-8 py-1.5 text-xs w-full"
            />
            {searchVal && (
              <button
                type="button"
                onClick={() => setSearchVal('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                title="Clear search"
              >
                <X size={13} />
              </button>
            )}
          </div>
        </div>

        {/* Collapsible Standalone Departments Reference */}
        {showStandaloneList && (
          <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                <Info size={14} className="text-slate-400" />
                Standalone HR Departments (Not in Any Group)
              </span>
              <span className="text-[11px] text-slate-500">
                Reviewers in these departments see only their own HR department under My Team
              </span>
            </div>
            {standaloneDepartments.length === 0 ? (
              <p className="text-xs text-slate-500">All active HR departments are currently assigned to at least one group.</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {standaloneDepartments.map((d) => (
                  <button
                    type="button"
                    key={d.name}
                    onClick={() => openCreateModal([d.name])}
                    title="Click to create a new group starting with this department"
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white hover:bg-teal-50 border border-slate-200 hover:border-teal-300 text-xs text-slate-700 transition-colors"
                  >
                    <span className="font-medium">{d.name}</span>
                    <span className="text-[10px] font-bold text-slate-400">({d.activeStaffCount})</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Groups Grid */}
      {filteredGroups.length === 0 ? (
        <EmptyState
          icon={Layers}
          title={searchVal ? 'No matching department groups' : 'No Department Groups Yet'}
          message={
            searchVal
              ? 'Try another group name or HR department keyword.'
              : 'Create a group to connect related HR sub-departments under My Team.'
          }
          action={
            !searchVal && (
              <button type="button" onClick={() => openCreateModal()} className="btn-primary btn-sm flex items-center gap-1.5">
                <Plus size={14} /> Create First Group
              </button>
            )
          }
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {filteredGroups.map((group) => (
            <div
              key={group.id}
              className="bg-white border border-slate-200 rounded-2xl p-5 shadow-2xs hover:border-teal-300 transition-colors flex flex-col justify-between gap-4"
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="text-base font-bold text-slate-800 leading-snug">{group.name}</h3>
                    {group.description && (
                      <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">{group.description}</p>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => openEditModal(group)}
                      className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-700 hover:bg-indigo-50 border border-transparent hover:border-indigo-200 transition-colors"
                      title="Edit group & member departments"
                    >
                      <Pencil size={14} />
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(group)}
                      className="p-1.5 rounded-lg text-slate-500 hover:text-rose-700 hover:bg-rose-50 border border-transparent hover:border-rose-200 transition-colors"
                      title="Delete group"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>

                {/* Stats Badges */}
                <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 text-slate-700">
                    <Building2 size={12} className="text-slate-500" />
                    {group.departments.length} Sub-Department{group.departments.length === 1 ? '' : 's'}
                  </span>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200/70">
                    <Users size={12} className="text-emerald-600" />
                    {group.totalActiveStaff} Active Staff
                  </span>
                </div>

                {/* Member Department Pills */}
                <div className="flex flex-wrap gap-1.5 max-h-40 overflow-y-auto pr-1">
                  {group.departments.map((d) => {
                    const isMatch = searchVal.trim() && d.name.toLowerCase().includes(searchVal.trim().toLowerCase());
                    return (
                      <span
                        key={d.name}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] border ${
                          isMatch
                            ? 'bg-amber-50 border-amber-300 text-amber-900 font-semibold'
                            : 'bg-slate-50 border-slate-200 text-slate-700'
                        }`}
                      >
                        <span>{d.name}</span>
                        <span className="text-[10px] font-bold text-slate-400">({d.activeStaffCount})</span>
                      </span>
                    );
                  })}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Create / Edit Modal */}
      <Modal
        open={modalOpen}
        onClose={() => !saveMutation.isPending && closeModal()}
        title={editingGroup ? `Edit Group — ${editingGroup.name}` : 'Create Department Group'}
        size="lg"
        footer={
          <div className="flex items-center justify-between w-full gap-3">
            <span className="text-xs text-slate-500 font-medium">
              {selectedDepts.length} department{selectedDepts.length === 1 ? '' : 's'} selected ·{' '}
              <strong className="text-slate-700">{selectedActiveStaffTotal}</strong> active HR staff
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={closeModal}
                disabled={saveMutation.isPending}
                className="btn-secondary btn-sm"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSave}
                disabled={!groupName.trim() || selectedDepts.length === 0 || saveMutation.isPending}
                className="btn-primary btn-sm flex items-center gap-1.5"
              >
                {saveMutation.isPending && <Spinner size={14} className="text-white" />}
                {editingGroup ? 'Save Changes' : 'Create Group'}
              </button>
            </div>
          </div>
        }
      >
        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="field-label text-xs">
                Group Name <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                maxLength={120}
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                placeholder="e.g., Biomedical, Nursing Services"
                className="input text-sm"
                required
              />
            </div>
            <div>
              <label className="field-label text-xs">Description (Optional)</label>
              <input
                type="text"
                value={groupDesc}
                onChange={(e) => setGroupDesc(e.target.value)}
                placeholder="Brief summary of departments covered"
                className="input text-sm"
              />
            </div>
          </div>

          {/* Selected Departments Chips */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="field-label text-xs mb-0">
                Included HR Departments ({selectedDepts.length}) <span className="text-red-500">*</span>
              </label>
              {selectedDepts.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedDepts([])}
                  className="text-[11px] font-semibold text-rose-600 hover:text-rose-700"
                >
                  Clear All
                </button>
              )}
            </div>
            <div className="min-h-[44px] max-h-32 overflow-y-auto p-2 rounded-xl border border-slate-200 bg-slate-50/70 flex flex-wrap gap-1.5">
              {selectedDepts.length === 0 ? (
                <span className="text-xs text-slate-400 italic px-1 py-0.5">
                  Select one or more HR departments from the list below…
                </span>
              ) : (
                selectedDepts.map((dept) => (
                  <span
                    key={dept}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-teal-50 border border-teal-200 text-teal-900 text-xs font-medium"
                  >
                    <span>{dept}</span>
                    <button
                      type="button"
                      onClick={() => toggleDept(dept)}
                      className="text-teal-600 hover:text-rose-600 transition-colors"
                      title="Remove from group (becomes standalone if not in another group)"
                    >
                      <X size={12} />
                    </button>
                  </span>
                ))
              )}
            </div>
          </div>

          {/* Searchable HR Department Multi-Select */}
          <div className="space-y-2">
            <div className="flex flex-col sm:flex-row gap-2">
              <div className="relative flex-1">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={deptPickerSearch}
                  onChange={(e) => setDeptPickerSearch(e.target.value)}
                  placeholder="Filter 116+ HR departments by name..."
                  className="input pl-9 py-1.5 text-xs w-full"
                />
              </div>
              <div className="flex bg-slate-100 p-0.5 rounded-lg border border-slate-200 text-[11px] font-bold shrink-0">
                {[
                  { id: 'all', label: 'All' },
                  { id: 'standalone', label: 'Standalone' },
                  { id: 'selected', label: `Selected (${selectedDepts.length})` },
                ].map((opt) => (
                  <button
                    type="button"
                    key={opt.id}
                    onClick={() => setDeptPickerFilter(opt.id)}
                    className={`px-2.5 py-1 rounded-md transition-colors ${
                      deptPickerFilter === opt.id
                        ? 'bg-white text-teal-700 shadow-2xs'
                        : 'text-slate-500 hover:text-slate-700'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="max-h-64 overflow-y-auto border border-slate-200 rounded-xl divide-y divide-slate-100 bg-white">
              {pickerDepartments.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-400">
                  No HR departments match this filter.
                </div>
              ) : (
                pickerDepartments.map((dept) => {
                  const isChecked = selectedLowerSet.has(dept.name.trim().toLowerCase());
                  const otherGroupNames = (dept.groupNames || []).filter(
                    (gName) => gName !== editingGroup?.name
                  );

                  return (
                    <label
                      key={dept.name}
                      className={`flex items-center justify-between gap-3 px-3 py-2 cursor-pointer transition-colors ${
                        isChecked ? 'bg-teal-50/50 hover:bg-teal-50' : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 transition-colors ${
                            isChecked
                              ? 'bg-teal-600 border-teal-600 text-white'
                              : 'bg-white border-slate-300'
                          }`}
                        >
                          {isChecked && <Check size={11} strokeWidth={3} />}
                        </span>
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleDept(dept.name)}
                          className="sr-only"
                        />
                        <div className="min-w-0">
                          <span className="text-xs font-medium text-slate-800 block truncate">
                            {dept.name}
                          </span>
                          {otherGroupNames.length > 0 && (
                            <span className="text-[10px] text-amber-700 bg-amber-50 border border-amber-200/80 px-1.5 py-0.2 rounded inline-block mt-0.5">
                              Also in: {otherGroupNames.join(', ')}
                            </span>
                          )}
                        </div>
                      </div>
                      <span className="text-[11px] font-semibold text-slate-500 shrink-0">
                        {dept.activeStaffCount} staff
                      </span>
                    </label>
                  );
                })
              )}
            </div>
          </div>
        </form>
      </Modal>

      {/* Delete Confirmation */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => !deleteMutation.isPending && setDeleteTarget(null)}
        onConfirm={() => deleteTarget && deleteMutation.mutate(deleteTarget.id)}
        loading={deleteMutation.isPending}
        title="Delete Department Group?"
        message={
          deleteTarget
            ? `Are you sure you want to delete "${deleteTarget.name}"? Its ${deleteTarget.departments.length} department(s) will not be deleted from HR—they will simply revert to standalone visibility under My Team.`
            : ''
        }
        confirmText="Delete Group"
        variant="danger"
      />
    </div>
  );
}
