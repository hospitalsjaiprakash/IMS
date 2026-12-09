import axios from 'axios';
import { resetQueryCache } from '../utils/queryClient';
import { savePostLoginRedirect } from '../utils/helpers';

export const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000/api';
export const UPLOADS_URL = API_BASE_URL.replace(/\/api$/, '/uploads');

// ─── Axios instances ──────────────────────────────────────────────────────────
// Standard instance (30s timeout) for regular requests
const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: 30000,
});

// Long-timeout instance (60s) for login — Render free-tier can take 30-50s to cold start
const authApi_axios = axios.create({
  baseURL: API_BASE_URL,
  timeout: 60000,
});

// Attach JWT token on every request
api.interceptors.request.use((config) => {
  const token = sessionStorage.getItem('ims_token');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});
authApi_axios.interceptors.request.use((config) => {
  const token = sessionStorage.getItem('ims_token');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

// Handle 401 (including SESSION_REVOKED) and 403 ACCOUNT_DISABLED globally — clear session and redirect to login
api.interceptors.response.use(
  (res) => res,
  (err) => {
    const status = err.response?.status;
    const code = err.response?.data?.code;
    if (
      (status === 401 && code !== 'INVALID_PASSWORD') ||
      (status === 403 && code === 'ACCOUNT_DISABLED')
    ) {
      const url = err.config?.url || '';
      if (
        url.includes('/auth/login') ||
        url.includes('/auth/logout') ||
        url.includes('/auth/register')
      ) {
        return Promise.reject(err);
      }
      sessionStorage.removeItem('ims_token');
      sessionStorage.removeItem('ims_user');
      resetQueryCache();
      sessionStorage.removeItem('ims_last_activity_at');
      try {
        localStorage.removeItem('ims_last_activity_at');
      } catch {
        // ignore
      }
      const currentPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      savePostLoginRedirect(currentPath);
      window.location.href = '/login';
    }
    return Promise.reject(err);
  }
);

// ── Auth ──────────────────────────────────────────
export const authApi = {
  // Use 60s-timeout instance for login/register — Render cold start can take up to 50s
  requestRegistrationOtp: (data) => authApi_axios.post('/auth/register-otp', data),
  register: (data) => authApi_axios.post('/auth/register', data),
  login: (data) => authApi_axios.post('/auth/login', data),
  logout: () => api.post('/auth/logout'),
  switchRole: (data) => api.post('/auth/switch-role', data),
  employeeForgotPassword: (data) => api.post('/auth/employee-forgot-password', data),
  employeeResetPassword: (data) => api.post('/auth/employee-reset-password', data),
  changePasswordOtp: () => api.post('/auth/change-password-otp'),
  requestAdminEmailOtp: (data) => api.post('/auth/admin-email-otp', data),
  getMe: () => api.get('/auth/me'),
  getCommitteeMembers: () => api.get('/auth/committee-members'),
  leaveRole: (data) => api.post('/auth/leave-role', data),
  updateNotificationPrefs: (data) => api.put('/auth/notification-prefs', data),
  updateContactInfo: (data) => api.put('/auth/contact-info', data),
};

// ── Server wake-up ping (call on app load to avoid cold-start delays on login) ──
export const pingServer = () =>
  axios.get(`${API_BASE_URL.replace(/\/api$/, '')}/ping`, { timeout: 8000 }).catch(() => {});

// ── Teams ─────────────────────────────────────────
export const teamsApi = {
  getHodTeam: (params) => api.get('/hod/team', { params }),
  getAssignedDepartments: () => api.get('/hod/assigned-departments'),
};

// ── Incidents ─────────────────────────────────────
export const incidentsApi = {
  list: (params) => api.get('/incidents', { params }),
  exportReport: (params) => api.get('/incidents/export', { params }),
  get: (id) => api.get(`/incidents/${id}`),
  create: (data) => api.post('/incidents', data),
  updateIncident: (id, data) => api.put(`/incidents/${id}`, data),
  getStats: (params) => api.get('/incidents/stats', { params }),
  withdraw: (id, data) => api.post(`/incidents/${id}/withdraw`, data),
  hodFeedback: (id, data) => api.post(`/incidents/${id}/hod-feedback`, data),
  imcFeedback: (id, data) => api.post(`/incidents/${id}/imc-feedback`, data),
  managementAction: (id, data) => api.post(`/incidents/${id}/management-action`, data),
  imcReport: (id, data) => api.post(`/incidents/${id}/report`, data),
  closeIncident: (id) => api.post(`/incidents/${id}/close`),
  reopen: (id, data) => api.post(`/incidents/${id}/reopen`, data),
  assignInvestigator: (id, data) => api.post(`/incidents/${id}/assign-investigator`, data),
  investigatorReport: (id, fd) => api.post(`/incidents/${id}/investigator-report`, fd),
  rejectInvestigatorReport: (id, data) => api.post(`/incidents/${id}/reject-investigator-report`, data),
  involveDepartments: (id, data) => api.post(`/incidents/${id}/involve-departments`, data),
  requestRedirect: (id, data) => api.post(`/incidents/${id}/request-redirect`, data),
  approveRedirect: (id, data) => api.post(`/incidents/${id}/approve-redirect`, data),
  rejectRedirect: (id, data) => api.post(`/incidents/${id}/reject-redirect`, data),
  verifyTraining: (id) => api.post(`/incidents/${id}/verify-training`),
  verifyEmployeeTraining: (id, employeeId) => api.post(`/incidents/${id}/verify-employee-training`, { employeeId }),
  editFeedback: (id, data) => api.put(`/incidents/${id}/feedback`, data),
  escalatePriority: (id) => api.post(`/incidents/${id}/escalate-priority`),
  claim: (id) => api.post(`/incidents/${id}/claim`),
  remindHod: (id) => api.post(`/incidents/${id}/remind-hod`),
};

// ── Notifications ─────────────────────────────────
export const notificationsApi = {
  list: (params) => api.get('/notifications', { params }),
  markRead: (id) => api.put(`/notifications/${id}/read`),
};

// ── Locations, Departments (100% HRMS API-driven) ──
export const metaApi = {
  locations: () => api.get('/locations'),
  departments: () => api.get('/departments'),
  designations: () => api.get('/departments/designations'),
  employmentTypes: () => api.get('/departments/employment-types'),
  categories: () => api.get('/categories'),
};

// ── IMC ───────────────────────────────────────────
export const imcApi = {
  queue: () => api.get('/imc/queue'),
};


// ── Training ──────────────────────────────────────
export const trainingApi = {
  list: () => api.get('/training'),
  complete: (id) => api.post(`/training/${id}/complete`),
};

// ── Admin ─────────────────────────────────────────
export const adminApi = {
  getConfig: () => api.get('/admin/config'),
  updateConfig: (data) => api.put('/admin/config', data),
  getAllAttachments: () => api.get('/admin/attachments'),
  getImcMembers: () => api.get('/admin/imc-members'),
  assignImc: (data) => api.post('/admin/assign-imc', data),
  assignRole: (data) => api.post('/admin/assign-role', data),
  removeImc: (id) => api.delete(`/admin/imc-members/${id}`),
  stopImcAccess: (data) => api.post('/admin/stop-imc', data),
  getAuditLogs: (params) => api.get('/admin/audit-logs', { params }),
  getAuditActions: () => api.get('/admin/audit-logs/actions'),
  exportAuditLogs: (params) => api.get('/admin/audit-logs/export', { params, responseType: 'blob' }),
  getAnalytics: (params) => api.get('/admin/analytics', { params }),
  getUsers: (params) => api.get('/admin/users', { params }),
  getUserProfile: (id) => api.get(`/admin/users/${id}/profile`),
  getRoleAudit: (params) => api.get('/admin/role-audit', { params }),
  getManagementMembers: () => api.get('/admin/management-members'),
  removeManagement: (id) => api.delete(`/admin/management-members/${id}`),
  getCategoryMappings: (params) => api.get('/admin/category-mappings', { params }),
  mapCategoryFeedbackStaff: (data) => api.post('/admin/category-mappings', data),
  removeCategoryFeedbackStaff: (id, params) => api.delete(`/admin/category-mappings/${id}`, { params }),
  createCategory: (data) => api.post('/admin/categories', data),
  updateCategory: (id, data) => api.put(`/admin/categories/${id}`, data),
  deleteCategory: (id) => api.delete(`/admin/categories/${id}`),
  restoreCategory: (id) => api.post(`/admin/categories/${id}/restore`),
  mapDepartmentLeader: (data) => api.post('/admin/map-department-leader', data),
  removeDepartmentLeader: (data) => api.post('/admin/remove-department-leader', data),
  getDepartmentReviewers: (params) => api.get('/admin/department-reviewers', { params }),
  assignDepartmentReviewer: (data) => api.post('/admin/department-reviewers', data),
  removeDepartmentReviewer: (id, params) => api.delete(`/admin/department-reviewers/${id}`, { params }),
  getDepartmentGroups: () => api.get('/admin/department-groups'),
  createDepartmentGroup: (data) => api.post('/admin/department-groups', data),
  updateDepartmentGroup: (id, data) => api.put(`/admin/department-groups/${id}`, data),
  deleteDepartmentGroup: (id) => api.delete(`/admin/department-groups/${id}`),
  getWebhookLogs: (params) => api.get('/admin/webhooks/logs', { params }),
  createDepartment: (data) => api.post('/admin/departments', data),
  deleteDepartment: (id) => api.delete(`/admin/departments/${id}`),
  getSystemAdmins: () => api.get('/admin/system-admins'),
  removeSystemAdmin: (id) => api.delete(`/admin/system-admins/${id}`),
  toggleUserStatus: (id) => api.post(`/admin/users/${id}/toggle-status`),
  getCommunicationLogs: (params) => api.get('/admin/communication-logs', { params }),
  broadcastNotification: (data) => api.post('/admin/broadcast-notification', data),
  getSuoMotoDesignations: () => api.get('/admin/suo-moto-designations'),
  updateSuoMotoDesignations: (updates) => api.put('/admin/suo-moto-designations', { updates }),
  setUserSuoMotoOverride: (id, data) => api.put(`/admin/users/${encodeURIComponent(id)}/suo-moto-eligibility`, data),
};

// ── Unified Governance Platform Hub & Access Gate ─
export const platformApi = {
  getHubSummary: () => api.get('/platform/hub-summary'),
  checkSuoMotoAccess: () => api.get('/platform/suo-moto-access'),
};

// ── Attachment Download (presigned) & Preview ───────
export const attachmentsApi = {
  getDownloadUrl: (id) => api.get(`/attachments/${id}/download`),
  getPreviewUrl: (id) => api.get(`/attachments/${id}/preview`),
  getBroadcastDownloadUrl: (key) => api.get('/admin/broadcast-attachments/download', { params: { key } }),
};

// ── Master Employees & HRMS Sync ───────────────────
export const masterEmployeesApi = {
  list: (params) => api.get('/master-employees', { params }),
  syncHrms: (type = 'full') => api.post('/master-employees/sync-hrms', { type }, { timeout: 120000 }),
  testConnection: () => api.post('/master-employees/test-connection'),
  updateHrmsConfig: (data) => api.put('/master-employees/hrms-config', data),
  getSyncStatus: () => api.get('/master-employees/sync-status'),
};

// ── Letters ───────────────────────────────────────
export const lettersApi = {
  getLetters: (incidentId) => api.get(`/incidents/${incidentId}/letters`),
  getDefaults: (incidentId, params) => api.get(`/incidents/${incidentId}/letters/defaults`, { params }),
  saveDraft: (incidentId, data) => api.post(`/incidents/${incidentId}/letters/draft`, data),
  deleteDraft: (incidentId, letterId) => api.delete(`/incidents/${incidentId}/letters/${letterId}`),
  submitToManagement: (incidentId) => api.post(`/incidents/${incidentId}/letters/submit-to-management`),
  managementDecision: (incidentId, data) => api.post(`/incidents/${incidentId}/letters/management-decision`, data),
  downloadPdf: (incidentId, letterId) => api.get(`/incidents/${incidentId}/letters/${letterId}/pdf`, { responseType: 'blob' }),
  submitFollowupEvidence: (incidentId, letterId, formData) => api.post(`/incidents/${incidentId}/letters/${letterId}/followup/submit`, formData),
  imcVerifyFollowup: (incidentId, letterId, data) => api.post(`/incidents/${incidentId}/letters/${letterId}/followup/verify`, data),
  modifyFollowupDeadline: (incidentId, letterId, data) => api.put(`/incidents/${incidentId}/letters/${letterId}/followup/deadline`, data),
  managementCloseFollowups: (incidentId, data) => api.post(`/incidents/${incidentId}/letters/followup/management-close`, data),
};

// ── Trainers ──────────────────────────────────────
export const trainersApi = {
  getMyAssignments: () => api.get('/incidents/trainers/my-assignments'),
  getTrainers: (incidentId) => api.get(`/incidents/${incidentId}/trainers`),
  assignTrainer: (incidentId, data) => api.post(`/incidents/${incidentId}/trainers/assign`, data),
  submitReport: (incidentId, formData) => api.post(`/incidents/${incidentId}/trainers/submit-report`, formData),
  imcVerify: (incidentId, data) => api.post(`/incidents/${incidentId}/trainers/imc-verify`, data),
  modifyDeadline: (incidentId, assignmentId, data) => api.put(`/incidents/${incidentId}/trainers/${assignmentId}/deadline`, data),
  managementClose: (incidentId, data) => api.post(`/incidents/${incidentId}/trainers/management-close`, data),
};

// ── General Offline IMC Committee Meetings ────────
export const meetingsApi = {
  list: (params = {}) => api.get('/imc-meetings', { params }),
  getUpcoming: () => api.get('/imc-meetings/upcoming'),
  schedule: (data) => api.post('/imc-meetings', data),
  update: (meetingId, data) => api.put(`/imc-meetings/${meetingId}`, data),
  complete: (meetingId, formData) => api.post(`/imc-meetings/${meetingId}/complete`, formData),
  updateMinutes: (meetingId, formData) => api.put(`/imc-meetings/${meetingId}/minutes`, formData),
  deleteMinutesFile: (meetingId, attachmentId) => api.delete(`/imc-meetings/${meetingId}/minutes/${attachmentId}`),
  cancel: (meetingId, data) => api.post(`/imc-meetings/${meetingId}/cancel`, data),
};

// ── Employee Search & Directory ───────────────────
export const employeeApi = {
  search: (query, extraParams = {}) => api.get('/employee/search', { params: { query, q: query, ...extraParams } }),
  directory: () => api.get('/employees/directory'),
};

export default api;

