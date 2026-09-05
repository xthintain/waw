// 隔离 iframe 画廊：父页先把图转 data URL、mermaid 转 SVG，再写入 srcdoc。
import { useEffect, useMemo, useRef, useState } from 'react'
import type { PresentHitl, PresentItem } from '@waw/shared-types'
import { getAuthToken } from '../../services/api'
import { buildPresentSrcdoc, type PresentCardView } from '../../lib/present-sandbox'

const API_BASE = import.meta.env.VITE_API_URL ?? '/api'

async function blobToDataUrl(blob: Blob): Promise<string> {
  return await new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(new Error('read blob failed'))
    r.readAsDataURL(blob)
  })
}

async function embedPreview(src?: string): Promise<string | undefined> {
  if (!src) return undefined
  if (src.startsWith('data:') || src.startsWith('https://')) return src
  if (!(src.startsWith('/api/') || src.startsWith(`${API_BASE}/`))) return undefined
  const token = getAuthToken()
  const res = await fetch(src, { headers: token ? { authorization: `Bearer ${token}` } : {} })
  if (!res.ok) throw new Error(`preview ${res.status}`)
  return blobToDataUrl(await res.blob())
}

async function renderMermaidSvg(source: string): Promise<string | undefined> {
  try {
    const mermaid = (await import('mermaid')).default
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'neutral' })
    const id = `waw-mmd-${Math.random().toString(36).slice(2, 10)}`
    const out = await mermaid.render(id, source)
    return out.svg
  } catch {
    return undefined
  }
}

async function hydrateItems(items: PresentItem[]): Promise<PresentCardView[]> {
  const out: PresentCardView[] = []
  for (const item of items) {
    const view: PresentCardView = { ...item }
    if (item.kind === 'mermaid' && item.mermaid) {
      view.svg = await renderMermaidSvg(item.mermaid)
    }
    if (item.previewUrl && (item.kind === 'image' || item.mime?.startsWith('image/'))) {
      try {
        view.embedSrc = await embedPreview(item.previewUrl)
      } catch {
        view.embedSrc = undefined
      }
    }
    out.push(view)
  }
  return out
}

export function PresentSandbox({
  present,
  onSelectionChange,
  fill = false,
}: {
  present: PresentHitl
  onSelectionChange: (ids: string[]) => void
  /** 占满聊天主栏剩余高度 */
  fill?: boolean
}) {
  const [views, setViews] = useState<PresentCardView[] | null>(null)
  const iframeRef = useRef<HTMLIFrameElement>(null)

  useEffect(() => {
    let cancelled = false
    void hydrateItems(present.items).then((v) => {
      if (!cancelled) setViews(v)
    })
    return () => {
      cancelled = true
    }
  }, [present.items])

  const srcdoc = useMemo(() => {
    if (!views) return ''
    return buildPresentSrcdoc({
      mode: present.mode,
      layout: present.layout ?? 'nine',
      items: views,
      css: present.css,
      html: present.html,
    })
  }, [views, present.mode, present.layout, present.css, present.html])

  useEffect(() => {
    const onMsg = (ev: MessageEvent) => {
      if (ev.source !== iframeRef.current?.contentWindow) return
      const data = ev.data as { source?: string; type?: string; ids?: unknown }
      if (data?.source !== 'waw-present' || data.type !== 'selection') return
      if (!Array.isArray(data.ids)) return
      onSelectionChange(data.ids.filter((x): x is string => typeof x === 'string'))
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [onSelectionChange])

  if (!views) {
    return (
      <div
        className={`flex items-center justify-center text-sm text-[var(--color-ink-muted)] ${
          fill ? 'min-h-0 flex-1' : 'h-[min(52vh,420px)]'
        }`}
      >
        准备展示…
      </div>
    )
  }

  return (
    <iframe
      ref={iframeRef}
      title="展示隔离区"
      sandbox="allow-scripts"
      srcDoc={srcdoc}
      className={
        fill ? 'present-iframe min-h-0 w-full flex-1' : 'present-iframe h-[min(56vh,480px)] w-full'
      }
    />
  )
}
