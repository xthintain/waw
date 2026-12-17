import { describe, expect, it } from 'vitest'
import { safeMarkdownHref } from './markdown-links'

describe('safeMarkdownHref (SEC-109)', () => {
  it('allows only http, https and mailto URLs', () => {
    expect(safeMarkdownHref('https://example.com/a?b=1')).toBe('https://example.com/a?b=1')
    expect(safeMarkdownHref('http://127.0.0.1:3000/x')).toBe('http://127.0.0.1:3000/x')
    expect(safeMarkdownHref('mailto:user@example.com')).toBe('mailto:user@example.com')
  })

  it('rejects javascript:, data:, file:, vbscript:, relative and control-char URLs', () => {
    for (const href of [
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      'java\nscript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      'vbscript:msgbox(1)',
      '/relative/path',
      '//evil.example/x',
      '',
      null,
      undefined,
      42,
    ]) {
      expect(safeMarkdownHref(href), String(href)).toBeNull()
    }
  })
})
