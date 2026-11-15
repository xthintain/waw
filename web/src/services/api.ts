// API 客户端封装（走 gateway /api 代理）。单一职责：HTTP 调用 + 鉴权头注入 + 日志。
import type { AuthResult } from '@waw/shared-types'
import { createLogger } from '../shared/logger'
import { randomUUID } from '../shared/random-id'

// 契约的唯一来源是 `@waw/shared-types`；这里 re-export 保留 `../services/api` 的导入路径。
export type { AuthResult }

const log = createLogger('api')

const API_BASE = import.meta.env.VITE_API_URL ?? '/api'

// 模块级 token 持有：auth.store 登录后写入，鉴权请求读取（避免 api ↔ store 循环依赖）。
let authToken: string | null = null

/** 请求前：access 将过期时用 refresh 续期（由 auth.store 注册） */
let ensureFreshAccess: (() => Promise<string | null>) | null = null
/** 401 后：强制 refresh 换发（由 auth.store 注册） */
let forceRefreshAccess: (() => Promise<string>) | null = null

export function setAuthToken(token: string | null): void {
  authToken = token
}

export function getAuthToken(): string | null {
  return authToken
}

export function setAuthRefreshHandlers(handlers: {
  ensureFresh: (() => Promise<string | null>) | null
  forceRefresh: (() => Promise<string>) | null
}): void {
  ensureFreshAccess = handlers.ensureFresh
  forceRefreshAccess = handlers.forceRefresh
}

function isAuthBootstrapPath(path: string): boolean {
  return path === '/auth/refresh' || path === '/auth/local/login' || path === '/auth/local/register'
}

function extractErrorDetail(payload: unknown): string | undefined {
  if (typeof payload === 'string' && payload.trim()) return payload
  if (!payload || typeof payload !== 'object') return undefined
  const o = payload as Record<string, unknown>
  if (typeof o.message === 'string' && o.message.trim()) return o.message
  if (o.message && typeof o.message === 'object') {
    const inner = o.message as Record<string, unknown>
    if (typeof inner.message === 'string' && inner.message.trim()) return inner.message
    if (typeof inner.error === 'string' && inner.error.trim()) return inner.error
  }
  if (typeof o.error === 'string' && o.error.trim()) return o.error
  return undefined
}

export function formatApiError(err: unknown): string {
  if (err instanceof Error && err.message && err.message !== '[object Object]') {
    return err.message
  }
  const fromObj = extractErrorDetail(err)
  if (fromObj) return fromObj
  return '请求失败'
}

async function request<T>(
  path: string,
  method: string,
  body?: unknown,
  opts?: { retried?: boolean; requestId?: string },
): Promise<T> {
  // 默认每次请求生成 requestId；上层长操作可传入同一 ID 贯穿日志与重试。
  const requestId = opts?.requestId ?? randomUUID()
  log.info('→ request', {
    method,
    path,
    layer: 'http',
    detail: 'basic',
    event: 'http.request',
    requestId,
  })

  const bootstrap = isAuthBootstrapPath(path)
  if (!bootstrap && ensureFreshAccess) {
    try {
      await ensureFreshAccess()
    } catch {
      // 续期失败留给本次请求自然 401 / 后续 forceRefresh
    }
  }

  const headers: Record<string, string> = {
    'x-request-id': requestId,
  }
  if (body !== undefined) {
    headers['content-type'] = 'application/json'
  }
  if (authToken) {
    headers.authorization = `Bearer ${authToken}`
  }
  try {
    const res = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    })
    log.info('← response', {
      method,
      path,
      status: res.status,
      ok: res.ok,
      layer: 'http',
      detail: 'basic',
      event: 'http.response',
      requestId,
    })
    if (!res.ok) {
      // access 过期：强制 refresh 后重试一次（登录页 / refresh 本身不走此路径）
      if (res.status === 401 && !bootstrap && !opts?.retried && forceRefreshAccess) {
        try {
          await forceRefreshAccess()
          log.info('retry after forced refresh', { method, path })
          return request<T>(path, method, body, { retried: true, requestId })
        } catch {
          // fall through：抛出原始 401 明细
        }
      }
      let detail = `${res.status}`
      try {
        const err = await res.json()
        detail = extractErrorDetail(err) ?? detail
      } catch {
        // 非 JSON 错误体
      }
      throw new Error(detail)
    }
    if (res.status === 204) {
      return undefined as T
    }
    // 兼容测试 mock（只有 json）与真实 Response
    const maybeText = (res as Response & { text?: () => Promise<string> }).text
    if (typeof maybeText === 'function') {
      const text = await maybeText.call(res)
      if (!text) return undefined as T
      return JSON.parse(text) as T
    }
    return (await res.json()) as T
  } catch (err) {
    log.error('request failed', {
      method,
      path,
      layer: 'http',
      detail: 'basic',
      event: 'http.error',
      requestId,
      err: err instanceof Error ? err.message : String(err),
    })
    throw err
  }
}

