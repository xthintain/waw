import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createLogger,
  getRecentLogs,
  installGlobalErrorReporting,
  resetLogRingForTests,
  subscribeLogs,
} from '../src/shared/logger'

describe('global browser error reporting', () => {
  afterEach(() => {
    delete window.__wawGlobalErrorReportingInstalled
    vi.unstubAllGlobals()
    resetLogRingForTests()
  })

  it('reports unhandled promise rejections through the client log endpoint', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    installGlobalErrorReporting()
    const event = new Event('unhandledrejection')
    Object.defineProperty(event, 'reason', { value: new Error('browser boom') })
    window.dispatchEvent(event)
    expect(consoleError).toHaveBeenCalledWith(
      '[ERROR]',
      'browser',
      'browser.unhandled_rejection',
      expect.objectContaining({ event: 'browser.unhandled_rejection', err: 'browser boom' }),
    )
  })
})

describe('frontend log ring', () => {
  afterEach(() => {
    resetLogRingForTests()
  })

  it('keeps recent records and notifies subscribers', () => {
    const seen: string[] = []
    const stop = subscribeLogs((records) => {
      seen.push(records.at(-1)?.msg ?? '')
    })
    createLogger('ring-test').info('tree.mount.ui', { origin: 'git_import' })
    expect(getRecentLogs().at(-1)).toMatchObject({
      module: 'ring-test',
      msg: 'tree.mount.ui',
      origin: 'git_import',
    })
    expect(seen).toContain('tree.mount.ui')
    stop()
  })
})
