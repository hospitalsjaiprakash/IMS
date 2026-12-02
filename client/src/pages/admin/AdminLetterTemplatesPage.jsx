import { useState, useMemo, useRef } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { letterTemplatesApi } from '../../api';
import { Spinner, Modal, Alert, ConfirmDialog, EmptyState } from '../../components/ui';
import HospitalLetterhead from '../../components/incident-detail/HospitalLetterhead';
import { PROPOSED_OUTCOME_OPTIONS, getApiErrorMessage } from '../../utils/helpers';
import {
  ScrollText, Plus, Search, Pencil, Copy, Trash2, Archive, RotateCcw,
  Check, X, Eye, Sparkles, ShieldAlert, Lock, RefreshCw, Info, IndianRupee,
  GraduationCap, FileText, Tag
} from 'lucide-react';
import toast from 'react-hot-toast';

const SAMPLE_PERSONAS = {
  staff: {
    label: 'Staff Sample',
    employee_name: 'Rahul Sharma',
    employee_id: '10425',
    designation: 'Senior Staff Nurse',
    department: 'NURSING SERVICES - ICU-1 (NS 11)',
    salutation: 'Dear Rahul,',
  },
  doctor: {
    label: 'Doctor Sample',
    employee_name: 'Dr. Arjun Rao',
    employee_id: '10082',
    designation: 'Consultant - Critical Care',
    department: 'CRITICAL CARE',
    salutation: 'Dear Doctor,',
  },
};

function slugifyCode(str) {
  return String(str || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
}

function interpolatePreview(text, ctx) {
  if (!text) return '';
  return String(text)
    .replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, key) =>
      Object.prototype.hasOwnProperty.call(ctx, key) ? String(ctx[key] ?? '') : match
    )
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const EMPTY_FORM = {
  name: '',
  code: '',
  description: '',
  category: 'employee',
  reference_prefix: 'JPHRC/IMC',
  subject_template: '',
  salutation_template: '{{salutation}}',
  body_template: '',
  mapped_outcomes: [],
  requires_penalty: false,
  sort_order: 100,
};

