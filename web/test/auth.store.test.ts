// auth store 测试：localStorage 持久化、启动恢复、setSession/logout、token 注入 api。
import { beforeEach, describe, expect, it, vi } from 'vitest'

describe('useAuthStore', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.resetModules()
  })

  it('无持久化时初始为空', async () => {
    const { useAuthStore } = await import('../src/stores/auth.store')
    expect(useAuthStore.getState().token).toBeNull()
    expect(useAuthStore.getState().user).toBeNull()
  })

  it('setSession 写入 store、持久化、注入 api token', async () => {
    const { useAuthStore } = await import('../src/stores/auth.store')
    const { getAuthToken } = await import('../src/services/api')
    useAuthStore.getState().setSession({
      userId: 'u1',
      email: 'a@b.com',
      accessToken: 'tok',
      refreshToken: 'ref',
    })
    expect(useAuthStore.getState().token).toBe('tok')
    expect(useAuthStore.getState().user).toEqual({ userId: 'u1', email: 'a@b.com' })
    expect(getAuthToken()).toBe('tok')
    const persisted = JSON.parse(localStorage.getItem('waw.auth')!) as {
      token: string
      refreshToken: string
      user: { email: string }
    }
    expect(persisted.token).toBe('tok')
    expect(persisted.refreshToken).toBe('ref')
    expect(persisted.user.email).toBe('a@b.com')
  })

  it('模块加载时从 localStorage 恢复', async () => {
    localStorage.setItem(
      'waw.auth',
      JSON.stringify({ token: 'T', refreshToken: 'R', user: { userId: 'u', email: 'e@x.com' } }),
    )
    const { useAuthStore } = await import('../src/stores/auth.store')
    expect(useAuthStore.getState().token).toBe('T')
    expect(useAuthStore.getState().user).toEqual({ userId: 'u', email: 'e@x.com' })
  })

  it('logout 清空 state 与 storage', async () => {
    const { useAuthStore } = await import('../src/stores/auth.store')
    useAuthStore
      .getState()
      .setSession({ userId: 'u', email: 'e', accessToken: 't', refreshToken: 'r' })
    useAuthStore.getState().logout()
    expect(useAuthStore.getState().token).toBeNull()
    expect(useAuthStore.getState().user).toBeNull()
    expect(localStorage.getItem('waw.auth')).toBeNull()
  })

  it('isAccessExpiringSoon / msUntilAccessRefresh 按 JWT exp 判断', async () => {
    const { isAccessExpiringSoon, msUntilAccessRefresh } = await import('../src/stores/auth.store')
    const mk = (expSec: number) => {
      const payload = btoa(JSON.stringify({ exp: expSec }))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
      return `hdr.${payload}.sig`
    }
    expect(isAccessExpiringSoon('not-a-jwt')).toBe(false)
    expect(isAccessExpiringSoon(mk(Math.floor(Date.now() / 1000) + 3600), 60_000)).toBe(false)
    expect(isAccessExpiringSoon(mk(Math.floor(Date.now() / 1000) + 30), 60_000)).toBe(true)
    expect(
      msUntilAccessRefresh(mk(Math.floor(Date.now() / 1000) + 30), 60_000),
    ).toBeGreaterThanOrEqual(5_000)
  })
})