export const authApi = {
  login: (email: string, password: string) =>
    request<AuthResult>('/auth/local/login', 'POST', { email, password }),
  register: (email: string, password: string) =>
    request<AuthResult>('/auth/local/register', 'POST', { email, password }),
  refresh: (refreshToken: string) => request<AuthResult>('/auth/refresh', 'POST', { refreshToken }),
  me: () => request<{ userId: string; email: string }>('/auth/me', 'GET'),
}

export async function apiGet<T>(path: string): Promise<T> {
  return request<T>(path, 'GET')
}

export async function apiPost<T>(
  path: string,
  body?: unknown,
  opts?: { requestId?: string },
): Promise<T> {
  return request<T>(path, 'POST', body ?? {}, opts)
}

export async function apiDelete<T = void>(path: string): Promise<T> {
  return request<T>(path, 'DELETE')
}

export async function apiPut<T>(path: string, body?: unknown): Promise<T> {
  return request<T>(path, 'PUT', body ?? {})
}

export async function apiPatch<T>(path: string, body?: unknown): Promise<T> {
  return request<T>(path, 'PATCH', body ?? {})
}

export const workspaceApi = {
  listAgents: () => apiGet<import('@waw/shared-types').Agent[]>('/agents'),
  /** 当前用户所有活跃 run 的 sessionId + 每会话最近一次已结束 run 的持久化结局（前端对账运行态用） */
  listRunningSessions: () => apiGet<SessionRunningStates>('/sessions/running'),
  listSessions: (includeArchived = false) =>
    apiGet<import('@waw/shared-types').Session[]>(
      includeArchived ? '/sessions?includeArchived=1' : '/sessions',
    ),
  createSession: (title?: string) =>
    apiPost<import('@waw/shared-types').Session>('/sessions', title ? { title } : {}),
  archiveSession: (id: string) =>
    apiPost<import('@waw/shared-types').Session>(`/sessions/${encodeURIComponent(id)}/archive`),
  unarchiveSession: (id: string) =>
    apiPost<import('@waw/shared-types').Session>(`/sessions/${encodeURIComponent(id)}/unarchive`),
  deleteSession: (id: string) => apiDelete(`/sessions/${encodeURIComponent(id)}`),
  clearActiveSessions: () => apiDelete<{ deleted: string[] }>('/sessions'),
  listTools: () => apiGet<import('@waw/shared-types').ToolDefinition[]>('/tools'),
}

export interface SessionRunningStates {
  sessionIds: string[]
  outcomes: Record<string, 'done' | 'interrupted'>
}

export const workspacesApi = {
  list: (includeArchived = false) =>
    apiGet<import('@waw/shared-types').WorkspaceProject[]>(
      includeArchived ? '/workspaces?includeArchived=1' : '/workspaces',
    ),
  create: (body: import('@waw/shared-types').CreateWorkspaceProjectRequest) =>
    apiPost<import('@waw/shared-types').WorkspaceProject>('/workspaces', body),
  update: (id: string, body: import('@waw/shared-types').UpdateWorkspaceProjectRequest) =>
    apiPatch<import('@waw/shared-types').WorkspaceProject>(
      `/workspaces/${encodeURIComponent(id)}`,
      body,
    ),
  remove: (id: string) => apiDelete(`/workspaces/${encodeURIComponent(id)}`),
  createSession: (workspaceId: string, title?: string) =>
    apiPost<import('@waw/shared-types').Session>(
      `/workspaces/${encodeURIComponent(workspaceId)}/sessions`,
      title ? { title } : {},
    ),
  /** 目录浏览：列出绝对路径下的子目录（新建/编辑工作区选目录用） */
  browse: (path?: string) => {
    const q = path ? `?path=${encodeURIComponent(path)}` : ''
    return apiGet<import('@waw/shared-types').BrowseDirectoryResult>(`/workspaces/browse${q}`)
  },
  createDirectory: (body: import('@waw/shared-types').CreateWorkspaceDirectoryRequest) =>
    apiPost<import('@waw/shared-types').CreateWorkspaceDirectoryResult>(
      '/workspaces/directories',
      body,
    ),
}

