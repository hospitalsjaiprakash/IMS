import { useEffect, useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Bell, Settings, LogOut, ArrowRight, ShieldAlert, Scale, MessageSquareHeart,
  ShieldCheck, Sparkles, Clock, CheckCircle2, Users, FileSearch, SlidersHorizontal,
  AlertTriangle, Building2, Briefcase
} from 'lucide-react';
import { useAuthStore } from '../../store/authStore';
import { useIdleLogout } from '../../hooks/useIdleLogout';
import { useSocket } from '../../hooks/useSocket';
import { platformApi } from '../../api';
import { Spinner, Alert } from '../../components/ui';
import { getRoleDashboard, getApiErrorMessage } from '../../utils/helpers';
import toast from 'react-hot-toast';
import logoImg from '../../assets/logo.webp';

const MODULE_STYLES = {
  ims: {
    icon: ShieldAlert,
    accentBar: 'from-emerald-600 to-green-700',
    iconBg: 'bg-emerald-100 text-emerald-700',
    badgeCls: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    btnCls: 'bg-emerald-700 hover:bg-emerald-800 text-white shadow-sm shadow-emerald-700/20',
    ringHover: 'hover:border-emerald-300 hover:shadow-emerald-900/5',
  },
  suo_moto: {
    icon: Scale,
    accentBar: 'from-amber-500 to-orange-600',
    iconBg: 'bg-amber-100 text-amber-800',
    badgeCls: 'bg-amber-50 text-amber-800 border-amber-200',
    btnCls: 'bg-amber-600 hover:bg-amber-700 text-white shadow-sm shadow-amber-600/20',
    ringHover: 'hover:border-amber-300 hover:shadow-amber-900/5',
  },
  grievance: {
    icon: MessageSquareHeart,
    accentBar: 'from-indigo-600 to-blue-700',
    iconBg: 'bg-indigo-100 text-indigo-700',
    badgeCls: 'bg-indigo-50 text-indigo-700 border-indigo-200',
    btnCls: 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm shadow-indigo-600/20',
    ringHover: 'hover:border-indigo-300 hover:shadow-indigo-900/5',
  },
  platform_admin: {
    icon: ShieldCheck,
    accentBar: 'from-slate-800 to-slate-900',
    iconBg: 'bg-slate-100 text-slate-800',
    badgeCls: 'bg-slate-100 text-slate-700 border-slate-200',
    btnCls: 'bg-slate-800 hover:bg-slate-900 text-white shadow-sm',
    ringHover: 'hover:border-slate-400 hover:shadow-slate-900/5',
  },
};

