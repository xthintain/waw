import { describe, expect, it } from 'vitest'
import {
  buildPresentSrcdoc,
  sanitizePresentCss,
  sanitizePresentHtml,
} from '../src/lib/present-sandbox'

describe('present sandbox srcdoc', () => {
  it('九宫格默认三列，卡片带 data-present-id', () => {
    const html = buildPresentSrcdoc({
      mode: 'pick_one',
      layout: 'nine',
      items: [
        { id: 'a', kind: 'image', title: 'A', embedSrc: 'data:image/png;base64,xx' },
        { id: 'b', kind: 'text', title: 'B', text: 'hello' },
      ],
    })
    expect(html).toContain('data-layout="nine"')
    expect(html).toContain('grid-template-columns:repeat(3,minmax(0,1fr))')
    expect(html).toContain('data-present-id="a"')
    expect(html).toContain('data-present-id="b"')
    expect(html).toContain("source: 'waw-present'")
  })

  it('消毒 html/css，并支持 {{cards}}', () => {
    expect(sanitizePresentHtml('<div onclick="alert(1)">x</div>')).not.toContain('onclick')
    expect(sanitizePresentHtml('<script>alert(1)</script><b>ok</b>')).toContain('<b>ok</b>')
    expect(sanitizePresentCss('body{background:url(https://evil)} @import "x";')).not.toContain(
      'url(',
    )
    const html = buildPresentSrcdoc({
      mode: 'pick_one',
      layout: 'custom',
      items: [{ id: 'i1', kind: 'text', title: 'T', text: 'n' }],
      html: '<section class="mine">{{cards}}</section><script>x()</script>',
      css: '.mine{display:flex}',
    })
    expect(html).toContain('class="mine"')
    expect(html).toContain('data-present-id="i1"')
    expect(html).not.toContain('<script>x()')
    expect(html).toContain('.mine{display:flex}')
  })
})
