// 消息里的附件 chip：图片出缩略图，其余显示文件名。
// /api/uploads/:id/content 受 JWT 保护，`<a href>` 直开会 401；本服务路径改为
// fetch 带 Bearer → blob → 临时 URL 预览/下载，并在用完后 revoke。
import { useState, type MouseEvent } from 'react'
import type { AttachmentRef } from '@waw/shared-types'
import { AuthImage } from '../AuthImage'
import { getAuthToken } from '../../services/api'
import { createLogger } from '../../shared/logger'

const log = createLogger('AttachmentChip')
const API_BASE = import.meta.env.VITE_API_URL ?? '/api'

function isOwnApiUrl(url: string): boolean {
  return url.startsWith('/api/') || url.startsWith(API_BASE + '/')
}

function triggerDownload(url: string, filename: string): void {
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
}

export function AttachmentChip({ a, dark }: { a: AttachmentRef; dark?: boolean }) {
  const isImg = a.contentType.startsWith('image/')
  const [busy, setBusy] = useState(false)

  async function openAttachment(event: MouseEvent<HTMLAnchorElement>): Promise<void> {
    const url = a.url
    if (!url) {
      event.preventDefault()
      return
    }
    // 外部预签名 URL（MinIO 等）本身可直开，不转发本服务凭据。
    if (!isOwnApiUrl(url)) return
    event.preventDefault()
    if (busy) return

    // 弹窗必须在用户手势的同步阶段打开：await fetch 之后再 window.open，
    // Safari 会静默拦截，Firefox/Chrome 在大附件或慢链路超过瞬态激活窗口时也会拦截。
    const previewWindow = isImg ? window.open('', '_blank') : null
    if (previewWindow) {
      try {
        previewWindow.opener = null
      } catch {
        // 已关闭 / 跨源引用：忽略
      }
    }

    setBusy(true)
    let objectUrl: string | null = null
    try {
      const token = getAuthToken()
      const res = await fetch(url, {
        headers: token ? { authorization: `Bearer ${token}` } : {},
      })
      if (!res.ok) throw new Error(`attachment fetch ${res.status}`)
      const blob = await res.blob()
      objectUrl = URL.createObjectURL(blob)
      if (isImg) {
        if (previewWindow) {
          // 新标签页尚未加载完时不能立刻 revoke，交给稍后的定时器释放。
          previewWindow.location.href = objectUrl
          const pending = objectUrl
          window.setTimeout(() => URL.revokeObjectURL(pending), 60_000)
        } else {
          // 占位窗口被拦截（window.open 返回 null）：回退到下载，避免点击后毫无反馈。
          triggerDownload(objectUrl, a.filename)
          URL.revokeObjectURL(objectUrl)
        }
      } else {
        triggerDownload(objectUrl, a.filename)
        URL.revokeObjectURL(objectUrl)
      }
    } catch (err) {
      try {
        previewWindow?.close()
      } catch {
        // 忽略关闭失败
      }
      if (objectUrl) URL.revokeObjectURL(objectUrl)
      log.warn('attachment open failed', {
        err: err instanceof Error ? err.message : String(err),
        attachmentId: a.id,
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <a
      href={a.url}
      target="_blank"
      rel="noreferrer"
      aria-busy={busy}
      onClick={(event) => void openAttachment(event)}
      className={
        dark
          ? 'chat-attach-chip chat-attach-chip--on-user'
          : 'chat-attach-chip chat-attach-chip--on-assistant'
      }
    >
      {isImg && a.thumbUrl ? (
        <AuthImage src={a.thumbUrl} alt={a.filename} className="h-8 w-8 rounded object-cover" />
      ) : (
        <span>📄</span>
      )}
      <span className="max-w-[120px] truncate">{a.filename}</span>
    </a>
  )
}
