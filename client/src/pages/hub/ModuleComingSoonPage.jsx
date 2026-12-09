import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft, ShieldAlert, Scale, MessageSquareHeart, Lock,
  Clock, CheckCircle2, LayoutGrid, LogOut, Bell, Briefcase
} from 'lucide-react';
import { useAuthStore } from '../../store/authStore';
import { useIdleLogout } from '../../hooks/useIdleLogout';
import { useSocket } from '../../hooks/useSocket';
import { platformApi } from '../../api';
import { Spinner } from '../../components/ui';
import { getRoleDashboard } from '../../utils/helpers';
import logoImg from '../../assets/logo.webp';

const ACCESS_MODE_LABELS = {
  privileged: 'Governance / Committee Oversight',
  initiator: 'Eligible Leader (In-Charge & Above)',
  assigned_tasks_only: 'Assigned Actions Only',
};

export default function ModuleComingSoonPage({ moduleKey = 'suo_moto' }) {
  const { user, logout } = useAuthStore();
  const navigate = useNavigate();

  useIdleLogout();
  useSocket();

  const isSuoMoto = moduleKey === 'suo_moto';

  // Server-side Suo Moto gate verification — never rely solely on client state
  const {
    data: suoMotoGate,
    isLoading: isCheckingSuoMoto,
    isError: isSuoMotoDenied,
  } = useQuery({
    queryKey: ['suo-moto-access-check', user?.id, user?.role],
    queryFn: () => platformApi.checkSuoMotoAccess().then((r) => r.data),
    enabled: isSuoMoto,
    retry: false,
  });

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  const imsPath = getRoleDashboard(user);
  const canShowSuoMotoPill = Boolean(user?.suoMotoAccess?.canSeeSuoMoto || suoMotoGate?.allowed);

  return (
    <div className="flex-1 min-h-0 h-full flex flex-col overflow-y-auto bg-slate-50">
      {/* Shared Lightweight Governance Header */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-30 flex-shrink-0">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <Link to="/hub" className="flex items-center gap-2.5 min-w-0 group">
              <img src={logoImg} alt="JPHRC Logo" className="w-9 h-9 object-contain flex-shrink-0" />
              <div className="min-w-0">
                <p className="text-sm font-bold text-slate-900 font-display leading-tight truncate group-hover:text-emerald-700 transition-colors">
                  JPHRC Governance Portal
                </p>
                <p className="text-[10px] text-slate-500 leading-tight truncate">
                  Incident &middot; Suo Moto &middot; Grievance
                </p>
              </div>
            </Link>
          </div>

          {/* Compact Quick Module Switcher */}
          <nav className="hidden md:flex items-center gap-1 bg-slate-100 p-1 rounded-xl border border-slate-200/80">
            <Link
              to="/hub"
              className="px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-600 hover:text-slate-900 hover:bg-white transition-colors inline-flex items-center gap-1.5"
            >
              <LayoutGrid size={13} /> Hub
            </Link>
            <Link
              to={imsPath}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-600 hover:text-emerald-800 hover:bg-white transition-colors inline-flex items-center gap-1.5"
            >
              <ShieldAlert size={13} /> IMS
            </Link>
            {canShowSuoMotoPill && (
              <Link
                to="/suo-moto"
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors inline-flex items-center gap-1.5 ${
                  isSuoMoto
                    ? 'bg-white text-amber-800 shadow-sm border border-amber-200/80'
                    : 'text-slate-600 hover:text-amber-800 hover:bg-white'
                }`}
              >
                <Scale size={13} /> Suo Moto
              </Link>
            )}
            <Link
              to="/grievance"
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors inline-flex items-center gap-1.5 ${
                !isSuoMoto
                  ? 'bg-white text-indigo-800 shadow-sm border border-indigo-200/80'
                  : 'text-slate-600 hover:text-indigo-800 hover:bg-white'
              }`}
            >
              <MessageSquareHeart size={13} /> Grievance
            </Link>
          </nav>

          <div className="flex items-center gap-2">
            <Link to="/notifications" className="btn-icon bg-slate-50 hover:bg-slate-100 border border-slate-200/70" title="Notifications">
              <Bell size={17} className="text-slate-700" />
            </Link>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold text-red-600 bg-red-50/70 hover:bg-red-100 border border-red-200/70 transition-colors"
            >
              <LogOut size={14} />
              <span className="hidden sm:inline">Sign Out</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-3xl w-full mx-auto px-4 sm:px-6 py-12 flex items-center justify-center">
        {isSuoMoto && isCheckingSuoMoto ? (
          <div className="bg-white rounded-3xl border border-slate-200 p-10 text-center shadow-sm w-full">
            <Spinner size={32} className="mx-auto mb-3" />
            <p className="text-sm text-slate-500 font-medium">Verifying module access...</p>
          </div>
        ) : isSuoMoto && (isSuoMotoDenied || !suoMotoGate?.allowed) ? (
          <div className="bg-white rounded-3xl border border-rose-200 p-8 sm:p-10 text-center shadow-sm w-full space-y-5">
            <div className="w-16 h-16 rounded-2xl bg-rose-50 border border-rose-200 text-rose-600 flex items-center justify-center mx-auto">
              <Lock size={30} />
            </div>
            <div className="space-y-2">
              <h1 className="text-2xl font-bold text-slate-900 font-display">Access Restricted</h1>
              <p className="text-sm text-slate-600 max-w-md mx-auto leading-relaxed">
                This governance module is restricted to authorized leadership (In-Charge &amp; above) and designated committee personnel.
              </p>
              <p className="text-xs text-slate-400">
                If you believe your HR designation should have access, please contact your System Administrator.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => navigate('/hub', { replace: true })}
                className="btn-primary inline-flex items-center gap-2"
              >
                <ArrowLeft size={16} /> Return to Governance Hub
              </button>
              <Link to={imsPath} className="btn-secondary inline-flex items-center gap-2">
                <ShieldAlert size={16} /> Go to IMS
              </Link>
            </div>
          </div>
        ) : isSuoMoto ? (
          <div className="bg-white rounded-3xl border border-amber-200/80 shadow-md overflow-hidden w-full">
            <div className="h-2 bg-gradient-to-r from-amber-500 to-orange-600" />
            <div className="p-8 sm:p-10 space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="w-14 h-14 rounded-2xl bg-amber-100 text-amber-800 flex items-center justify-center">
                  <Scale size={28} />
                </div>
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-amber-50 text-amber-800 border border-amber-200">
                  <Clock size={13} /> Phase 2 &middot; Coming Soon
                </span>
              </div>

              <div className="space-y-2">
                <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 font-display">
                  Suo Moto Management Module
                </h1>
                <p className="text-sm text-slate-600 leading-relaxed">
                  Your access to the Suo Moto workspace is verified and ready. The full Suo Moto case workflow is scheduled for activation in <strong>Phase 2</strong> while keeping live IMS uninterrupted.
                </p>
              </div>

              <div className="rounded-2xl bg-amber-50/70 border border-amber-200/80 p-4 space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-amber-900">Verified Access Mode</span>
                  <span className="font-bold text-amber-800 bg-white px-2.5 py-0.5 rounded-full border border-amber-200">
                    {ACCESS_MODE_LABELS[suoMotoGate?.accessMode] || 'Authorized'}
                  </span>
                </div>
                {suoMotoGate?.effectiveDesignation && (
                  <div className="flex items-center justify-between gap-2 text-xs text-amber-900/80">
                    <span className="inline-flex items-center gap-1.5">
                      <Briefcase size={13} /> HR Designation
                    </span>
                    <span className="font-semibold">{suoMotoGate.effectiveDesignation}</span>
                  </div>
                )}
              </div>

              <div className="space-y-2.5">
                <p className="text-xs font-bold uppercase tracking-wider text-slate-400">
                  Planned in Phase 2
                </p>
                <ul className="space-y-2 text-sm text-slate-600">
                  {[
                    'Proactive leadership-initiated compliance & policy violation cases (JPHRC/SM/...)',
                    'Independent Suo Moto Committee (SMC) review, investigation panels & offline meetings',
                    'Executive Management directives, formal A4 letters, QR verification & follow-up reminders',
                    'Conflict-of-interest recusal and strict privacy controls',
                  ].map((item) => (
                    <li key={item} className="flex items-start gap-2.5">
                      <CheckCircle2 size={16} className="text-amber-600 mt-0.5 flex-shrink-0" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-100">
                <Link to="/hub" className="btn-secondary inline-flex items-center gap-2">
                  <ArrowLeft size={16} /> Back to Governance Hub
                </Link>
                <Link to={imsPath} className="btn-primary inline-flex items-center gap-2">
                  <ShieldAlert size={16} /> Open IMS Workspace
                </Link>
              </div>
            </div>
          </div>
        ) : (
          <div className="bg-white rounded-3xl border border-indigo-200/80 shadow-md overflow-hidden w-full">
            <div className="h-2 bg-gradient-to-r from-indigo-600 to-blue-700" />
            <div className="p-8 sm:p-10 space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="w-14 h-14 rounded-2xl bg-indigo-100 text-indigo-700 flex items-center justify-center">
                  <MessageSquareHeart size={28} />
                </div>
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
                  <Clock size={13} /> Phase 3 &middot; Coming Soon
                </span>
              </div>

              <div className="space-y-2">
                <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 font-display">
                  Employee Grievance Module
                </h1>
                <p className="text-sm text-slate-600 leading-relaxed">
                  The confidential Employee Grievance Management workspace is scheduled for activation in <strong>Phase 3</strong>. All active JPHRC staff will be able to submit and track individual grievances securely from here.
                </p>
              </div>

              <div className="space-y-2.5">
                <p className="text-xs font-bold uppercase tracking-wider text-slate-400">
                  Planned in Phase 3
                </p>
                <ul className="space-y-2 text-sm text-slate-600">
                  {[
                    'Confidential staff grievance submission (JPHRC/GRV/...) with privacy protection',
                    'Dedicated Grievance & Counseling Officer triage, EGMC, and strictly walled ICC / POSH workflows',
                    'Cross-module redirection to IMS for operational incidents when needed',
                    'Executive Management directives, formal letters, follow-ups & immutable audit logging',
                  ].map((item) => (
                    <li key={item} className="flex items-start gap-2.5">
                      <CheckCircle2 size={16} className="text-indigo-600 mt-0.5 flex-shrink-0" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-100">
                <Link to="/hub" className="btn-secondary inline-flex items-center gap-2">
                  <ArrowLeft size={16} /> Back to Governance Hub
                </Link>
                <Link to={imsPath} className="btn-primary inline-flex items-center gap-2">
                  <ShieldAlert size={16} /> Open IMS Workspace
                </Link>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
