import { describe, expect, it } from 'vitest'
import { looksLikeWindows } from './platform'

/**
 * The user agent of each shell webview, trimmed to the part that decides the
 * answer. Getting this wrong shows a DMABUF switch on WebView2, where the
 * renderer it configures does not exist.
 */
describe('looksLikeWindows', () => {
  it('recognises WebView2 and desktop Edge on Windows', () => {
    expect(
      looksLikeWindows(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
      ),
    ).toBe(true)
    // Older Windows versions report a different NT number; the shell only
    // supports 11, but the check must not depend on the version.
    expect(looksLikeWindows('Mozilla/5.0 (Windows NT 6.1; WOW64)')).toBe(true)
  })

  it('does not mistake WebKitGTK on Linux for Windows', () => {
    expect(
      looksLikeWindows(
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
      ),
    ).toBe(false)
  })

  it('says no to an empty or unrelated user agent', () => {
    expect(looksLikeWindows('')).toBe(false)
    expect(looksLikeWindows('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe(false)
  })
})
