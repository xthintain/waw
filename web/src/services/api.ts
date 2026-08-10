// API 客户端封装（走 gateway /api 代理）。单一职责：HTTP 调用 + 鉴权头注入。
const API_BASE = import.meta.env.VITE_API_URL ?? '/api'

export interface AuthResult {
  userId: string
  email: string
  accessToken: string
  refreshToken: string
}

// 模块级 token 持有：auth.store 登录后写入，鉴权请求读取（避免 api ↔ store 循环依赖）。
let authToken: string | null = null

export function setAuthToken(token: string | null): void {
  authToken = token
}

export function getAuthToken(): string | null {
  return authToken
}

async function request<T>(path: string, method: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {}
  if (body !== undefined) {
    headers['content-type'] = 'application/json'
  }
  if (authToken) {
    headers.authorization = `Bearer ${authToken}`
  }
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) {
    let detail = `${res.status}`
    try {
      const err = await res.json()
      detail = (err as { message?: string }).message ?? (err as { error?: string }).error ?? detail
    } catch {
      // 非 JSON 错误体
    }
    throw new Error(detail)
  }
  return (await res.json()) as T
}

export const authApi = {
  login: (email: string, password: string) =>
    request<AuthResult>('/auth/local/login', 'POST', { email, password }),
  register: (email: string, password: string) =>
    request<AuthResult>('/auth/local/register', 'POST', { email, password }),
  me: () => request<{ userId: string; email: string }>('/auth/me', 'GET'),
}

export async function apiGet<T>(path: string): Promise<T> {
  return request<T>(path, 'GET')
}