export default function ModuleHubPage() {
  const { user, logout, refreshUser } = useAuthStore();
  const navigate = useNavigate();
  const [navigatingKey, setNavigatingKey] = useState(null);

  useIdleLogout();
  useSocket();

  useEffect(() => {
    refreshUser();
  }, [refreshUser]);

  const {
    data: hubData,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: ['platform-hub-summary', user?.id, user?.role],
    queryFn: () => platformApi.getHubSummary().then((r) => r.data),
    staleTime: 15000,
  });

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  const openAdminTarget = async (targetPath) => {
    setNavigatingKey(targetPath);
    try {
      if (user?.isSystemAdmin && user?.role !== 'system_admin') {
        const res = await useAuthStore.getState().switchRole({ targetRole: 'system_admin' });
        if (!res.success) {
          toast.error(res.error || 'Could not switch to System Administrator mode.');
          return;
        }
      }
      navigate(targetPath);
    } finally {
      setNavigatingKey(null);
    }
  };

  const handleOpenModule = async (mod) => {
    if (mod.key === 'platform_admin') {
      await openAdminTarget(mod.entryPath || '/admin/users');
      return;
    }
    if (mod.key === 'ims') {
      navigate(mod.entryPath || getRoleDashboard(user));
      return;
    }
    navigate(mod.entryPath);
  };

  const visibleModules = (hubData?.modules || []).filter((m) => m.visible);
  const totalUnread = hubData?.totalUnread || 0;
  const maintenanceMode = Boolean(hubData?.maintenanceMode || user?.maintenanceMode);
  const displayName = hubData?.user?.fullName || user?.fullName || 'Hospital Staff';
  const empId = hubData?.user?.employeeId || user?.employeeId || '';
  const dept = hubData?.user?.department || user?.department || '';
  const desig = hubData?.user?.designation || user?.designation || '';
  const isRootAdmin = Boolean(hubData?.user?.isRootAdmin || String(empId).trim() === '00000');

  return (
    <div className="flex-1 min-h-0 h-full flex flex-col overflow-y-auto bg-gradient-to-br from-slate-50 via-white to-emerald-50/40">
      {/* Top Portal Header */}
      <header className="bg-white/95 backdrop-blur-md border-b border-slate-200/80 sticky top-0 z-30 flex-shrink-0">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <img src={logoImg} alt="JPHRC Logo" className="w-10 h-10 object-contain flex-shrink-0" />
            <div className="min-w-0">
              <p className="text-sm sm:text-base font-bold text-slate-900 font-display leading-tight truncate">
                JPHRC Governance Portal
              </p>
              <p className="text-[11px] text-slate-500 leading-tight truncate">
                Incident &middot; Suo Moto &middot; Grievance Management
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 flex-shrink-0">
            <Link
              to="/notifications"
              className="btn-icon relative bg-slate-50 hover:bg-slate-100 border border-slate-200/80"
              aria-label="View notifications"
              title="Notifications"
            >
              <Bell size={18} className="text-slate-700" />
              {totalUnread > 0 && (
                <span className="absolute -top-1 -right-1 bg-red-600 text-white text-[10px] font-bold rounded-full flex items-center justify-center min-w-[18px] min-h-[18px] px-1">
                  {totalUnread > 99 ? '99+' : totalUnread}
                </span>
              )}
            </Link>

            <Link
              to="/settings"
              className="btn-icon bg-slate-50 hover:bg-slate-100 border border-slate-200/80"
              aria-label="Account settings"
              title="Account Settings"
            >
              <Settings size={18} className="text-slate-700" />
            </Link>

            <div className="hidden md:flex items-center gap-2.5 pl-2 border-l border-slate-200">
              <div className="w-8 h-8 rounded-xl bg-emerald-100 flex items-center justify-center text-emerald-800 font-bold text-xs">
                {displayName.charAt(0).toUpperCase()}
              </div>
              <div className="text-left leading-tight">
                <p className="text-xs font-bold text-slate-800 max-w-[150px] truncate">{displayName}</p>
                <p className="text-[10px] font-mono text-slate-500">{empId}</p>
              </div>
            </div>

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

      {maintenanceMode && (
        <div className="bg-amber-100 border-b border-amber-300 px-4 py-2 text-xs font-semibold text-amber-900 flex items-center justify-center gap-2 flex-shrink-0">
          <AlertTriangle size={14} />
          <span>SYSTEM MAINTENANCE MODE ACTIVE — Submission of new reports is temporarily paused for staff.</span>
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10 space-y-8">
        {/* Hero / Welcome Banner */}
        <section className="relative overflow-hidden rounded-3xl bg-gradient-to-r from-emerald-900 via-green-900 to-slate-900 text-white p-6 sm:p-8 shadow-xl shadow-emerald-950/10">
          <div className="absolute -right-12 -top-12 w-56 h-56 rounded-full bg-emerald-400/10 blur-2xl pointer-events-none" />
          <div className="absolute right-24 -bottom-16 w-44 h-44 rounded-full bg-amber-300/10 blur-2xl pointer-events-none" />

          <div className="relative z-10 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
            <div className="space-y-2.5 max-w-2xl">
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/10 border border-white/15 text-[11px] font-semibold tracking-wide text-emerald-100">
                <Sparkles size={12} />
                Jaiprakash Hospital &amp; Research Centre
              </div>
              <h1 className="text-2xl sm:text-3xl font-bold font-display tracking-tight text-white">
                Welcome, {displayName}
              </h1>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs sm:text-sm text-emerald-100/90">
                <span className="font-mono bg-white/10 px-2 py-0.5 rounded-md text-white font-semibold">
                  ID: {empId}
                </span>
                {desig && (
                  <span className="inline-flex items-center gap-1.5">
                    <Briefcase size={13} className="text-emerald-300" />
                    {desig}
                  </span>
                )}
                {dept && (
                  <span className="inline-flex items-center gap-1.5">
                    <Building2 size={13} className="text-emerald-300" />
                    {dept}
                  </span>
                )}
              </div>
              <p className="text-xs sm:text-sm text-emerald-100/80 pt-1">
                {isRootAdmin
                  ? 'Select a governance workspace or open Platform Administration below. Your single sign-in stays active across every authorized module.'
                  : 'Select an authorized module below to continue. You can switch between modules anytime without signing in again.'}
              </p>
            </div>

            <div className="flex flex-wrap sm:flex-nowrap items-center gap-3">
              <Link
                to="/notifications"
                className="flex items-center gap-3 px-4 py-3 rounded-2xl bg-white/10 hover:bg-white/15 border border-white/15 transition-colors"
              >
                <div className="w-10 h-10 rounded-xl bg-white/15 flex items-center justify-center">
                  <Bell size={18} className="text-white" />
                </div>
                <div>
                  <p className="text-lg font-bold leading-none text-white">{totalUnread}</p>
                  <p className="text-[11px] text-emerald-100/80 mt-0.5">Unread Alerts</p>
                </div>
              </Link>
              <div className="flex items-center gap-3 px-4 py-3 rounded-2xl bg-white/10 border border-white/15">
                <div className="w-10 h-10 rounded-xl bg-emerald-400/20 flex items-center justify-center">
                  <CheckCircle2 size={18} className="text-emerald-200" />
                </div>
                <div>
                  <p className="text-lg font-bold leading-none text-white">{visibleModules.length}</p>
                  <p className="text-[11px] text-emerald-100/80 mt-0.5">Available Workspaces</p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Loading / Error State */}
        {isLoading ? (
          <div className="flex flex-col items-center justify-center py-20 gap-3">
            <Spinner size={34} />
            <p className="text-sm text-slate-500 font-medium">Loading your authorized workspaces...</p>
          </div>
        ) : isError ? (
          <div className="space-y-4">
            <Alert
              type="error"
              title="Unable to load Governance Hub"
              message={getApiErrorMessage(error, 'Could not fetch module summary right now.')}
            />
            <div className="flex items-center gap-3">
              <button type="button" onClick={() => refetch()} className="btn-secondary">
                Try Again
              </button>
              <button
                type="button"
                onClick={() => navigate(getRoleDashboard(user))}
                className="btn-primary"
              >
                Go Directly to IMS
              </button>
            </div>
          </div>
        ) : (
          <section className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base sm:text-lg font-bold text-slate-800 font-display">
                Your Authorized Modules
              </h2>
              <span className="text-xs text-slate-500">
                Single Sign-In &middot; Auto-logout after 60 min inactivity
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
              {visibleModules.map((mod) => {
                const style = MODULE_STYLES[mod.key] || MODULE_STYLES.ims;
                const ModIcon = style.icon;
                const isComingSoon = mod.status === 'coming_soon';
                const isAdminCard = mod.key === 'platform_admin';

                return (
                  <div
                    key={mod.key}
                    className={`group bg-white rounded-2xl border border-slate-200/90 shadow-sm transition-all duration-200 overflow-hidden flex flex-col ${style.ringHover} hover:shadow-lg`}
                  >
                    <div className={`h-1.5 w-full bg-gradient-to-r ${style.accentBar}`} />

                    <div className="p-6 flex-1 flex flex-col">
                      <div className="flex items-start justify-between gap-3 mb-4">
                        <div className={`w-12 h-12 rounded-2xl flex items-center justify-center flex-shrink-0 ${style.iconBg}`}>
                          <ModIcon size={24} />
                        </div>

                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          {isComingSoon ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-slate-100 text-slate-600 border border-slate-200">
                              <Clock size={11} />
                              {mod.key === 'suo_moto' ? 'Phase 2 · Coming Soon' : 'Phase 3 · Coming Soon'}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                              Active
                            </span>
                          )}
                        </div>
                      </div>

                      <h3 className="text-lg font-bold text-slate-900 font-display leading-snug">
                        {mod.title}
                      </h3>
                      <p className="text-sm text-slate-500 mt-1.5 leading-relaxed flex-1">
                        {mod.subtitle}
                      </p>

                      {/* Role & Counts */}
                      <div className="mt-5 pt-4 border-t border-slate-100 space-y-3">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="text-slate-400 font-medium">Your Access</span>
                          <span className={`px-2.5 py-0.5 rounded-full font-bold border text-[11px] ${style.badgeCls}`}>
                            {mod.roleSummary}
                          </span>
                        </div>

                        {!isAdminCard ? (
                          <div className="grid grid-cols-2 gap-2.5">
                            <div className="bg-slate-50 rounded-xl px-3 py-2 border border-slate-100">
                              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                                Pending / Open
                              </p>
                              <p className="text-base font-bold text-slate-800 mt-0.5">
                                {mod.pendingCount ?? 0}
                              </p>
                            </div>
                            <div className="bg-slate-50 rounded-xl px-3 py-2 border border-slate-100">
                              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                                Unread Alerts
                              </p>
                              <p className={`text-base font-bold mt-0.5 ${(mod.unreadCount || 0) > 0 ? 'text-blue-600' : 'text-slate-800'}`}>
                                {mod.unreadCount ?? 0}
                              </p>
                            </div>
                          </div>
                        ) : (
                          <div className="space-y-2">
                            {(mod.pendingNewDesignations || 0) > 0 && (
                              <button
                                type="button"
                                onClick={() => openAdminTarget('/admin/users?tab=suo_moto_eligibility')}
                                className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-900 text-xs font-semibold transition-colors"
                              >
                                <span className="truncate">
                                  {mod.pendingNewDesignations} new HR job title(s) need Suo Moto review
                                </span>
                                <ArrowRight size={13} className="flex-shrink-0" />
                              </button>
                            )}
                            <div className="grid grid-cols-3 gap-1.5">
                              <button
                                type="button"
                                onClick={() => openAdminTarget('/admin/users?tab=suo_moto_eligibility')}
                                className="flex flex-col items-center justify-center gap-1 p-2 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200/70 text-[11px] font-semibold text-slate-700 transition-colors"
                              >
                                <Users size={14} className="text-amber-600" />
                                <span className="truncate w-full text-center">Eligibility</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => openAdminTarget('/admin/audit')}
                                className="flex flex-col items-center justify-center gap-1 p-2 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200/70 text-[11px] font-semibold text-slate-700 transition-colors"
                              >
                                <FileSearch size={14} className="text-indigo-600" />
                                <span className="truncate w-full text-center">Audit Logs</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => openAdminTarget('/admin/settings')}
                                className="flex flex-col items-center justify-center gap-1 p-2 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200/70 text-[11px] font-semibold text-slate-700 transition-colors"
                              >
                                <SlidersHorizontal size={14} className="text-slate-600" />
                                <span className="truncate w-full text-center">Settings</span>
                              </button>
                            </div>
                          </div>
                        )}
                      </div>

                      {/* Primary Action Button */}
                      <button
                        type="button"
                        onClick={() => handleOpenModule(mod)}
                        disabled={Boolean(navigatingKey)}
                        className={`mt-5 w-full py-2.5 px-4 rounded-xl text-sm font-bold flex items-center justify-center gap-2 transition-all disabled:opacity-60 ${style.btnCls}`}
                      >
                        <span>
                          {mod.key === 'ims'
                            ? 'Open IMS'
                            : isAdminCard
                              ? 'Open Administration'
                              : 'Open Module Preview'}
                        </span>
                        <ArrowRight size={16} className="transition-transform group-hover:translate-x-0.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </main>

      <footer className="py-5 px-4 text-center text-xs text-slate-400 border-t border-slate-200/70 bg-white/60">
        Jaiprakash Hospital &amp; Research Centre &middot; JPHRC Governance Portal
      </footer>
    </div>
  );
}
