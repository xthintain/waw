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

  it('neutralises </style breakouts in model css (SEC-089)', () => {
    for (const payload of [
      '</style><script>alert(1)</script>',
      '</STYLE ><img src=x onerror=alert(1)>',
      '</StYlE><script>parent.postMessage("x","*")</script>',
    ]) {
      const css = sanitizePresentCss(payload)
      expect(css.toLowerCase()).not.toContain('</style')
      const doc = buildPresentSrcdoc({
        mode: 'pick_one',
        layout: 'grid',
        items: [{ id: 'i1', kind: 'text', text: 'x' }],
        css: payload,
      })
      // Only the two legitimate closing tags (default + model style) remain.
      expect((doc.match(/<\/style>/gi) ?? []).length).toBe(2)
      expect(doc).not.toContain('<img src=x onerror=alert(1)>')
    }
  })

  it('rejects nested tag reconstruction and entity-obfuscated javascript URLs (SEC-110)', () => {
    const nested = sanitizePresentHtml(
      '<scr<script>ipt>alert(1)</scr</script>ipt><div o<script></script>nclick=alert(2)>x</div>',
    )
    expect(nested.toLowerCase()).not.toContain('<script')
    expect(nested.toLowerCase()).not.toContain('onclick')
    const urls = sanitizePresentHtml(
      '<a href="javascript:alert(1)">a</a><a href="java&#115;cript:alert(2)">b</a><a href="JaVaScRiPt:alert(3)">c</a>',
    )
    expect(urls.toLowerCase()).not.toContain('javascript')
    expect(urls.toLowerCase()).not.toContain('java&#115;cript')
    expect(sanitizePresentHtml('<a href="https://example.com">ok</a>')).toContain(
      'href="https://example.com"',
    )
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