export interface SessionContextStats {
  usedTokens: number
  limitTokens: number
  thresholdTokens: number
  compressed: boolean
  wouldCompress: boolean
  running?: boolean
  startedAt?: string
}

export const sessionsApi = {
  updateMeta: (id: string, body: import('@waw/shared-types').UpdateSessionRequest) =>
    apiPatch<import('@waw/shared-types').Session>(`/sessions/${encodeURIComponent(id)}`, body),
  getContext: (id: string) =>
    apiGet<SessionContextStats>(`/sessions/${encodeURIComponent(id)}/context`),
  /** `/loop` 面板：本会话登记的定时任务（进程内，重启即空） */
  listSchedules: (id: string) =>
    apiGet<{ schedules: import('@waw/shared-types').SessionSchedule[] }>(
      `/sessions/${encodeURIComponent(id)}/schedules`,
    ),
  cancelSchedule: (id: string, jobId: string) =>
    apiDelete<{ ok: true }>(
      `/sessions/${encodeURIComponent(id)}/schedules/${encodeURIComponent(jobId)}`,
    ),
}

export const pluginHubApi = {
  list: () => apiGet<import('@waw/shared-types').PluginHubEntry[]>('/plugin-hub'),
  get: (id: string) =>
    apiGet<import('@waw/shared-types').PluginHubEntry>(`/plugin-hub/${encodeURIComponent(id)}`),
  install: (body: import('@waw/shared-types').InstallPluginRequest) =>
    apiPost<import('@waw/shared-types').PluginHubEntry>('/plugin-hub', body),
  resolveRef: (body: import('@waw/shared-types').InstallPluginRefRequest) =>
    apiPost<import('@waw/shared-types').ResolvePluginRefResult>('/plugin-hub/resolve-ref', body),
  searchRef: (body: import('@waw/shared-types').SearchPluginRefRequest) =>
    apiPost<import('@waw/shared-types').SearchPluginRefResult>('/plugin-hub/search-ref', body),
  /** 市场聚合搜索：npm / GitHub / 官方 MCP Registry / ClawHub */
  searchMarket: (body: import('@waw/shared-types').MarketSearchRequest) =>
    apiPost<import('@waw/shared-types').MarketSearchResult>('/plugin-hub/market/search', body),
  /** GitHub 书安装预览 */
  resolveGithub: (body: import('@waw/shared-types').ResolveGithubRefRequest) =>
    apiPost<import('@waw/shared-types').ResolveGithubRefResult>('/plugin-hub/resolve-github', body),
  /** GitHub tarball 一键安装（skill / plugin 书） */
  installGithub: (body: import('@waw/shared-types').InstallGithubRequest) =>
    apiPost<import('@waw/shared-types').PluginHubEntry>('/plugin-hub/install-github', body),
  /** ClawHub skill 安装预览 */
  resolveClawhub: (body: import('@waw/shared-types').ResolveClawhubRefRequest) =>
    apiPost<import('@waw/shared-types').ResolveClawhubRefResult>(
      '/plugin-hub/resolve-clawhub',
      body,
    ),
  /** ClawHub ZIP 一键安装（skill 书） */
  installClawhub: (body: import('@waw/shared-types').InstallClawhubRequest) =>
    apiPost<import('@waw/shared-types').PluginHubEntry>('/plugin-hub/install-clawhub', body),
  installRef: (body: import('@waw/shared-types').InstallPluginRefRequest) =>
    apiPost<import('@waw/shared-types').PluginHubEntry>('/plugin-hub/install-ref', body),
  /** 模型/agent 自主安装预设接口 */
  agentInstall: (body: import('@waw/shared-types').AgentInstallPluginRequest) =>
    apiPost<import('@waw/shared-types').PluginHubEntry>('/plugin-hub/agent/install', body),
  /** Claude / Codex MCP 配置导入 */
  importConfig: (body: import('@waw/shared-types').ImportPluginsRequest) =>
    apiPost<import('@waw/shared-types').ImportPluginsResult>('/plugin-hub/import', body),
  update: (id: string, body: import('@waw/shared-types').UpdatePluginRequest) =>
    apiPut<import('@waw/shared-types').PluginHubEntry>(
      `/plugin-hub/${encodeURIComponent(id)}`,
      body,
    ),
  remove: (id: string) => apiDelete(`/plugin-hub/${encodeURIComponent(id)}`),
  /** 重新加载全部插件（MCP 重连）并返回最新列表 */
  reload: () => apiPost<import('@waw/shared-types').PluginHubEntry[]>('/plugin-hub/reload'),
  /** WebUI 打开时刷新已安装插件激活/连接 */
  refreshSlots: () =>
    apiPost<import('@waw/shared-types').PluginHubEntry[]>('/plugin-hub/refresh-slots'),
  reloadOne: (id: string) =>
    apiPost<import('@waw/shared-types').PluginHubEntry>(
      `/plugin-hub/${encodeURIComponent(id)}/reload`,
    ),
}

