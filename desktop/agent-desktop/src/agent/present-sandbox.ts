/**
 * `ui::present` sandbox for the desktop shell.
 *
 * Ported from web `lib/present-sandbox.ts` so the model's custom CSS/HTML and
 * the `data-present-id` click protocol behave the same on both surfaces. The
 * document lives in a srcdoc iframe with `sandbox="allow-scripts"` (no
 * same-origin): it can post a selection, it cannot touch the app's DOM.
 *
 * The model's HTML and CSS are treated as untrusted. Sanitising here is the
 * second line of defence after the sandbox, not a substitute for it.
 */
import type { TuiPresentItem, TuiPresentRequest } from './tui-types'

export interface TuiPresentCardView extends TuiPresentItem {
  /** A URL the iframe can load: data:, https:, or the host's request-scoped asset route. */
  embedSrc?: string
  /**
   * Mermaid source the gallery has already rendered. A srcdoc frame has no
   * module graph, so the diagram cannot be drawn inside it; the parent draws it
   * (same renderer as the transcript) and hands the SVG in.
   */
  svg?: string
}

export interface TuiPresentSandboxInput {
  mode: NonNullable<TuiPresentRequest['mode']>
  layout: NonNullable<TuiPresentRequest['layout']>
  items: TuiPresentCardView[]
  css?: string
  html?: string
}

// Inline SVG is HOW most model-made "UI" is drawn; removing it left the card
// blank (the old tag list cut every <svg> block). Scripts, frames and form
// controls stay out; on* handlers and javascript: URLs are stripped below.
const TAG_CUT =
  /<\s*(script|iframe|object|embed|link|meta|base|form|input|textarea|button|foreignobject)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi
const TAG_VOID =
  /<\s*(script|iframe|object|embed|link|meta|base|form|input|textarea|button)\b[^>]*\/?>/gi
const ON_ATTR = /[\s/]on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi
const URL_ATTR = /(\b(?:href|src|xlink:href))\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi
const CSS_BAD = /@import|expression\s*\(|url\s*\(|-moz-binding|behavior\s*:/gi
// `</style` inside CSS text closes the surrounding <style> element and lets
// model CSS inject markup/script (the CSP allows inline scripts in the frame).
const CSS_STYLE_CLOSE = /<\/style/gi

function decodeAttrEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex: string) => {
      try {
        return String.fromCodePoint(parseInt(hex, 16))
      } catch {
        return ''
      }
    })
    .replace(/&#(\d+);?/g, (_, dec: string) => {
      try {
        return String.fromCodePoint(Number(dec))
      } catch {
        return ''
      }
    })
}

function isUnsafeUrlValue(rawValue: string): boolean {
  const compact = decodeAttrEntities(rawValue)
    // eslint-disable-next-line no-control-regex -- rejecting control bytes IS the point
    .replace(/[\u0000- ]+/g, '')
    .toLowerCase()
  return /^(javascript|vbscript):/.test(compact)
}

function stripUnsafeUrlAttrs(html: string): string {
  return html.replace(
    URL_ATTR,
    (match, _attr: string, _value: string, dq?: string, sq?: string, bare?: string) => {
      const value = dq ?? sq ?? bare ?? ''
      if (isUnsafeUrlValue(value)) return ''
      return match
    },
  )
}

