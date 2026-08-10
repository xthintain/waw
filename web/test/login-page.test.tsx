// LoginPage 测试：登录/注册切换、提交调用 API 并写入会话、失败显示错误。
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

function makeResponse(body: unknown, ok = true, status = 200): Response {
  return { ok, status, json: () => Promise.resolve(body) } as unknown as Response
}

describe('LoginPage', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.resetModules()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('登录成功后写入会话', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        makeResponse({ userId: 'u1', email: 'a@b.com', accessToken: 'tok', refreshToken: 'ref' }),
      )
    vi.stubGlobal('fetch', fetchMock)

    const { LoginPage } = await import('../src/pages/LoginPage')
    render(<LoginPage />)
    fireEvent.change(screen.getByLabelText(/邮箱/), { target: { value: 'a@b.com' } })
    fireEvent.change(screen.getByLabelText(/密码/), { target: { value: 'password1' } })
    fireEvent.click(screen.getByRole('button', { name: '登录' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const [url, opts] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/auth/local/login')
    expect(JSON.parse(opts.body as string)).toEqual({ email: 'a@b.com', password: 'password1' })
    await waitFor(() => expect(localStorage.getItem('waw.auth')).not.toBeNull())
  })

  it('切换到注册模式', async () => {
    vi.stubGlobal('fetch', vi.fn())
    const { LoginPage } = await import('../src/pages/LoginPage')
    render(<LoginPage />)
    fireEvent.click(screen.getByText('没有账号？去注册'))
    expect(screen.getByRole('button', { name: '注册' })).toBeTruthy()
  })

  it('登录失败显示错误信息', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(makeResponse({ message: '凭据无效' }, false, 401)),
    )
    const { LoginPage } = await import('../src/pages/LoginPage')
    render(<LoginPage />)
    fireEvent.change(screen.getByLabelText(/邮箱/), { target: { value: 'a@b.com' } })
    fireEvent.change(screen.getByLabelText(/密码/), { target: { value: 'password1' } })
    fireEvent.click(screen.getByRole('button', { name: '登录' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('凭据无效'))
  })
})
