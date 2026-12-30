import api from './client'
import type { AxiosResponse } from 'axios'
import type {
  AdminResponse,
  AdminTestCreateResponse,
  AdminTestListItem,
  AdminQuestion,
  AnswerSubmit,
  ApiResponse,
  AuthUserResponse,
  LogoutResponse,
  MeResponse,
  ResetPasswordResponse,
  ChangePasswordRequest,
  ChangePasswordResponse,
  BookmarkResponse,
  HistoryItem,
  InProgressAttempt,
  LeaderboardResponse,
  MyAttempt,
  PersistedResult,
  PracticeResultHtmlRequest,
  SaveAnswersResponse,
  SeriesMessageResponse,
  SeriesOut,
  SeriesTestsResponse,
  SubmitResult,
  BookmarkNote,
  LoginRequest,
  RegisterRequest,
  ResetPasswordRequest,
  RoleUpdate,
  TestCreate,
  TestPatch,
  QuestionIn,
  QuestionsBulk,
  SeriesCreate,
  ViolationUpdate,
  TestCatalogItem,
  TestDetail,
  TestQuestion,
  AttemptStart,
  ViolationUpdateResponse,
  AdminUsersResponse,
  AdminRole,
  AdminRoleUpdateResponse,
  AdminStatusUpdateResponse,
  PasswordResetResponse,
  BookmarkIdsResponse,
  BookmarkToggleResponse,
  QuestionsUploadResponse,
} from '../types/api'

export const fetcher = <T = unknown>(url: string): Promise<T> => api.get<T>(url).then(res => res.data)

// ── Auth ──────────────────────────────────────────────────────────
export const authAPI = {
  register: (data: RegisterRequest): Promise<ApiResponse<AuthUserResponse>> => api.post('/auth/register', data),
  login:    (data: LoginRequest): Promise<ApiResponse<AuthUserResponse>> => api.post('/auth/login', data),
  resetPassword: (data: ResetPasswordRequest): Promise<ApiResponse<ResetPasswordResponse>> => api.post('/auth/reset-password', data),
  changePassword: (data: ChangePasswordRequest): Promise<ApiResponse<ChangePasswordResponse>> => api.post('/auth/change-password', data),
  logout:   (): Promise<ApiResponse<LogoutResponse>>     => api.post('/auth/logout'),
  me:       (): Promise<ApiResponse<MeResponse>>     => api.get('/auth/me'),
}

// ── Admin ─────────────────────────────────────────────────────────
export const adminAPI = {
  getUsers:         (): Promise<ApiResponse<AdminUsersResponse>>              => api.get('/admin/users'),
  updateRole:       (id: string | number, role: AdminRole): Promise<ApiResponse<AdminRoleUpdateResponse>>      => api.patch(`/admin/users/${id}/role`, { role }),
  setStatus:        (id: string | number, isActive: boolean): Promise<ApiResponse<AdminStatusUpdateResponse>> => api.patch(`/admin/users/${id}/status`, { is_active: isActive }),
  createPasswordReset: (id: string | number, adminPassword: string): Promise<ApiResponse<PasswordResetResponse>> => api.post(`/admin/users/${id}/password-reset`, { admin_password: adminPassword }),
  getTests:         (): Promise<ApiResponse<AdminTestListItem[]>>          => api.get('/admin/tests'),
  getTest:           (id: string | number): Promise<ApiResponse<TestDetail>>           => api.get(`/admin/tests/${id}`),
  createTest:       (data: TestCreate): Promise<ApiResponse<AdminTestCreateResponse>>          => api.post('/admin/tests', data),
  deleteTest:        (id: string | number): Promise<ApiResponse<AdminResponse>>        => api.delete(`/admin/tests/${id}`),
  updateTest:       (id: string | number, data: TestPatch): Promise<ApiResponse<TestDetail>>       => api.patch(`/admin/tests/${id}`, data),
  getQuestions:     (testId: string | number): Promise<ApiResponse<AdminQuestion[]>>       => api.get(`/admin/tests/${testId}/questions`),
  addQuestions:     (testId: string | number, qs: QuestionsBulk['questions']): Promise<ApiResponse<unknown>>    => api.post(`/admin/tests/${testId}/questions`, { questions: qs }),
  updateQuestion:   (testId: string | number, qId: string | number, data: QuestionIn): Promise<ApiResponse<unknown>> => api.patch(`/admin/tests/${testId}/questions/${qId}`, data),
  uploadQuestionsFile: (testId: string | number, form: FormData): Promise<ApiResponse<QuestionsUploadResponse>> => api.post(`/admin/tests/${testId}/questions/upload-file`, form, { headers: { 'Content-Type': 'multipart/form-data' } }),
  deleteQuestion:   (testId: string | number, qId: string | number): Promise<ApiResponse<unknown>>   => api.delete(`/admin/tests/${testId}/questions/${qId}`),
  uploadQImage:     (qId: string | number, form: FormData, target: 'question' | 'A' | 'B' | 'C' | 'D' = 'question'): Promise<ApiResponse<unknown>> => api.post(`/admin/questions/${qId}/image?target=${encodeURIComponent(target)}`, form, { headers: { 'Content-Type': 'multipart/form-data' } }),
  deleteQImage:     (qId: string | number, target: 'question' | 'A' | 'B' | 'C' | 'D'): Promise<ApiResponse<unknown>>   => api.delete(`/admin/questions/${qId}/image?target=${encodeURIComponent(target)}`),
}

