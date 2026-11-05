// 全局 HITL 弹窗：挂载在 App 根（ViewPane 之外），任意页面可见可响应。
// 数据源：ui.store 的 globalHitl（由 App 根订阅 WS 单例写入）。
// 响应：通过全局 WS 单例发送 hitl_response。
// 附件：PromptModal 支持粘贴/选择图片，上传后展示缩略图；图片作为一次性附件
// 随 hitl_response 发送，后端走 read-image(OCR) 注入工具结果回喂模型（不持久化到会话历史）。
import { useEffect, useRef, useState } from 'react'
import type { Attachment, AttachmentRef, HitlOption } from '@waw/shared-types'
import { getAgentWs } from '../services/agent-ws'
import { useUiStore } from '../stores/ui.store'
import { uploadFile } from '../services/upload'
import { createLogger } from '../shared/logger'
import { PlanApprovalModal } from './chat/PlanApprovalModal'
import { ShellApprovalModal } from './chat/ShellApprovalModal'
import { WorkspaceSwitchModal } from './chat/WorkspaceSwitchModal'
import { PluginDialog } from './plugins/PluginDialog'
import { MarkdownBody } from './MarkdownBody'
import { AuthImage } from './AuthImage'

const log = createLogger('GlobalHitlModal')

export interface HitlResponsePayload {
  response: string
  /** 随 HITL 回复附带的一次性附件（图片走 OCR，不持久化） */
  attachments?: Attachment[]
}

/** 通用 prompt 弹窗（kind 非 shell/workspace/plan 时）；支持粘贴/选择图片附件并展示缩略图。 */
function PromptModal({
  prompt,
  options,
  onRespond,
}: {
  prompt: string
  options?: HitlOption[]
  onRespond: (payload: HitlResponsePayload) => void
}) {
  const [value, setValue] = useState('')
  const [choice, setChoice] = useState<number | null>(null)
  const [other, setOther] = useState((options?.length ?? 0) === 0)
  const [files, setFiles] = useState<Attachment[]>([])
  const [uploading, setUploading] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    setValue('')
    setChoice(null)
    setOther((options?.length ?? 0) === 0)
    setFiles([])
  }, [prompt, options])

  const chosen = !other && choice != null ? options?.[choice]?.value : undefined
  // 选项是模型给的建议，不是限制：Other 永远存在，用户始终能自己写。
  const response = (other || !options?.length ? value.trim() : (chosen ?? '')).trim()

  const pickOther = (): void => {
    setOther(true)
    setChoice(null)
    window.setTimeout(() => inputRef.current?.focus(), 0)
  }

  // 本地发送前缩略图预览：Attachment 尚未上传完成/无 thumbUrl 时用本地 blob URL
  const localPreviews = useRef<Map<string, string>>(new Map())
  const [previewNonce, setPreviewNonce] = useState(0)

  useEffect(() => {
    // 组件卸载时释放本地 blob URL，避免内存泄漏
    const previews = localPreviews.current
    return () => {
      for (const url of previews.values()) {
        URL.revokeObjectURL(url)
      }
      previews.clear()
    }
  }, [])

  const pick = async (fileList: FileList | File[]): Promise<void> => {
    const list = [...fileList]
    if (list.length === 0) return
    setUploading(true)
    try {
      for (const f of list) {
        try {
          const att = await uploadFile(f)
          // 图片在发送前用本地 blob 预览（即时）；非图片不展示缩略图
          if (f.type.startsWith('image/')) {
            const blobUrl = URL.createObjectURL(f)
            localPreviews.current.set(att.id, blobUrl)
          }
          setFiles((prev) => [...prev, att])
        } catch (err) {
          log.error('hitl upload failed', { err: err instanceof Error ? err.message : String(err) })
        }
      }
      setPreviewNonce((n) => n + 1)
    } finally {
      setUploading(false)
    }
  }

  const removeFile = (id: string): void => {
    const url = localPreviews.current.get(id)
    if (url) {
      URL.revokeObjectURL(url)
      localPreviews.current.delete(id)
    }
    setFiles((prev) => prev.filter((a) => a.id !== id))
  }

  const send = (): void => {
    if (!response && files.length === 0) return
    onRespond({ response, attachments: files.length ? files : undefined })
  }

  const previewUrl = (a: Attachment): string | undefined => {
    if (!a.contentType.startsWith('image/')) return undefined
    return localPreviews.current.get(a.id) ?? a.thumbUrl ?? a.url
  }

  return (
    <PluginDialog title="需要确认" onClose={() => onRespond({ response: '' })}>
      <div className="mb-3">
        <MarkdownBody text={prompt} />
      </div>

      {options && options.length > 0 ? (
        <div className="mb-3 flex flex-col gap-2" role="radiogroup" aria-label="可选项">
          {options.map((option, index) => {
            const active = !other && choice === index
            return (
              <button
                key={`${option.value}-${index}`}
                type="button"
                role="radio"
                aria-checked={active}
                className={`flex w-full items-start gap-2 rounded-lg border px-3 py-2 text-left ${
                  active
                    ? 'border-[var(--color-accent)] bg-[var(--color-panel)]'
                    : 'border-[var(--color-line)]'
                }`}
                onClick={() => {
                  setChoice(index)
                  setOther(false)
                }}
              >
                <span className="mt-0.5 text-xs text-[var(--color-accent)]">
                  {active ? '●' : '○'}
                </span>
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-sm font-medium">{option.label}</span>
                  {option.description ? (
                    <span className="text-xs text-[var(--color-ink-muted)]">
                      {option.description}
                    </span>
                  ) : null}
                </span>
              </button>
            )
          })}
          <button
            type="button"
            role="radio"
            aria-checked={other}
            className={`flex w-full items-start gap-2 rounded-lg border px-3 py-2 text-left ${
              other
                ? 'border-[var(--color-accent)] bg-[var(--color-panel)]'
                : 'border-[var(--color-line)]'
            }`}
            onClick={pickOther}
          >
            <span className="mt-0.5 text-xs text-[var(--color-accent)]">{other ? '●' : '○'}</span>
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm font-medium">其他 / 自定义</span>
              <span className="text-xs text-[var(--color-ink-muted)]">
                选项都不合适时，自己写下回答
              </span>
            </span>
          </button>
        </div>
      ) : null}

      {files.length > 0 && (
        <div className="mb-3 flex flex-wrap gap-2">
          {files.map((a) => {
            const src = previewUrl(a)
            return (
              <span
                key={a.id}
                className="group relative inline-flex items-center gap-1 rounded-lg border border-[var(--color-line)] bg-[var(--color-panel)] p-1 pr-2"
              >
                {src ? (
                  <AuthImage
                    src={src}
                    alt={a.filename}
                    className="h-14 w-14 rounded object-cover"
                  />
                ) : (
                  <span className="flex h-14 w-14 items-center justify-center text-xl">📄</span>
                )}
                <span className="max-w-[100px] truncate text-xs text-[var(--color-ink-muted)]">
                  {a.filename}
                </span>
                <button
                  type="button"
                  aria-label="移除附件"
                  className="text-[var(--color-ink-muted)] hover:text-[var(--color-danger)]"
                  onClick={() => removeFile(a.id)}
                >
                  ×
                </button>
              </span>
            )
          })}
        </div>
      )}

      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) void pick(e.target.files)
          e.target.value = ''
        }}
      />

      <div className="mb-2 flex items-center gap-2">
        {other || !options?.length ? (
          <input
            ref={inputRef}
            className="ui-field w-full"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                send()
              }
            }}
            onPaste={(e) => {
              const items = e.clipboardData?.files
              if (items && items.length > 0) {
                e.preventDefault()
                void pick(items)
              }
            }}
            placeholder="输入回复，回车发送（可粘贴图片）"
            autoFocus={!options?.length}
          />
        ) : null}
        <button
          type="button"
          className="ui-btn-ghost px-3 py-2"
          onClick={() => fileInputRef.current?.click()}
          title="上传图片"
          disabled={uploading}
        >
          📎
        </button>
      </div>
      {uploading && <div className="mb-2 text-xs text-[var(--color-ink-muted)]">上传中…</div>}

      <div className="mt-4 flex justify-end gap-2">
        <button type="button" className="ui-btn-ghost" onClick={() => onRespond({ response: '' })}>
          取消
        </button>
        <button
          type="button"
          className="ui-btn-primary"
          disabled={(!response && files.length === 0) || uploading}
          onClick={send}
        >
          发送
        </button>
      </div>
      {/* previewNonce 仅用于触发重渲染读取最新 localPreviews（消除 unused 告警） */}
      <span className="hidden" data-preview-nonce={previewNonce} />
    </PluginDialog>
  )
}

