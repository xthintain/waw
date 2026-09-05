import { afterEach, describe, expect, it, vi } from 'vitest'
import { installGlobalErrorReporting } from '../src/shared/logger'

describe('global browser error reporting', () => {
  afterEach(() => {
    delete window.__wawGlobalErrorReportingInstalled
    vi.unstubAllGlobals()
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
