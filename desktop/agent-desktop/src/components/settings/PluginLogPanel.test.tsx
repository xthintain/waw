// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  logPlugin,
  resetPluginLogsForTest,
  type PluginLogEntry,
} from '../../plugin/plugin-log-store'
import { PluginLogPanel } from './PluginLogPanel'

const mockFetchPluginLogs = vi.fn()
const mockClearPluginLogs = vi.fn()

vi.mock('../../agent/tui-host-api', () => ({
  tuiFetchPluginLogs: (...args: unknown[]) => mockFetchPluginLogs(...args),
  tuiClearPluginLogs: (...args: unknown[]) => mockClearPluginLogs(...args),
}))

describe('PluginLogPanel', () => {
  const hostEntries: PluginLogEntry[] = [
    {
      id: 'shared-1',
      ts: 1_700_000_001_000,
      side: 'ui',
      level: 'info',
      stage: 'fetch',
      plugin: 'wallpaper',
      message: 'UI fetched module',
    },
    {
      id: 'host-1',
      ts: 1_700_000_002_000,
      side: 'host',
      level: 'warn',
      stage: 'discover',
      plugin: 'alpha',
      message: 'host warning',
      durationMs: 12,
    },
  ]

  beforeEach(() => {
    mockFetchPluginLogs.mockReset()
    mockClearPluginLogs.mockReset()
    mockFetchPluginLogs.mockResolvedValue({ ok: true, logs: hostEntries })
    mockClearPluginLogs.mockResolvedValue({ ok: true })
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    })
  })

  afterEach(() => {
    cleanup()
    resetPluginLogsForTest()
    vi.restoreAllMocks()
  })

  it('shows counts while collapsed and fetches/merges deduplicated logs on expand', async () => {
    // 同一 id 优先保留带 detail 的本地 UI 条目
    logPlugin({
      id: 'shared-1',
      ts: 1_700_000_001_000,
      level: 'error',
      stage: 'import',
      plugin: 'wallpaper',
      message: 'UI import failed',
      detail: 'SyntaxError: unexpected token',
    })

    render(<PluginLogPanel />)

    const toggle = screen.getByRole('button', { name: /插件日志/ })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.textContent).toContain('1')
    expect(toggle.textContent).toContain('1 错误')
    expect(mockFetchPluginLogs).not.toHaveBeenCalled()

    fireEvent.click(toggle)

    await waitFor(() => {
      expect(mockFetchPluginLogs).toHaveBeenCalledWith({ limit: 500 })
    })
    await waitFor(() => {
      expect(screen.getByText('host warning')).toBeTruthy()
    })

    // shared-1 只出现一次，且优先保留含 detail 的版本
    expect(screen.queryByText('UI fetched module')).toBeNull()
    expect(screen.getByText('UI import failed')).toBeTruthy()
    expect(toggle.textContent).toContain('2')
    expect(toggle.textContent).toContain('1 错误')
    expect(toggle.textContent).toContain('1 警告')
  })

  it('filters by side, level and plugin keyword', async () => {
    logPlugin({
      id: 'ui-info',
      ts: 1_700_000_003_000,
      level: 'info',
      stage: 'mount',
      plugin: 'beta-ui',
      message: 'mounted beta panel',
    })
    logPlugin({
      id: 'ui-error',
      ts: 1_700_000_004_000,
      level: 'error',
      stage: 'eval',
      plugin: 'gamma-ui',
      message: 'gamma boom',
    })

    render(<PluginLogPanel />)
    fireEvent.click(screen.getByRole('button', { name: /插件日志/ }))
    await waitFor(() => {
      expect(screen.getByText('host warning')).toBeTruthy()
    })

    const sideGroup = screen.getByRole('group', { name: '日志端侧' })
    fireEvent.click(within(sideGroup).getByRole('button', { name: 'Host' }))
    expect(screen.getByText('host warning')).toBeTruthy()
    expect(screen.queryByText('mounted beta panel')).toBeNull()
    expect(screen.queryByText('gamma boom')).toBeNull()

    fireEvent.click(within(sideGroup).getByRole('button', { name: 'UI' }))
    expect(screen.queryByText('host warning')).toBeNull()
    expect(screen.getByText('mounted beta panel')).toBeTruthy()
    expect(screen.getByText('gamma boom')).toBeTruthy()

    const levelGroup = screen.getByRole('group', { name: '日志级别' })
    fireEvent.click(within(levelGroup).getByRole('button', { name: 'Error' }))
    expect(screen.queryByText('mounted beta panel')).toBeNull()
    expect(screen.getByText('gamma boom')).toBeTruthy()

    fireEvent.click(within(levelGroup).getByRole('button', { name: '全部' }))
    fireEvent.click(within(sideGroup).getByRole('button', { name: '全部' }))

    const search = screen.getByLabelText('搜索插件日志')
    fireEvent.change(search, { target: { value: 'ALPHA' } })
    expect(screen.getByText('host warning')).toBeTruthy()
    expect(screen.queryByText('mounted beta panel')).toBeNull()
    expect(screen.queryByText('gamma boom')).toBeNull()

    fireEvent.change(search, { target: { value: 'non-existent-plugin' } })
    expect(screen.getByText('没有匹配的插件日志。')).toBeTruthy()
  })

  it('toggles detail block for entries with detail', async () => {
    mockFetchPluginLogs.mockResolvedValue({ ok: true, logs: [] })
    logPlugin({
      id: 'ui-detail',
      ts: 1_700_000_005_000,
      level: 'error',
      stage: 'eval',
      plugin: 'wallpaper',
      message: 'eval crashed',
      detail: 'Error: bad factory\n  at loadPlugin',
    })

    render(<PluginLogPanel />)
    fireEvent.click(screen.getByRole('button', { name: /插件日志/ }))

    const detailBtn = await screen.findByRole('button', { name: '详情' })
    expect(screen.queryByText(/Error: bad factory/)).toBeNull()

    fireEvent.click(detailBtn)
    expect(screen.getByText(/Error: bad factory/)).toBeTruthy()
    expect(detailBtn.textContent).toBe('收起')

    fireEvent.click(detailBtn)
    expect(screen.queryByText(/Error: bad factory/)).toBeNull()
    expect(detailBtn.textContent).toBe('详情')
  })

  it('copies filtered logs as JSONL via clipboard API', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })

    logPlugin({
      id: 'ui-copy',
      ts: 1_700_000_006_000,
      level: 'info',
      stage: 'mount',
      plugin: 'wallpaper',
      message: 'ui mounted',
    })

    render(<PluginLogPanel />)
    fireEvent.click(screen.getByRole('button', { name: /插件日志/ }))
    await waitFor(() => {
      expect(screen.getByText('host warning')).toBeTruthy()
    })

    const sideGroup = screen.getByRole('group', { name: '日志端侧' })
    fireEvent.click(within(sideGroup).getByRole('button', { name: 'Host' }))

    fireEvent.click(screen.getByRole('button', { name: '复制全部' }))
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1)
    })
    const copied = writeText.mock.calls[0]?.[0] as string
    const lines = copied.split('\n').map((line) => JSON.parse(line) as PluginLogEntry)
    expect(lines.map((e) => e.id)).toEqual(['host-1'])
    expect(await screen.findByRole('button', { name: '已复制' })).toBeTruthy()
  })

  it('clears both UI store and host logs when clicking clear', async () => {
    logPlugin({
      id: 'ui-clear',
      ts: 1_700_000_007_000,
      level: 'info',
      stage: 'mount',
      plugin: 'wallpaper',
      message: 'to be cleared',
    })

    render(<PluginLogPanel />)
    fireEvent.click(screen.getByRole('button', { name: /插件日志/ }))
    await waitFor(() => {
      expect(screen.getByText('host warning')).toBeTruthy()
    })
    expect(screen.getByText('to be cleared')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '清空' }))
    await waitFor(() => {
      expect(mockClearPluginLogs).toHaveBeenCalledTimes(1)
    })
    expect(screen.getByText('暂无插件日志。')).toBeTruthy()
  })

  it('keeps displaying UI logs and shows error banner when host fetch fails', async () => {
    mockFetchPluginLogs.mockResolvedValue({ ok: false, logs: [], reason: 'offline' })
    logPlugin({
      id: 'ui-only',
      ts: 1_700_000_008_000,
      level: 'info',
      stage: 'discover',
      plugin: 'wallpaper',
      message: 'local ui log survives',
    })

    render(<PluginLogPanel />)
    fireEvent.click(screen.getByRole('button', { name: /插件日志/ }))

    expect(await screen.findByText(/offline/)).toBeTruthy()
    expect(screen.getByText('local ui log survives')).toBeTruthy()
  })

  it('shows gentle notice instead of throwing when clipboard API is unavailable', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: undefined,
    })

    render(<PluginLogPanel />)
    fireEvent.click(screen.getByRole('button', { name: /插件日志/ }))
    await waitFor(() => {
      expect(screen.getByText('host warning')).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('button', { name: '复制全部' }))
    expect(await screen.findByRole('button', { name: '剪贴板不可用' })).toBeTruthy()
  })
})
