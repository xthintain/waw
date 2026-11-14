/**
 * ui::present 后台审计：来源归属 + 展示面。不写文件字节/dataUrl 原文。
 *
 * 生命周期（journal 按 event 过滤）：
 * - present.indexed：组 HITL、写入路径索引/dataUrl 缓存
 * - present.shown：向用户弹出 HITL 沙箱画廊（surface=hitl_sandbox）
 * - present.previewed：JWT 拉取预览字节（surface=present_preview_http）
 * - present.resolved：hitl_response 解析出的 action/selected
 * - present.dropped：清预览索引（reason=hold_ttl|resolved_grace|sweep|explicit；phase=hold|grace）
 */
import { layerLogger } from '../../../shared/logger'

const log = layerLogger('present-audit', 'tool', 'basic')

export type PresentAuditEvent =
  'present.indexed' | 'present.shown' | 'present.previewed' | 'present.resolved' | 'present.dropped'

export interface PresentAuditItem {
  itemId: string
  itemKind?: string
  origin?: string
  relPath?: string
  /** 仅服务端日志：工作区绝对路径 */
  absPath?: string
  url?: string
  contentSha256?: string
  mime?: string
  filename?: string
  size?: number
  title?: string
}

export interface PresentAuditFields {
  requestId?: string
  sessionId?: string
  userId?: string
  callId: string
  layout?: string
  mode?: string
  surface?: string
  itemId?: string
  items?: PresentAuditItem[]
  selected?: string[]
  action?: string
  viewerUserId?: string
  /** dropped：hold_ttl / resolved_grace / sweep / explicit */
  reason?: string
  phase?: string
}

export function logPresentAudit(event: PresentAuditEvent, fields: PresentAuditFields): void {
  log.info(
    {
      event,
      surface: fields.surface ?? 'hitl_sandbox',
      requestId: fields.requestId || undefined,
      sessionId: fields.sessionId || undefined,
      userId: fields.userId,
      callId: fields.callId,
      layout: fields.layout,
      mode: fields.mode,
      itemId: fields.itemId,
      items: fields.items,
      selected: fields.selected,
      action: fields.action,
      viewerUserId: fields.viewerUserId,
      reason: fields.reason,
      phase: fields.phase,
    },
    event,
  )
}

export function parsePresentSelection(response: string): {
  action?: string
  selected?: string[]
  titles?: string[]
  comment?: string
} {
  try {
    const raw = JSON.parse(response) as {
      action?: unknown
      selected?: unknown
      titles?: unknown
      comment?: unknown
    }
    const action = typeof raw.action === 'string' ? raw.action : undefined
    const selected = Array.isArray(raw.selected)
      ? raw.selected.filter((x): x is string => typeof x === 'string')
      : undefined
    const titles = Array.isArray(raw.titles)
      ? raw.titles.filter((x): x is string => typeof x === 'string')
      : undefined
    const comment =
      typeof raw.comment === 'string' && raw.comment.trim() ? raw.comment.trim() : undefined
    return { action, selected, titles, comment }
  } catch {
    return {}
  }
}

/** 回喂模型的展示结果：必须带上用户补充说明，不能只留 action/selected。 */
export function formatPresentToolResult(
  response: string,
  items: Array<{
    id: string
    kind: string
    title?: string
    previewUrl?: string
    mime?: string
    filename?: string
  }>,
): string {
  const sel = parsePresentSelection(response)
  const body: Record<string, unknown> = {
    action: sel.action,
    selected: sel.selected ?? [],
    items: items.map((i) => ({
      id: i.id,
      kind: i.kind,
      title: i.title,
      previewUrl: i.previewUrl,
      mime: i.mime,
      filename: i.filename,
    })),
  }
  if (sel.titles && sel.titles.length > 0) body.titles = sel.titles
  if (sel.comment) body.comment = sel.comment
  return JSON.stringify(body)
}