export default function AdminLetterTemplatesPage() {
  const qc = useQueryClient();
  const [filterTab, setFilterTab] = useState('all'); // 'all' | 'employee' | 'trainer' | 'inactive'
  const [search, setSearch] = useState('');

  // Editor modal state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState(null);
  const [codeManuallyEdited, setCodeManuallyEdited] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [samplePersona, setSamplePersona] = useState('staff'); // 'staff' | 'doctor'
  const [mobilePane, setMobilePane] = useState('editor'); // 'editor' | 'preview' on smaller viewports
  const [activeField, setActiveField] = useState('body_template'); // 'subject_template' | 'salutation_template' | 'body_template'

  const subjectInputRef = useRef(null);
  const salutationInputRef = useRef(null);
  const bodyTextareaRef = useRef(null);

  // Confirm dialogs
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deactivateTarget, setDeactivateTarget] = useState(null);

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['admin-letter-templates'],
    queryFn: () => letterTemplatesApi.adminList().then((r) => r.data || {}),
  });

  const templates = useMemo(() => data?.templates || [], [data]);
  const placeholders = useMemo(() => data?.placeholders || [], [data]);
  const outcomeOptions = useMemo(
    () => (data?.outcomeOptions?.length ? data.outcomeOptions : PROPOSED_OUTCOME_OPTIONS),
    [data]
  );

  const invalidateAll = () => {
    qc.invalidateQueries({ queryKey: ['admin-letter-templates'] });
    qc.invalidateQueries({ queryKey: ['active-letter-templates'] });
  };

  const saveMutation = useMutation({
    mutationFn: ({ id, payload }) =>
      id ? letterTemplatesApi.update(id, payload) : letterTemplatesApi.create(payload),
    onSuccess: (res) => {
      toast.success(res?.data?.message || 'Letter template saved successfully.');
      closeEditor();
      invalidateAll();
    },
    onError: (err) => toast.error(getApiErrorMessage(err, 'Failed to save letter template.')),
  });

  const deactivateMutation = useMutation({
    mutationFn: (id) => letterTemplatesApi.deactivate(id),
    onSuccess: (res) => {
      toast.success(res?.data?.message || 'Template deactivated.');
      setDeactivateTarget(null);
      invalidateAll();
    },
    onError: (err) => toast.error(getApiErrorMessage(err, 'Failed to deactivate template.')),
  });

  const restoreMutation = useMutation({
    mutationFn: (id) => letterTemplatesApi.restore(id),
    onSuccess: (res) => {
      toast.success(res?.data?.message || 'Template restored.');
      invalidateAll();
    },
    onError: (err) => toast.error(getApiErrorMessage(err, 'Failed to restore template.')),
  });

  const deleteMutation = useMutation({
    mutationFn: (id) => letterTemplatesApi.remove(id),
    onSuccess: (res) => {
      toast.success(res?.data?.message || 'Template removed.');
      setDeleteTarget(null);
      invalidateAll();
    },
    onError: (err) => toast.error(getApiErrorMessage(err, 'Failed to remove template.')),
  });

  const openCreateModal = () => {
    setEditingTemplate(null);
    setCodeManuallyEdited(false);
    setForm({
      ...EMPTY_FORM,
      body_template:
        'This is with reference to Incident Report No. {{incident_id}} dated {{incident_date}} regarding {{incident_summary}}.\n\nThe Incident Management Committee and Executive Management have reviewed this matter and recorded formal instructions regarding this case.\n\nKindly ensure full compliance with hospital standards and patient safety protocols.',
    });
    setActiveField('body_template');
    setMobilePane('editor');
    setEditorOpen(true);
  };

  const openEditModal = (tpl) => {
    setEditingTemplate(tpl);
    setCodeManuallyEdited(true);
    setForm({
      name: tpl.name || '',
      code: tpl.code || '',
      description: tpl.description || '',
      category: tpl.category || 'employee',
      reference_prefix: tpl.reference_prefix || (tpl.category === 'trainer' ? 'JPHRC/TRN' : 'JPHRC/IMC'),
      subject_template: tpl.subject_template || '',
      salutation_template: tpl.salutation_template || '{{salutation}}',
      body_template: tpl.body_template || '',
      mapped_outcomes: Array.isArray(tpl.mapped_outcomes) ? tpl.mapped_outcomes : [],
      requires_penalty: Boolean(tpl.requires_penalty),
      sort_order: typeof tpl.sort_order === 'number' ? tpl.sort_order : 100,
    });
    setActiveField('body_template');
    setMobilePane('editor');
    setEditorOpen(true);
  };

  const openDuplicateModal = (tpl) => {
    const baseName = `${tpl.name} (Copy)`;
    setEditingTemplate(null);
    setCodeManuallyEdited(false);
    setForm({
      name: baseName,
      code: slugifyCode(baseName),
      description: tpl.description || '',
      category: tpl.category === 'trainer' ? 'employee' : (tpl.category || 'employee'),
      reference_prefix: tpl.reference_prefix || 'JPHRC/IMC',
      subject_template: tpl.subject_template || '',
      salutation_template: tpl.salutation_template || '{{salutation}}',
      body_template: tpl.body_template || '',
      mapped_outcomes: [],
      requires_penalty: Boolean(tpl.requires_penalty),
      sort_order: 120,
    });
    setActiveField('body_template');
    setMobilePane('editor');
    setEditorOpen(true);
  };

  const closeEditor = () => {
    setEditorOpen(false);
    setEditingTemplate(null);
    setForm(EMPTY_FORM);
  };

  const handleNameChange = (val) => {
    setForm((prev) => ({
      ...prev,
      name: val,
      ...(editingTemplate || codeManuallyEdited ? {} : { code: slugifyCode(val) }),
    }));
  };

  const handleCategoryChange = (nextCategory) => {
    setForm((prev) => {
      const nextPrefix =
        nextCategory === 'trainer' && prev.reference_prefix === 'JPHRC/IMC'
          ? 'JPHRC/TRN'
          : nextCategory === 'employee' && prev.reference_prefix === 'JPHRC/TRN'
            ? 'JPHRC/IMC'
            : prev.reference_prefix;
      return {
        ...prev,
        category: nextCategory,
        reference_prefix: nextPrefix,
        ...(nextCategory === 'trainer' ? { mapped_outcomes: [], requires_penalty: false } : {}),
      };
    });
  };

  const toggleOutcome = (outcome) => {
    setForm((prev) => {
      const exists = prev.mapped_outcomes.includes(outcome);
      return {
        ...prev,
        mapped_outcomes: exists
          ? prev.mapped_outcomes.filter((o) => o !== outcome)
          : [...prev.mapped_outcomes, outcome],
      };
    });
  };

  const insertTokenAtCursor = (token) => {
    const fieldKey = activeField || 'body_template';
    const refMap = {
      subject_template: subjectInputRef,
      salutation_template: salutationInputRef,
      body_template: bodyTextareaRef,
    };
    const el = refMap[fieldKey]?.current;
    const currentVal = String(form[fieldKey] || '');

    if (el && typeof el.selectionStart === 'number') {
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const updated = `${currentVal.slice(0, start)}${token}${currentVal.slice(end)}`;
      setForm((prev) => ({ ...prev, [fieldKey]: updated }));
      requestAnimationFrame(() => {
        el.focus();
        const nextPos = start + token.length;
        el.setSelectionRange(nextPos, nextPos);
      });
    } else {
      const separator = currentVal && !currentVal.endsWith(' ') && !currentVal.endsWith('\n') ? ' ' : '';
      setForm((prev) => ({ ...prev, [fieldKey]: `${currentVal}${separator}${token}` }));
    }
  };

  const handleSave = (e) => {
    e?.preventDefault();
    if (!form.name.trim()) {
      toast.error('Please enter a template name.');
      return;
    }
    if (!editingTemplate && (!form.code.trim() || slugifyCode(form.code).length < 2)) {
      toast.error('Please provide a valid template code (at least 2 letters/numbers).');
      return;
    }
    if (!form.subject_template.trim()) {
      toast.error('Please enter a subject template.');
      return;
    }
    if (!form.body_template.trim()) {
      toast.error('Please enter the letter body template.');
      return;
    }

    saveMutation.mutate({
      id: editingTemplate?.id || null,
      payload: {
        name: form.name.trim(),
        code: editingTemplate ? editingTemplate.code : slugifyCode(form.code),
        description: form.description.trim(),
        category: form.category,
        reference_prefix: form.reference_prefix.trim() || (form.category === 'trainer' ? 'JPHRC/TRN' : 'JPHRC/IMC'),
        subject_template: form.subject_template.trim(),
        salutation_template: form.salutation_template.trim() || '{{salutation}}',
        body_template: form.body_template,
        mapped_outcomes: form.category === 'trainer' ? [] : form.mapped_outcomes,
        requires_penalty: form.category === 'trainer' ? false : Boolean(form.requires_penalty),
        sort_order: Number(form.sort_order) || 100,
      },
    });
  };

  // Counts & filtering
  const counts = useMemo(() => {
    const active = templates.filter((t) => t.is_active);
    return {
      all: templates.length,
      employee: active.filter((t) => t.category === 'employee').length,
      trainer: active.filter((t) => t.category === 'trainer').length,
      inactive: templates.filter((t) => !t.is_active).length,
    };
  }, [templates]);

  const filteredTemplates = useMemo(() => {
    const q = search.trim().toLowerCase();
    return templates.filter((t) => {
      if (filterTab === 'employee' && (!t.is_active || t.category !== 'employee')) return false;
      if (filterTab === 'trainer' && (!t.is_active || t.category !== 'trainer')) return false;
      if (filterTab === 'inactive' && t.is_active) return false;

      if (!q) return true;
      return (
        t.name?.toLowerCase().includes(q) ||
        t.code?.toLowerCase().includes(q) ||
        t.description?.toLowerCase().includes(q) ||
        t.subject_template?.toLowerCase().includes(q) ||
        (t.mapped_outcomes || []).some((o) => o.toLowerCase().includes(q))
      );
    });
  }, [templates, filterTab, search]);

  // Grouped placeholders filtered by selected template category
  const groupedPlaceholders = useMemo(() => {
    const visible = placeholders.filter(
      (p) => p.scope === 'all' || p.scope === form.category
    );
    const groups = new Map();
    for (const item of visible) {
      if (!groups.has(item.group)) groups.set(item.group, []);
      groups.get(item.group).push(item);
    }
    return Array.from(groups.entries());
  }, [placeholders, form.category]);

  // Live preview context & rendered strings
  const previewData = useMemo(() => {
    const persona = SAMPLE_PERSONAS[samplePersona] || SAMPLE_PERSONAS.staff;
    const prefix = form.reference_prefix.trim() || (form.category === 'trainer' ? 'JPHRC/TRN' : 'JPHRC/IMC');
    const year = new Date().getFullYear();
    const refNumber = `${prefix}/${year}/001`;
    const todayIso = new Date().toISOString().split('T')[0];
    const [yyyy, mm, dd] = todayIso.split('-');
    const todayFormatted = `${dd}-${mm}-${yyyy}`;

    const ctx = {
      employee_name: persona.employee_name,
      employee_id: persona.employee_id,
      designation: persona.designation,
      department: persona.department,
      salutation: persona.salutation,
      incident_id: `JPHRC/IMS/${year}/0042`,
      incident_date: '24-11-2026',
      incident_category: 'Medication Related',
      incident_type: 'Wrong Dose Administration',
      incident_summary: 'medication dosage discrepancy noticed during routine ICU medication reconciliation',
      location: 'Dandiapali Main Hospital - ICU Ward 2',
      date: todayFormatted,
      reference_number: refNumber,
      penalty_amount: '₹1,500/-',
      penalty_amount_words: 'Rupees One Thousand Five Hundred only',
      training_topic: 'Medication Safety & Five Rights SOP',
      target_date: '09-12-2026',
      trainee_list:
        '• Rahul Sharma (NURSING SERVICES - ICU-1 (NS 11) - Senior Staff Nurse)\n• Priya Nair (NURSING SERVICES - ICU-2 (NS 13) - Staff Nurse)',
      training_instructions:
        '• Specific Instructions / Focus Areas:\nConduct practical medication double-check walkthrough and verify competency checklist.',
    };

    return {
      persona,
      refNumber,
      letterDate: todayIso,
      subject: interpolatePreview(form.subject_template || form.name || '[Subject Line]', ctx),
      salutation: interpolatePreview(form.salutation_template || '{{salutation}}', ctx) || persona.salutation,
      body: interpolatePreview(form.body_template || 'Start typing your letter template body on the left...', ctx),
      penaltyAmount: form.requires_penalty && form.category !== 'trainer' ? 1500 : null,
      penaltyAmountWords: form.requires_penalty && form.category !== 'trainer' ? 'Rupees One Thousand Five Hundred only' : null,
    };
  }, [form, samplePersona]);

  const isProtectedSystem = editingTemplate?.code === 'trainer_appointment_letter';

  return (
    <div className="space-y-6 pb-14 w-full">
      {/* Page Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-800 font-display flex items-center gap-2.5">
            <ScrollText size={24} className="text-indigo-600" />
            Letter Templates
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Configure official hospital letter formats, outcome mappings, and dynamic placeholders with live letterhead previews.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreateModal}
          className="btn-primary self-start md:self-auto flex items-center gap-2 shadow-sm"
        >
          <Plus size={16} /> New Template
        </button>
      </div>

      {/* Immutability Safety Notice */}
      <div className="flex items-start gap-2.5 p-3.5 rounded-xl bg-blue-50/70 border border-blue-200/80 text-xs text-blue-900">
        <Info size={16} className="text-blue-600 shrink-0 mt-0.5" />
        <p className="leading-relaxed">
          <strong>Historical Letter Protection:</strong> Every drafted, approved, and dispatched letter stores its own permanent text snapshot and archived PDF. Editing, deactivating, or deleting a template here will <strong>never</strong> alter or break letters already issued in the past.
        </p>
      </div>

      {/* Filter Tabs + Search */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-2xs flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap bg-slate-100 p-1 rounded-xl border border-slate-200 gap-1">
          {[
            { id: 'all', label: `All Templates (${counts.all})` },
            { id: 'employee', label: `Employee Letters (${counts.employee})` },
            { id: 'trainer', label: `Trainer Appointment (${counts.trainer})` },
            { id: 'inactive', label: `Inactive (${counts.inactive})` },
          ].map((tab) => (
            <button
              type="button"
              key={tab.id}
              onClick={() => setFilterTab(tab.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                filterTab === tab.id
                  ? 'bg-white text-indigo-700 shadow-2xs border border-slate-200/60'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="relative w-full lg:w-80">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name, code, or outcome..."
            className="input pl-9 pr-8 py-1.5 text-xs w-full"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
              title="Clear search"
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Content */}
      {isError ? (
        <div className="space-y-3">
          <Alert
            type="error"
            title="Failed to load Letter Templates"
            message={getApiErrorMessage(error, 'Could not load letter templates.')}
          />
          <button type="button" onClick={() => refetch()} className="btn-secondary btn-sm flex items-center gap-1.5">
            <RefreshCw size={14} /> Retry
          </button>
        </div>
      ) : isLoading ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-12 flex flex-col items-center justify-center gap-3">
          <Spinner size={28} />
          <p className="text-sm text-slate-500">Loading letter templates…</p>
        </div>
      ) : filteredTemplates.length === 0 ? (
        <EmptyState
          icon={ScrollText}
          title={search ? 'No matching letter templates' : 'No templates in this view'}
          message={
            search
              ? 'Try another template name, code, or mapped outcome.'
              : filterTab === 'inactive'
                ? 'There are currently no deactivated letter templates.'
                : 'Create a letter template to standardize official hospital communications.'
          }
          action={
            !search && filterTab !== 'inactive' && (
              <button type="button" onClick={openCreateModal} className="btn-primary btn-sm flex items-center gap-1.5">
                <Plus size={14} /> Create Template
              </button>
            )
          }
        />
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          {filteredTemplates.map((tpl) => {
            const isProtected = tpl.code === 'trainer_appointment_letter';
            const usageCount = Number(tpl.usage_count || 0);

            return (
              <div
                key={tpl.id}
                className={`bg-white rounded-2xl border p-5 shadow-2xs transition-all flex flex-col justify-between gap-4 ${
                  tpl.is_active
                    ? 'border-slate-200 hover:border-indigo-300'
                    : 'border-slate-200/80 bg-slate-50/70 opacity-85'
                }`}
              >
                <div className="space-y-3">
                  {/* Card Top Row */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-base font-bold text-slate-800 leading-snug">{tpl.name}</h3>
                        {!tpl.is_active && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-200 text-slate-600 uppercase">
                            Inactive
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-mono text-[11px] bg-slate-100 text-slate-600 px-2 py-0.5 rounded border border-slate-200">
                          {tpl.code}
                        </span>
                        {tpl.category === 'trainer' ? (
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                            <GraduationCap size={11} /> Trainer Appointment
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200">
                            <FileText size={11} /> Employee Letter
                          </span>
                        )}
                        {tpl.requires_penalty && (
                          <span className="inline-flex items-center gap-0.5 text-[10px] font-bold px-2 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200">
                            <IndianRupee size={10} /> Financial Penalty
                          </span>
                        )}
                        <span className="text-[10px] font-semibold text-slate-500 bg-slate-50 border border-slate-200 px-2 py-0.5 rounded">
                          Prefix: {tpl.reference_prefix}
                        </span>
                        {usageCount > 0 && (
                          <span className="text-[10px] font-semibold text-slate-600 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded">
                            {usageCount} Issued
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {tpl.description && (
                    <p className="text-xs text-slate-500 leading-relaxed">{tpl.description}</p>
                  )}

                  {/* Subject snippet */}
                  <div className="bg-slate-50 rounded-xl border border-slate-200/80 px-3 py-2 text-xs">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-0.5">
                      Subject Template
                    </span>
                    <p className="font-semibold text-slate-700 truncate" title={tpl.subject_template}>
                      {tpl.subject_template}
                    </p>
                  </div>

                  {/* Mapped Outcomes */}
                  {tpl.category === 'employee' && (
                    <div className="space-y-1">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1">
                        <Tag size={10} /> Mapped Outcomes
                      </span>
                      {tpl.mapped_outcomes?.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {tpl.mapped_outcomes.map((o) => (
                            <span
                              key={o}
                              className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-indigo-50/70 text-indigo-800 border border-indigo-200/70"
                            >
                              {o}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <p className="text-[11px] text-slate-400 italic">
                          Manual selection only (no auto-mapped outcomes)
                        </p>
                      )}
                    </div>
                  )}
                </div>

                {/* Card Footer Actions */}
                <div className="flex items-center justify-between gap-2 pt-3 border-t border-slate-100 flex-wrap">
                  <button
                    type="button"
                    onClick={() => openEditModal(tpl)}
                    className="btn-secondary btn-sm text-xs flex items-center gap-1.5 text-indigo-700 border-indigo-200 hover:bg-indigo-50"
                  >
                    <Pencil size={13} /> Edit &amp; Preview
                  </button>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => openDuplicateModal(tpl)}
                      className="p-1.5 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-100 border border-transparent hover:border-slate-200 transition-colors"
                      title="Duplicate as new custom template"
                    >
                      <Copy size={14} />
                    </button>

                    {isProtected ? (
                      <span
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold text-slate-400 bg-slate-100 cursor-not-allowed"
                        title="Core Trainer Appointment template cannot be deleted or deactivated (you can edit its wording anytime)"
                      >
                        <Lock size={12} /> Protected
                      </span>
                    ) : tpl.is_active ? (
                      <>
                        <button
                          type="button"
                          onClick={() => setDeactivateTarget(tpl)}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-amber-700 hover:bg-amber-50 border border-transparent hover:border-amber-200 transition-colors"
                          title="Deactivate template (hides from new letter drafting)"
                        >
                          <Archive size={14} />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(tpl)}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-rose-700 hover:bg-rose-50 border border-transparent hover:border-rose-200 transition-colors"
                          title={usageCount > 0 ? 'Deactivate (has historical letters)' : 'Delete template permanently'}
                        >
                          <Trash2 size={14} />
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => restoreMutation.mutate(tpl.id)}
                          disabled={restoreMutation.isPending}
                          className="px-2.5 py-1 rounded-lg text-xs font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 flex items-center gap-1 transition-colors"
                        >
                          <RotateCcw size={12} /> Restore
                        </button>
                        {usageCount === 0 && (
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(tpl)}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-rose-700 hover:bg-rose-50 border border-transparent hover:border-rose-200 transition-colors"
                            title="Delete template permanently"
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Split-Pane Editor + Live A4 Letterhead Preview Modal */}
      <Modal
        open={editorOpen}
        onClose={() => !saveMutation.isPending && closeEditor()}
        title={editingTemplate ? `Edit Letter Template — ${editingTemplate.name}` : 'Create New Letter Template'}
        size="workspace"
        bodyClassName="p-0 flex flex-col"
        footer={
          <div className="flex items-center justify-between w-full gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <div className="flex lg:hidden bg-slate-100 p-0.5 rounded-lg border border-slate-200 text-xs font-bold">
                <button
                  type="button"
                  onClick={() => setMobilePane('editor')}
                  className={`px-3 py-1 rounded-md ${mobilePane === 'editor' ? 'bg-white text-indigo-700 shadow-2xs' : 'text-slate-500'}`}
                >
                  Editor
                </button>
                <button
                  type="button"
                  onClick={() => setMobilePane('preview')}
                  className={`px-3 py-1 rounded-md ${mobilePane === 'preview' ? 'bg-white text-indigo-700 shadow-2xs' : 'text-slate-500'}`}
                >
                  Live Preview
                </button>
              </div>
              <span className="hidden lg:inline-flex items-center gap-1.5 text-xs text-slate-500">
                <Sparkles size={13} className="text-indigo-500" />
                Live A4 Letterhead updates as you type · Historical letters stay untouched
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={closeEditor}
                disabled={saveMutation.isPending}
                className="btn-secondary btn-sm"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSave}
                disabled={saveMutation.isPending}
                className="btn-primary btn-sm flex items-center gap-1.5"
              >
                {saveMutation.isPending && <Spinner size={14} className="text-white" />}
                {editingTemplate ? 'Save Template Changes' : 'Create Template'}
              </button>
            </div>
          </div>
        }
      >
        <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 overflow-hidden">
          {/* LEFT PANE: Independently Scrollable Template Editor (5/12 = ~42%) */}
          <form
            onSubmit={handleSave}
            className={`lg:col-span-5 h-full overflow-y-auto p-5 space-y-4 bg-white lg:border-r lg:border-slate-200 ${mobilePane === 'preview' ? 'hidden lg:block' : 'block'}`}
          >
            {/* Name & Code */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="field-label text-xs">
                  Template Name <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  maxLength={150}
                  value={form.name}
                  onChange={(e) => handleNameChange(e.target.value)}
                  placeholder="e.g., Show Cause Notice"
                  className="input text-sm"
                  required
                />
              </div>
              <div>
                <label className="field-label text-xs">
                  Template Code <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  maxLength={80}
                  value={form.code}
                  disabled={Boolean(editingTemplate)}
                  onChange={(e) => {
                    setCodeManuallyEdited(true);
                    setForm((prev) => ({ ...prev, code: slugifyCode(e.target.value) }));
                  }}
                  placeholder="e.g., show_cause_notice"
                  className={`input text-sm font-mono ${editingTemplate ? 'bg-slate-100 text-slate-500 cursor-not-allowed' : ''}`}
                  required
                />
                <p className="text-[10px] text-slate-400 mt-0.5">
                  {editingTemplate ? 'Locked after creation to keep references stable.' : 'Auto-generated slug (lowercase letters, numbers, underscores).'}
                </p>
              </div>
            </div>

            {/* Category, Prefix, Sort Order */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="field-label text-xs">Template Category</label>
                <select
                  value={form.category}
                  disabled={isProtectedSystem}
                  onChange={(e) => handleCategoryChange(e.target.value)}
                  className="select text-xs py-2"
                >
                  <option value="employee">Employee Letter</option>
                  <option value="trainer">Trainer Appointment</option>
                </select>
              </div>
              <div>
                <label className="field-label text-xs">Reference Prefix</label>
                <input
                  type="text"
                  maxLength={40}
                  value={form.reference_prefix}
                  onChange={(e) => setForm((prev) => ({ ...prev, reference_prefix: e.target.value }))}
                  placeholder="JPHRC/IMC"
                  className="input text-xs font-mono py-2"
                />
              </div>
              <div>
                <label className="field-label text-xs">Display Order</label>
                <input
                  type="number"
                  min={0}
                  max={9999}
                  value={form.sort_order}
                  onChange={(e) => setForm((prev) => ({ ...prev, sort_order: e.target.value }))}
                  className="input text-xs py-2"
                />
              </div>
            </div>

            {/* Description */}
            <div>
              <label className="field-label text-xs">Helper Description (Shown in Drafting Dropdown)</label>
              <input
                type="text"
                value={form.description}
                onChange={(e) => setForm((prev) => ({ ...prev, description: e.target.value }))}
                placeholder="Short note explaining when IMC should choose this template"
                className="input text-xs"
              />
            </div>

            {/* Outcome Mapping & Financial Penalty Toggle (Employee Letters Only) */}
            {form.category === 'employee' && (
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-xs font-bold text-slate-800">Requires Financial Penalty Box</p>
                    <p className="text-[11px] text-slate-500">
                      Automatically displays the INR penalty amount &amp; salary deduction box during drafting.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={form.requires_penalty}
                    onClick={() => setForm((prev) => ({ ...prev, requires_penalty: !prev.requires_penalty }))}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                      form.requires_penalty ? 'bg-rose-600' : 'bg-slate-300'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                        form.requires_penalty ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                <div className="pt-2.5 border-t border-slate-200 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-slate-700">
                      Mapped Management Outcomes ({form.mapped_outcomes.length})
                    </label>
                    {form.mapped_outcomes.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setForm((prev) => ({ ...prev, mapped_outcomes: [] }))}
                        className="text-[11px] font-semibold text-rose-600 hover:text-rose-700"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-500">
                    When Management approves one of these outcomes, IMC automatically pre-selects this template.
                  </p>
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {outcomeOptions.filter((o) => o !== 'No Action').map((outcome) => {
                      const active = form.mapped_outcomes.includes(outcome);
                      return (
                        <button
                          type="button"
                          key={outcome}
                          onClick={() => toggleOutcome(outcome)}
                          className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold border transition-all ${
                            active
                              ? 'bg-indigo-600 text-white border-indigo-600 shadow-2xs'
                              : 'bg-white text-slate-600 border-slate-200 hover:border-indigo-300 hover:text-indigo-700'
                          }`}
                        >
                          {active && <Check size={11} strokeWidth={3} />}
                          {outcome}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* Subject & Salutation */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label className="field-label text-xs">
                  Subject Template <span className="text-red-500">*</span>
                </label>
                <input
                  ref={subjectInputRef}
                  type="text"
                  maxLength={300}
                  value={form.subject_template}
                  onFocus={() => setActiveField('subject_template')}
                  onChange={(e) => setForm((prev) => ({ ...prev, subject_template: e.target.value }))}
                  placeholder="e.g., Warning Letter — Incident {{incident_id}}"
                  className="input text-xs font-semibold"
                  required
                />
              </div>
              <div>
                <label className="field-label text-xs">Salutation</label>
                <input
                  ref={salutationInputRef}
                  type="text"
                  maxLength={150}
                  value={form.salutation_template}
                  onFocus={() => setActiveField('salutation_template')}
                  onChange={(e) => setForm((prev) => ({ ...prev, salutation_template: e.target.value }))}
                  placeholder="{{salutation}}"
                  className="input text-xs"
                />
              </div>
            </div>

            {/* One-Click Dynamic Placeholder Insert Bar */}
            <div className="p-3 rounded-xl bg-indigo-50/60 border border-indigo-200/80 space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-[11px] font-bold text-indigo-900 flex items-center gap-1.5">
                  <Sparkles size={13} className="text-indigo-600" />
                  Dynamic Placeholders (Click to insert at cursor)
                </span>
                <span className="text-[10px] font-semibold text-indigo-700 bg-white px-2 py-0.5 rounded border border-indigo-200">
                  Target: {activeField === 'subject_template' ? 'Subject' : activeField === 'salutation_template' ? 'Salutation' : 'Letter Body'}
                </span>
              </div>

              <div className="space-y-2">
                {groupedPlaceholders.map(([groupName, tokens]) => (
                  <div key={groupName} className="space-y-1">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block">
                      {groupName}
                    </span>
                    <div className="flex flex-wrap gap-1">
                      {tokens.map((p) => (
                        <button
                          type="button"
                          key={p.token}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => insertTokenAtCursor(p.token)}
                          title={`${p.label} — Sample: ${p.sample}`}
                          className="px-2 py-0.5 rounded-md bg-white hover:bg-indigo-600 text-indigo-700 hover:text-white border border-indigo-200 hover:border-indigo-600 font-mono text-[11px] font-semibold transition-colors shadow-2xs"
                        >
                          {p.token}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Body Template Editor */}
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="field-label text-xs mb-0">
                  Letter Body Template <span className="text-red-500">*</span>
                </label>
                <span className="text-[11px] text-slate-400">
                  Separate paragraphs with a blank line · {form.body_template.length} chars
                </span>
              </div>
              <textarea
                ref={bodyTextareaRef}
                rows={12}
                value={form.body_template}
                onFocus={() => setActiveField('body_template')}
                onChange={(e) => setForm((prev) => ({ ...prev, body_template: e.target.value }))}
                placeholder="Write the official letter body using {{incident_id}}, {{incident_date}}, {{designation}}, etc."
                className="input text-xs leading-relaxed font-sans w-full"
                required
              />
            </div>

            {form.requires_penalty && form.category === 'employee' && !form.body_template.includes('{{penalty_amount}}') && (
              <div className="flex items-center gap-2 p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
                <ShieldAlert size={15} className="text-amber-600 shrink-0" />
                <span>
                  Tip: Consider inserting <code className="font-mono font-bold">{'{{penalty_amount}}'}</code> and{' '}
                  <code className="font-mono font-bold">{'{{penalty_amount_words}}'}</code> inside the body text.
                </span>
              </div>
            )}
          </form>

          {/* RIGHT PANE: Independently Scrollable True ISO A4 Letterhead Preview (7/12 = ~58%) */}
          <div className={`lg:col-span-7 h-full min-h-0 flex flex-col ${mobilePane === 'editor' ? 'hidden lg:flex' : 'flex'}`}>
            <HospitalLetterhead
              refNumber={previewData.refNumber}
              letterDate={previewData.letterDate}
              recipientName={previewData.persona.employee_name}
              recipientEmpNo={previewData.persona.employee_id}
              recipientDepartment={previewData.persona.department}
              recipientDesignation={previewData.persona.designation}
              subject={previewData.subject}
              salutation={previewData.salutation}
              bodyContent={previewData.body}
              penaltyAmount={previewData.penaltyAmount}
              penaltyAmountWords={previewData.penaltyAmountWords}
              status="approved"
              draftedByName="IMC Convenor (Sample)"
              approvedByName="Executive Management (Sample)"
              approvedAt={previewData.letterDate}
              ccList={[{ name: 'Human Resources Department', designation: 'For Personal File & Record' }]}
              fillHeight
              toolbarLeft={
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                    <Eye size={14} className="text-indigo-600" />
                    Live Preview
                  </span>
                  <div className="flex items-center gap-0.5 bg-white p-0.5 rounded-lg border border-slate-200 text-[11px] font-semibold">
                    {Object.entries(SAMPLE_PERSONAS).map(([key, p]) => (
                      <button
                        type="button"
                        key={key}
                        onClick={() => setSamplePersona(key)}
                        className={`px-2 py-0.5 rounded-md transition-colors ${
                          samplePersona === key
                            ? 'bg-indigo-600 text-white shadow-2xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>
              }
            />
          </div>
        </div>
      </Modal>

      {/* Deactivate Confirmation */}
      <ConfirmDialog
        open={Boolean(deactivateTarget)}
        onClose={() => !deactivateMutation.isPending && setDeactivateTarget(null)}
        onConfirm={() => deactivateTarget && deactivateMutation.mutate(deactivateTarget.id)}
        loading={deactivateMutation.isPending}
        title="Deactivate Letter Template?"
        message={
          deactivateTarget
            ? `Deactivating "${deactivateTarget.name}" hides it from future letter drafting while leaving all previously drafted and dispatched letters completely untouched. You can restore it anytime from the Inactive tab.`
            : ''
        }
        confirmText="Deactivate"
        variant="warning"
      />

      {/* Delete / Smart Remove Confirmation */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => !deleteMutation.isPending && setDeleteTarget(null)}
        onConfirm={() => deleteTarget && deleteMutation.mutate(deleteTarget.id)}
        loading={deleteMutation.isPending}
        title={
          Number(deleteTarget?.usage_count || 0) > 0
            ? 'Deactivate Referenced Letter Template?'
            : 'Delete Letter Template Permanently?'
        }
        message={
          deleteTarget
            ? Number(deleteTarget.usage_count || 0) > 0
              ? `"${deleteTarget.name}" has been used by ${deleteTarget.usage_count} historical letter(s). To preserve full audit traceability, confirming will deactivate it instead of permanently erasing it. Previously issued letters remain completely unchanged.`
              : `Are you sure you want to permanently delete "${deleteTarget.name}"? No historical letters reference this template.`
            : ''
        }
        confirmText={Number(deleteTarget?.usage_count || 0) > 0 ? 'Deactivate Safely' : 'Delete Permanently'}
        variant="danger"
      />
    </div>
  );
}
