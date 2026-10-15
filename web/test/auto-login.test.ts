// 自动登录开关与凭据读取（import.meta.env 用 import.meta.env stub 无法直接赋值 → 走 vi.stubEnv）。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { authApi } from '../src/services/api'

vi.mock('../src/services/api', () => ({
  authApi: { login: vi.fn() },
}))

const { autoLoginCredentials, isSkipLoginEnabled, performAutoLogin } =
  await import('../src/lib/auto-login')

beforeEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

describe('isSkipLoginEnabled', () => {
  it('仅 1/true 开启，其余关闭', () => {
    vi.stubEnv('VITE_SKIP_LOGIN', '1')
    expect(isSkipLoginEnabled()).toBe(true)
    vi.stubEnv('VITE_SKIP_LOGIN', 'true')
    expect(isSkipLoginEnabled()).toBe(true)
    vi.unstubAllEnvs()
    expect(isSkipLoginEnabled()).toBe(false)
    vi.stubEnv('VITE_SKIP_LOGIN', '0')
    expect(isSkipLoginEnabled()).toBe(false)
    vi.stubEnv('VITE_SKIP_LOGIN', 'yes')
    expect(isSkipLoginEnabled()).toBe(false)
  })
})

describe('autoLoginCredentials', () => {
  it('默认演示账号', () => {
    const c = autoLoginCredentials()
    expect(c).toEqual({ email: 'demo@example.com', password: 'Demo1234' })
  })

  it('env 覆盖且 email 去首尾空白；空串回落默认', () => {
    vi.stubEnv('VITE_AUTO_LOGIN_EMAIL', '  dev@local  ')
    vi.stubEnv('VITE_AUTO_LOGIN_PASSWORD', 'secret')
    expect(autoLoginCredentials()).toEqual({ email: 'dev@local', password: 'secret' })
    vi.stubEnv('VITE_AUTO_LOGIN_EMAIL', '   ')
    expect(autoLoginCredentials().email).toBe('demo@example.com')
  })
})

describe('performAutoLogin', () => {
  it('用解析后的凭据调 authApi.login 并透传结果', async () => {
    vi.stubEnv('VITE_AUTO_LOGIN_EMAIL', 'dev@local')
    vi.stubEnv('VITE_AUTO_LOGIN_PASSWORD', 'pw')
    vi.mocked(authApi.login).mockResolvedValue({ accessToken: 't', refreshToken: 'r' } as never)
    const r = await performAutoLogin()
    expect(authApi.login).toHaveBeenCalledWith('dev@local', 'pw')
    expect(r.accessToken).toBe('t')
  })
})
