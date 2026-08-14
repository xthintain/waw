// API 401 → force refresh → 重试一次
import { beforeEach, describe, expect, it, vi } from 'vitest'

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response
}

describe('api auth refresh intercept', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.unstubAllGlobals()
  })

  it('401 时强制 refresh 后重试成功', async () => {
    const ensureFresh = vi.fn().mockResolvedValue('old')
    const forceRefresh = vi.fn().mockResolvedValue('new-token')
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ message: 'unauthorized' }, 401))
      .mockResolvedValueOnce(jsonResponse({ ok: true }, 200))
    vi.stubGlobal('fetch', fetchMock)

    const api = await import('../src/services/api')
    api.setAuthToken('old-token')
    api.setAuthRefreshHandlers({ ensureFresh, forceRefresh })

    const result = await api.apiGet<{ ok: boolean }>('/agents')
    expect(result).toEqual({ ok: true })
    expect(forceRefresh).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('/auth/refresh 自身 401 不递归重试', async () => {
    const ensureFresh = vi.fn()
    const forceRefresh = vi.fn()
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ message: 'bad refresh' }, 401))
    vi.stubGlobal('fetch', fetchMock)

    const api = await import('../src/services/api')
    api.setAuthRefreshHandlers({ ensureFresh, forceRefresh })

    await expect(api.authApi.refresh('rt')).rejects.toThrow()
    expect(forceRefresh).not.toHaveBeenCalled()
    expect(ensureFresh).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