export function sanitizePresentHtml(raw: string): string {
  let current = String(raw ?? '')
  // SEC-110: a single pass lets nested tags rebuild a dangerous tag
  // (`<scr<script>ipt>`). Repeat to a fixed point; if a pathological input
  // still changes at the cap, escape the remaining angle brackets.
  for (let pass = 0; pass < 1000; pass += 1) {
    const next = stripUnsafeUrlAttrs(
      current.replace(TAG_CUT, '').replace(TAG_VOID, '').replace(ON_ATTR, ''),
    )
    if (next === current) return next
    current = next
  }
  return current.replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export function sanitizePresentCss(raw: string): string {
  return (
    String(raw ?? '')
      .replace(CSS_STYLE_CLOSE, '/*stripped*/')
      // A raw `<` can only matter to the surrounding HTML tokenizer; CSS never
      // needs it, and escaping it keeps markup payloads from being reconstructed.
      .replace(/</g, '\\3c ')
      .replace(CSS_BAD, '/*stripped*/')
  )
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function mediaHtml(item: TuiPresentCardView): string {
  if (item.svg) {
    return `<div class="waw-media waw-svg">${item.svg}</div>`
  }
  if (item.embedSrc) {
    return `<img class="waw-media" alt="${escapeHtml(item.title ?? item.filename ?? item.id ?? '')}" src="${escapeHtml(item.embedSrc)}" />`
  }
  if (item.kind === 'html' && item.html) {
    return `<div class="waw-media waw-html">${sanitizePresentHtml(item.html)}</div>`
  }
  if (item.markdown) {
    return `<pre class="waw-media waw-text">${escapeHtml(item.markdown)}</pre>`
  }
  if (item.text || item.mermaid) {
    return `<pre class="waw-media waw-text">${escapeHtml(item.text ?? item.mermaid ?? '')}</pre>`
  }
  const name = escapeHtml(item.filename ?? item.title ?? item.id ?? '')
  return `<div class="waw-media waw-file"><span class="waw-file-icon">📄</span><span>${name}</span></div>`
}

export function defaultCardsHtml(items: TuiPresentCardView[]): string {
  return items
    .map((item, index) => {
      const id = item.id?.trim() || `i${index + 1}`
      const title = escapeHtml(item.title ?? id)
      const cap = item.caption ? `<p class="waw-cap">${escapeHtml(item.caption)}</p>` : ''
      return `<article class="waw-card" data-present-id="${escapeHtml(id)}" role="button" tabindex="0">
  <header class="waw-card-h"><span class="waw-title">${title}</span><span class="waw-kind">${escapeHtml(item.kind)}</span></header>
  ${mediaHtml(item)}
  ${cap}
</article>`
    })
    .join('\n')
}

export const PRESENT_DEFAULT_CSS = `html,body{margin:0;height:100%;background:
  radial-gradient(1200px 280px at 0 -40px,#fde6d4 0%,transparent 55%),
  linear-gradient(180deg,#f3e6d8,#f7efe6);color:#2a2118;font:13px/1.45 "Segoe UI","Microsoft YaHei UI",system-ui,sans-serif}
#root{min-height:100%;padding:12px;box-sizing:border-box}
.waw-gallery{display:grid;gap:12px;align-content:start}
.waw-gallery[data-layout="nine"]{grid-template-columns:repeat(3,minmax(0,1fr))}
.waw-gallery[data-layout="grid"]{grid-template-columns:repeat(auto-fill,minmax(176px,1fr))}
.waw-gallery[data-layout="list"]{grid-template-columns:1fr}
.waw-gallery[data-layout="row"]{grid-auto-flow:column;grid-auto-columns:minmax(220px,1fr);overflow-x:auto;padding-bottom:4px}
.waw-gallery[data-layout="custom"]{grid-template-columns:1fr}
.waw-card{position:relative;display:flex;flex-direction:column;gap:8px;padding:10px;border:1px solid #e4d5c5;border-radius:14px;background:
  linear-gradient(180deg,#fffdfb,#fffaf5 40%,#f7efe6);cursor:pointer;min-width:0;outline:none;
  box-shadow:0 1px 0 rgb(255 255 255 / .8) inset,0 8px 20px rgb(31 22 18 / .06);transition:transform .12s ease,box-shadow .12s ease,border-color .12s ease}
.waw-card:hover{border-color:#c9b29a;transform:translateY(-1px);box-shadow:0 10px 24px rgb(31 22 18 / .1)}
.waw-card.is-selected{border-color:#c45c26;box-shadow:0 0 0 2px #c45c26,0 10px 22px rgb(196 92 38 / .18)}
.waw-card-h{display:flex;justify-content:space-between;gap:8px;align-items:center}
.waw-title{font-weight:650;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.waw-kind{font-size:10px;letter-spacing:.04em;text-transform:uppercase;color:#8a3d14;background:#fde6d4;border:1px solid #f0c9a8;border-radius:999px;padding:2px 8px}
.waw-cap{margin:0;font-size:11px;color:#7a6858;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.waw-media{width:100%;border-radius:10px;background:
  linear-gradient(45deg,#efe4d6 25%,transparent 25%),linear-gradient(-45deg,#efe4d6 25%,transparent 25%),
  linear-gradient(45deg,transparent 75%,#efe4d6 75%),linear-gradient(-45deg,transparent 75%,#efe4d6 75%);
  background-size:16px 16px;background-position:0 0,0 8px,8px -8px,-8px 0;background-color:#f3e6d8}
.waw-gallery[data-layout="nine"] .waw-media{aspect-ratio:1;object-fit:cover;height:auto;max-height:none}
.waw-gallery:not([data-layout="nine"]) img.waw-media{max-height:220px;object-fit:contain;background:#efe4d6;padding:6px;box-sizing:border-box}
.waw-text{margin:0;padding:12px 12px 12px 14px;max-height:180px;overflow:auto;white-space:pre-wrap;font-size:12px;border-left:3px solid #c45c26;background:#fffaf5;color:#2a2118}
.waw-file{min-height:108px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;color:#56483c;font-size:12px;
  background:radial-gradient(120px 80px at 50% 0,#fde6d4,transparent 70%),#fffaf5}
.waw-file-icon{font-size:28px;filter:drop-shadow(0 2px 0 rgb(196 92 38 / .15))}
.waw-html{padding:8px;overflow:auto;max-height:240px;background:#fffaf5}
.waw-svg{display:flex;align-items:center;justify-content:center;padding:8px;box-sizing:border-box;overflow:auto;background:#fffaf5}
.waw-svg svg{max-width:100%;max-height:100%;height:auto}
`

const HOST_JS = `(() => {
  const mode = document.body.getAttribute('data-mode') || 'pick_one';
  const selected = new Set();
  if (mode === 'confirm') {
    document.querySelectorAll('[data-present-id]').forEach((el) => {
      const id = el.getAttribute('data-present-id');
      if (id) selected.add(id);
    });
  }
  function paint() {
    document.querySelectorAll('[data-present-id]').forEach((el) => {
      const id = el.getAttribute('data-present-id');
      el.classList.toggle('is-selected', Boolean(id && selected.has(id)));
    });
    parent.postMessage({ source: 'waw-present', type: 'selection', ids: Array.from(selected) }, '*');
  }
  function toggle(id) {
    if (mode === 'confirm') return;
    if (mode === 'pick_one') {
      if (selected.size === 1 && selected.has(id)) selected.clear();
      else { selected.clear(); selected.add(id); }
    } else {
      if (selected.has(id)) selected.delete(id); else selected.add(id);
    }
    paint();
  }
  document.addEventListener('click', (e) => {
    const el = e.target && e.target.closest ? e.target.closest('[data-present-id]') : null;
    if (!el) return;
    const id = el.getAttribute('data-present-id');
    if (id) toggle(id);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const el = e.target && e.target.closest ? e.target.closest('[data-present-id]') : null;
    if (!el) return;
    e.preventDefault();
    const id = el.getAttribute('data-present-id');
    if (id) toggle(id);
  });
  paint();
})();`

export function buildPresentSrcdoc(input: TuiPresentSandboxInput): string {
  const cards = defaultCardsHtml(input.items)
  let galleryInner = cards
  if (input.html?.trim()) {
    const custom = sanitizePresentHtml(input.html)
    galleryInner = custom.includes('{{cards}}') ? custom.replace(/\{\{cards\}\}/g, cards) : custom
  }
  const modelCss = input.css?.trim() ? sanitizePresentCss(input.css) : ''
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: https: http:; style-src 'unsafe-inline'; script-src 'unsafe-inline'"/>
<style>${PRESENT_DEFAULT_CSS}</style>
${modelCss ? `<style id="waw-model-css">${modelCss}</style>` : ''}
</head>
<body data-mode="${escapeHtml(input.mode)}">
<div id="root">
  <div class="waw-gallery" data-layout="${escapeHtml(input.layout)}" id="gallery">${galleryInner}</div>
</div>
<script>${HOST_JS}</script>
</body>
</html>`
}
