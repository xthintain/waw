import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DirectoryPicker } from '../src/components/DirectoryPicker'

const mocks = vi.hoisted(() => ({
  browse: vi.fn(),
  createDirectory: vi.fn(),
}))

vi.mock('../src/services/api', () => ({
  formatApiError: (err: unknown) => (err instanceof Error ? err.message : String(err)),
  workspacesApi: {
    browse: mocks.browse,
    createDirectory: mocks.createDirectory,
  },
}))

beforeEach(() => {
  mocks.browse.mockReset()
  mocks.createDirectory.mockReset()
})

describe('DirectoryPicker (Windows)', () => {
  it('面包屑按 \\ 拆分盘符路径，根与每级目录都能点', async () => {
    mocks.browse.mockResolvedValue({
      path: 'D:\\work\\repo',
      parent: 'D:\\work',
      directories: [],
      ok: true,
    })
    render(
      <DirectoryPicker
        open
        initialPath={'D:\\work\\repo'}
        onConfirm={() => undefined}
        onClose={() => undefined}
      />,
    )

    await waitFor(() => expect(mocks.browse).toHaveBeenCalledWith('D:\\work\\repo'))
    // 修复前 split('/') 会把整串当成一个 crumb，页面上找不到盘符根按钮。
    expect(screen.getByText('D:\\')).toBeTruthy()
    expect(screen.getByText('work')).toBeTruthy()
    expect(screen.getByText('repo')).toBeTruthy()
    expect(screen.getByRole('button', { name: '↑ 上级' })).toBeTruthy()
  })

  it('没有初始路径时交给后端返回当前根，不写死 /', async () => {
    mocks.browse.mockResolvedValue({
      path: 'D:\\',
      parent: null,
      directories: [],
      ok: true,
    })
    render(<DirectoryPicker open onConfirm={() => undefined} onClose={() => undefined} />)

    await waitFor(() => expect(mocks.browse).toHaveBeenCalledWith(undefined))
    await waitFor(() => expect(screen.getByText('D:\\')).toBeTruthy())
    expect(screen.queryByRole('button', { name: '↑ 上级' })).toBeNull()
  })

  it('可从盘根输入另一个盘的绝对路径跳转', async () => {
    mocks.browse.mockImplementation(async (p?: string) => {
      if (p === 'E:\\projects\\demo') {
        return { path: p, parent: 'E:\\projects', directories: [], ok: true }
      }
      return { path: 'D:\\', parent: null, directories: [], ok: true }
    })
    render(<DirectoryPicker open onConfirm={() => undefined} onClose={() => undefined} />)

    await waitFor(() => expect(screen.getByText('D:\\')).toBeTruthy())
    const input = screen.getByLabelText('绝对路径')
    fireEvent.change(input, { target: { value: 'E:\\projects\\demo' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => expect(mocks.browse).toHaveBeenCalledWith('E:\\projects\\demo'))
    await waitFor(() => expect(screen.getByText('E:\\')).toBeTruthy())
    expect(screen.getByText('demo')).toBeTruthy()
  })

  it('输入相对路径时不发起 browse 并提示错误', async () => {
    mocks.browse.mockResolvedValue({
      path: 'D:\\',
      parent: null,
      directories: [],
      ok: true,
    })
    render(<DirectoryPicker open onConfirm={() => undefined} onClose={() => undefined} />)

    await waitFor(() => expect(screen.getByText('D:\\')).toBeTruthy())
    const callsBefore = mocks.browse.mock.calls.length
    const input = screen.getByLabelText('绝对路径')
    fireEvent.change(input, { target: { value: 'relative\\dir' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(mocks.browse).toHaveBeenCalledTimes(callsBefore)
    expect(screen.getByRole('alert')).toBeTruthy()
  })
})