export const llmHubApi = {
  listPresets: () => apiGet<import('@waw/shared-types').LlmProviderPresetDto[]>('/llm-hub/presets'),
  snapshot: () => apiGet<import('@waw/shared-types').LlmHubSnapshot>('/llm-hub'),
  installFromPreset: (body: import('@waw/shared-types').InstallLlmFromPresetRequest) =>
    apiPost<import('@waw/shared-types').InstallLlmFromPresetResult>('/llm-hub/from-preset', body),
  installProvider: (body: import('@waw/shared-types').InstallLlmProviderRequest) =>
    apiPost<import('@waw/shared-types').LlmProviderEntry>('/llm-hub/providers', body),
  updateProvider: (id: string, body: import('@waw/shared-types').UpdateLlmProviderRequest) =>
    apiPut<import('@waw/shared-types').LlmProviderEntry>(
      `/llm-hub/providers/${encodeURIComponent(id)}`,
      body,
    ),
  removeProvider: (id: string) => apiDelete(`/llm-hub/providers/${encodeURIComponent(id)}`),
  addModel: (body: import('@waw/shared-types').AddLlmModelRequest) =>
    apiPost<import('@waw/shared-types').LlmModelEntry>('/llm-hub/models', body),
  updateModel: (id: string, body: import('@waw/shared-types').UpdateLlmModelRequest) =>
    apiPut<import('@waw/shared-types').LlmModelEntry>(
      `/llm-hub/models/${encodeURIComponent(id)}`,
      body,
    ),
  activateModel: (id: string) =>
    apiPost<import('@waw/shared-types').LlmModelEntry>(
      `/llm-hub/models/${encodeURIComponent(id)}/activate`,
    ),
  removeModel: (id: string) => apiDelete(`/llm-hub/models/${encodeURIComponent(id)}`),
  probeProviderModels: (id: string) =>
    apiPost<import('@waw/shared-types').LlmProbeModelsResult>(
      `/llm-hub/providers/${encodeURIComponent(id)}/models/remote`,
    ),
  probeProviderHealth: (id: string) =>
    apiPost<import('@waw/shared-types').LlmProbeHealthResult>(
      `/llm-hub/providers/${encodeURIComponent(id)}/health`,
    ),
  probeConnection: (body: {
    baseUrl: string
    apiKey?: string
    authStrategy?: import('@waw/shared-types').LlmAuthStrategy
    wireFormat?: import('@waw/shared-types').LlmWireFormat
  }) =>
    apiPost<{
      models: import('@waw/shared-types').LlmProbeModelsResult
      health: import('@waw/shared-types').LlmProbeHealthResult
    }>('/llm-hub/probe', body),
}

export const settingsApi = {
  get: () => apiGet<import('@waw/shared-types').WorkspaceSettings>('/settings'),
  update: (body: import('@waw/shared-types').UpdateWorkspaceSettingsRequest) =>
    apiPut<import('@waw/shared-types').WorkspaceSettings>('/settings', body),
}

