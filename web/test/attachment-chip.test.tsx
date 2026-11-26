import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AttachmentChip } from '../src/components/chat/AttachmentChip'
import { setAuthToken } from '../src/services/api'

type UrlStatics = {
  createObjectURL?: (blob: Blob) => string
  revokeObjectURL?: (url: string) => void
}

const urlStatics = URL as unknown as UrlStatics
const originalCreate = urlStatics.createObjectURL
const originalRevoke = urlStatics.revokeObjectURL

afterEach(() => {
  setAuthToken(null)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  urlStatics.createObjectURL = originalCreate
  urlStatics.revokeObjectURL = originalRevoke
})

describe('AttachmentChip', () => {
  it('受 JWT 保护的 /api/uploads 走带 Bearer 的 fetch，而不是裸 <a href>', async () => {
    const blob = new Blob(['hello'], { type: 'text/plain' })
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit): Promise<Response> =>
        ({ ok: true, status: 200, blob: async () => blob }) as Response,
    )
    vi.stubGlobal('fetch', fetchMock)
    const createObjectURL = vi.fn(() => 'blob:mock')
    const revokeObjectURL = vi.fn()
    urlStatics.createObjectURL = createObjectURL
    urlStatics.revokeObjectURL = revokeObjectURL
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    setAuthToken('tok-1')

    render(
      <AttachmentChip
        a={{
          id: 'att-1',
          filename: 'notes.txt',
          contentType: 'text/plain',
          size: blob.size,
          url: '/api/uploads/att-1/content',
        }}
      />,
    )

    fireEvent.click(screen.getByText('notes.txt'))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer tok-1')
    await waitFor(() => expect(createObjectURL).toHaveBeenCalledWith(blob))
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock')
  })

  it('图片在 await 之前同步占位打开新标签页，fetch 完成后再跳转 blob URL', async () => {
    const blob = new Blob(['img'], { type: 'image/png' })
    const fetchMock = vi.fn(
      async (): Promise<Response> =>
        ({ ok: true, status: 200, blob: async () => blob }) as Response,
    )
    vi.stubGlobal('fetch', fetchMock)
    urlStatics.createObjectURL = vi.fn(() => 'blob:img')
    urlStatics.revokeObjectURL = vi.fn()
    setAuthToken('tok-1')
    const fakeWindow = {
      opener: window,
      location: { href: '' },
      close: vi.fn(),
    }
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(fakeWindow as unknown as Window)

    render(
      <AttachmentChip
        a={{
          id: 'att-2',
          filename: 'pic.png',
          contentType: 'image/png',
          size: blob.size,
          url: '/api/uploads/att-2/content',
        }}
      />,
    )

    fireEvent.click(screen.getByText('pic.png'))

    // 用户手势仍在同步阶段时就应占位，否则 await 之后 Safari/Chrome 会拦截。
    expect(openSpy).toHaveBeenCalledWith('', '_blank')
    await waitFor(() => expect(fakeWindow.location.href).toBe('blob:img'))
  })

  it('图片占位窗口被拦截（open 返回 null）时回退下载，不静默失败', async () => {
    const blob = new Blob(['img'], { type: 'image/png' })
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async (): Promise<Response> =>
          ({ ok: true, status: 200, blob: async () => blob }) as Response,
      ),
    )
    urlStatics.createObjectURL = vi.fn(() => 'blob:img')
    const revokeObjectURL = vi.fn()
    urlStatics.revokeObjectURL = revokeObjectURL
    setAuthToken('tok-1')
    vi.spyOn(window, 'open').mockReturnValue(null)
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined)

    render(
      <AttachmentChip
        a={{
          id: 'att-3',
          filename: 'pic.png',
          contentType: 'image/png',
          size: blob.size,
          url: '/api/uploads/att-3/content',
        }}
      />,
    )

    fireEvent.click(screen.getByText('pic.png'))

    await waitFor(() => expect(clickSpy).toHaveBeenCalled())
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:img')
  })
})