// ── Tests ─────────────────────────────────────────────────────────
export const testAPI = {
  getTests:           (): Promise<ApiResponse<TestCatalogItem[]>>                        => api.get('/tests'),
  getTest:            (id: string | number): Promise<ApiResponse<TestDetail>>                      => api.get(`/tests/${id}`),
  startTest:          (id: string | number): Promise<ApiResponse<AttemptStart>>                      => api.post(`/tests/${id}/start`),
  getQuestions:       (testId: string | number, attemptId: string | number): Promise<ApiResponse<TestQuestion[]>>       => api.get(`/tests/${testId}/attempt/${attemptId}/questions`),
  saveAnswers:        (testId: string | number, attemptId: string | number, ans: AnswerSubmit[]): Promise<ApiResponse<SaveAnswersResponse>>  => api.post(`/tests/${testId}/attempt/${attemptId}/save`, { answers: ans }),
  submitTest:         (testId: string | number, attemptId: string | number, ans: AnswerSubmit[]): Promise<ApiResponse<SubmitResult>>  => api.post(`/tests/${testId}/attempt/${attemptId}/submit`, { answers: ans }),
  updateViolations:   (testId: string | number, attemptId: string | number, data: ViolationUpdate): Promise<ApiResponse<ViolationUpdateResponse>> => api.patch(`/tests/${testId}/attempt/${attemptId}/violations`, data),
  getResult:          (attemptId: string | number): Promise<ApiResponse<PersistedResult>>               => api.get(`/tests/attempt/${attemptId}/result`),
  downloadResultHtml: (attemptId: string | number): Promise<AxiosResponse<Blob>>               => api.get(`/tests/attempt/${attemptId}/result.html`, { responseType: 'blob' }),
  downloadPracticeResultHtml: (payload: PracticeResultHtmlRequest): Promise<AxiosResponse<Blob>> => api.post('/tests/practice/result.html', payload, { responseType: 'blob' }),
  getHistory:         (): Promise<ApiResponse<HistoryItem[]>>                        => api.get('/tests/my/history'),
  getInProgress:      (): Promise<ApiResponse<InProgressAttempt[]>>                  => api.get('/tests/my/in-progress'),
  getLeaderboard:     (testId: string | number): Promise<ApiResponse<LeaderboardResponse>>                  => api.get(`/tests/${testId}/leaderboard`),
  getMyAttempts:      (testId: string | number): Promise<ApiResponse<MyAttempt[]>>                  => api.get(`/tests/${testId}/my-attempts`),
}

// ── Bookmarks ─────────────────────────────────────────────────────
export const bookmarkAPI = {
  toggle:     (questionId: string | number, note?: BookmarkNote['note']): Promise<ApiResponse<BookmarkToggleResponse>> => api.post(`/bookmarks/${questionId}/toggle`, { note }),
  getAll:     (): Promise<ApiResponse<BookmarkResponse>>                 => api.get('/bookmarks'),
  getIds:     (): Promise<ApiResponse<BookmarkIdsResponse>>                 => api.get('/bookmarks/ids'),
  updateNote: (questionId: string | number, note: BookmarkNote['note']): Promise<ApiResponse<BookmarkResponse>> => api.patch(`/bookmarks/${questionId}/note`, { note }),
}

// ── Series ────────────────────────────────────────────────────────
export const seriesAPI = {
  getAll:   (): Promise<ApiResponse<SeriesOut[]>>                          => api.get('/series'),
  getTests: (id: string | number): Promise<ApiResponse<SeriesTestsResponse>> => api.get(`/series/${id}/tests`),
  create:   (data: SeriesCreate): Promise<ApiResponse<SeriesOut>>          => api.post('/series', data),
  delete:   (id: string | number): Promise<ApiResponse<SeriesMessageResponse>> => api.delete(`/series/${id}`),
}
