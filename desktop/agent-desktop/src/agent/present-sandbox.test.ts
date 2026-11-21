import { describe, expect, it } from 'vitest'
import { buildPresentSrcdoc, sanitizePresentCss, sanitizePresentHtml } from './present-sandbox'

describe('present sandbox', () => {
  it('strips scripts, handlers and javascript: URLs from model html', () => {
    const html = sanitizePresentHtml(
      '<script>alert(1)</script><div onclick="x()" data-present-id="i1" style="color:red">hi</div><a href="javascript:alert(1)">x</a>',
    )
    expect(html).not.toContain('<script')
    expect(html).not.toContain('onclick')
    expect(html).not.toContain('javascript:')
    expect(html).toContain('data-present-id="i1"')
  })

  it('keeps inline SVG — it is how model-made UI is drawn — but not its scripts', () => {
    const html = sanitizePresentHtml(
      '<svg width="10" height="10"><script>alert(1)</script><circle cx="5" cy="5" r="5"/></svg>',
    )
    expect(html).toContain('<svg')
    expect(html).toContain('<circle')
    expect(html).not.toContain('<script')
  })

  it('strips import/url() from model css', () => {
    const css = sanitizePresentCss('@import "x.css"; .a{background:url(x.png)}')
    expect(css).not.toContain('@import')
    expect(css).not.toContain('url(')
  })

  it('embeds default cards with stable ids and the requested layout', () => {
    const doc = buildPresentSrcdoc({
      mode: 'pick_many',
      layout: 'list',
      items: [{ id: 'i1', kind: 'image', title: '图一', embedSrc: '/tui-host/present/p/i1' }],
    })
    expect(doc).toContain('data-layout="list"')
    expect(doc).toContain('data-mode="pick_many"')
    expect(doc).toContain('data-present-id="i1"')
    expect(doc).toContain('src="/tui-host/present/p/i1"')
    expect(doc).toContain("source: 'waw-present'")
  })

  it('draws a pre-rendered mermaid card instead of showing its source', () => {
    const doc = buildPresentSrcdoc({
      mode: 'pick_one',
      layout: 'grid',
      items: [
        {
          id: 'm1',
          kind: 'mermaid',
          title: '流程',
          mermaid: 'graph TD; A-->B',
          svg: '<svg data-check="drawn"><circle r="2"/></svg>',
        },
      ],
    })
    expect(doc).toContain('waw-svg')
    expect(doc).toContain('data-check="drawn"')
    expect(doc).not.toContain('graph TD')
  })

  it('substitutes {{cards}} in custom html', () => {
    const doc = buildPresentSrcdoc({
      mode: 'pick_one',
      layout: 'custom',
      items: [{ id: 'i1', kind: 'text', text: 'hello' }],
      html: '<section class="mine">{{cards}}</section>',
    })
    expect(doc).toContain('<section class="mine">')
    expect(doc).toContain('data-present-id="i1"')
  })
})