export const remoteTargetsApi = {
  list: () =>
    apiGet<
      Array<
        import('@waw/shared-types').RemoteTarget & {
          status: string
          hostname?: string
          lastError?: string
        }
      >
    >('/remote-targets'),
  create: (body: import('@waw/shared-types').CreateRemoteTargetRequest) =>
    apiPost<import('@waw/shared-types').RemoteTarget>('/remote-targets', body),
  update: (id: string, body: import('@waw/shared-types').UpdateRemoteTargetRequest) =>
    apiPatch<import('@waw/shared-types').RemoteTarget>(
      `/remote-targets/${encodeURIComponent(id)}`,
      body,
    ),
  remove: (id: string) => apiDelete(`/remote-targets/${encodeURIComponent(id)}`),
  test: (id: string) =>
    apiPost<import('@waw/shared-types').RemoteTargetTestResult>(
      `/remote-targets/${encodeURIComponent(id)}/test`,
    ),
  disconnect: (id: string) => apiPost(`/remote-targets/${encodeURIComponent(id)}/disconnect`),
}

export const remoteAgentsApi = {
  online: () =>
    apiGet<{ agents: Array<{ agentId: string; workspace: string; hostname?: string }> }>(
      '/remote-agents/online',
    ),
  issueToken: (body: { agentId: string; ttlSec?: number }) =>
    apiPost<{ agentId: string; token: string; expiresAt: string; dialHint: string }>(
      '/remote-agents/tokens',
      body,
    ),
}

export const workflowsApi = {
  validate: (body: import('@waw/shared-types').ValidateWorkflowRequest) =>
    apiPost<import('@waw/shared-types').ValidateWorkflowResult>('/workflows/validate', body),
  objectInfo: () =>
    apiGet<import('@waw/shared-types').WorkflowObjectInfo>('/workflows/object_info'),
  objectInfoOne: (classType: string) =>
    apiGet<Record<string, unknown>>(`/workflows/object_info/${encodeURIComponent(classType)}`),
  createRun: (body: import('@waw/shared-types').CreateWorkflowRunRequest) =>
    apiPost<import('@waw/shared-types').WorkflowRunSummary>('/workflows/runs', body),
  listRuns: (params?: { limit?: number; sessionId?: string }) => {
    const q = new URLSearchParams()
    if (params?.limit != null) q.set('limit', String(params.limit))
    if (params?.sessionId) q.set('sessionId', params.sessionId)
    const qs = q.toString()
    return apiGet<import('@waw/shared-types').WorkflowRunSummary[]>(
      `/workflows/runs${qs ? `?${qs}` : ''}`,
    )
  },
  getRun: (id: string) =>
    apiGet<import('@waw/shared-types').WorkflowRunSummary>(
      `/workflows/runs/${encodeURIComponent(id)}`,
    ),
  getRunDetail: (id: string) =>
    apiGet<import('@waw/shared-types').WorkflowRunDetail>(
      `/workflows/runs/${encodeURIComponent(id)}/detail`,
    ),
  cancelRun: (id: string) =>
    apiPost<import('@waw/shared-types').WorkflowRunSummary>(
      `/workflows/runs/${encodeURIComponent(id)}/cancel`,
    ),
  listTemplates: () =>
    apiGet<import('@waw/shared-types').WorkflowTemplate[]>('/workflows/templates'),
  createTemplate: (body: import('@waw/shared-types').CreateWorkflowTemplateRequest) =>
    apiPost<import('@waw/shared-types').WorkflowTemplate>('/workflows/templates', body),
  launchTemplate: (id: string) =>
    apiPost<import('@waw/shared-types').LaunchWorkflowTemplateResult>(
      `/workflows/templates/${encodeURIComponent(id)}/launch`,
    ),
  updateTemplate: (id: string, body: import('@waw/shared-types').UpdateWorkflowTemplateRequest) =>
    apiPatch<import('@waw/shared-types').WorkflowTemplate>(
      `/workflows/templates/${encodeURIComponent(id)}`,
      body,
    ),
  removeTemplate: (id: string) => apiDelete(`/workflows/templates/${encodeURIComponent(id)}`),
}