export function GlobalHitlModal() {
  const hitl = useUiStore((s) => s.globalHitl)
  const clear = useUiStore((s) => s.clearGlobalHitl)

  const respond = (payload: HitlResponsePayload): void => {
    if (!hitl) return
    const refs: AttachmentRef[] | undefined = payload.attachments?.map((a) => ({
      id: a.id,
      filename: a.filename,
      contentType: a.contentType,
      size: a.size,
      url: a.url,
      thumbUrl: a.thumbUrl,
    }))
    getAgentWs().send({
      type: 'hitl_response',
      callId: hitl.callId,
      response: payload.response,
      attachmentIds: refs?.map((r) => r.id),
      attachments: refs,
    })
    clear()
  }

  if (!hitl) return null

  switch (hitl.kind) {
    case 'shell_approval':
      return <ShellApprovalModal pending={hitl} onRespond={(r) => respond({ response: r })} />
    case 'workspace_switch':
      return <WorkspaceSwitchModal pending={hitl} onRespond={(r) => respond({ response: r })} />
    case 'plan_approval':
      return (
        <PlanApprovalModal
          pending={hitl}
          onRespond={(r) => respond({ response: r })}
          // 唯一 h:=true 使 types 对齐；实际 onRespond 由其内部 decide
        />
      )
    case 'present':
      return null
    default:
      return (
        <PromptModal prompt={hitl.prompt} options={hitl.options} onRespond={(p) => respond(p)} />
      )
  }
}
