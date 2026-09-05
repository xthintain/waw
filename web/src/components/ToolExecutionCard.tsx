// 单次工具执行卡片：状态、参数、结果可折叠。
import { useState, type ReactNode } from 'react'
import type { CallToolResult, ToolHookReport } from '@waw/shared-types'
import {
  extractActionDescription,
  formatDurationMs,
  formatToolArgsDisplay,
  isJsonDebrisLine,
  parseToolResultJson,
  type ToolRun,
} from '../lib/tool-run'
import { categoryMeta, toolCapability, toolDisplayName } from '../lib/tool-catalog'
import { AccordionChevron } from './ui/chrome'
import { PresentImageGrid } from './chat/PresentImageGrid'
import type { PresentItem } from '@waw/shared-types'

export function ToolExecutionCard({
  run,
  streaming = true,
}: {
  run: ToolRun
  /** 消息整体是否仍在活跃流式；false = 该轮已收尾，工具卡绝不显示「运行中」 */
  streaming?: boolean
}) {
  const style = categoryMeta(run.tool.split('::')[0])
  // 运行中 = 工具块标记 running 且 消息仍在流式（对话未结束）。一旦对话结束（streaming=false），
  // 即使 run.status 残留 running 也视为已结束，绝不显示「运行中」。
  const isRunning = run.status === 'running' && streaming
  // 消息整体已收尾（streaming=false，历史/结束后）时，残留的 running 工具块绝不再显示「运行中」，
  // 降级为中性「已结束」（工具若真被中断，服务端 done/interrupted 会落定稿或已中断，此处仅防陈旧残留）。
  const badgeStatus: ToolRun['status'] | 'ended' = isRunning
    ? 'running'
    : run.status === 'running'
      ? 'ended'
      : run.status
  const expanded = useExpanded()
  const duration = formatDurationMs(run.startedAt, run.finishedAt)
  const actionDesc = extractActionDescription(run.args)

  return (
    <div
      className={`max-w-full overflow-hidden rounded-xl border text-left shadow-[var(--shadow-field)] ${
        run.tool === 'ui::present' ? 'w-full' : 'w-fit'
      } ${style.bar}`}
    >
      <button
        type="button"
        className="ui-accordion-trigger flex-wrap px-3 py-2.5 text-sm"
        onClick={() => expanded.toggle()}
        aria-expanded={expanded.open}
      >
        <span aria-hidden className="inline-flex h-5 shrink-0 items-center leading-none">
          {style.icon}
        </span>
        {actionDesc ? (
          <ActionDescription text={actionDesc} running={isRunning} />
        ) : (
          <ToolNameLabel name={toolDisplayName(run.tool)} muted={false} />
        )}
        {actionDesc && <ToolNameLabel name={toolDisplayName(run.tool)} muted />}
        <span className="ml-auto inline-flex shrink-0 items-center gap-2">
          <StatusBadge status={badgeStatus} />
          <span className="inline-flex h-5 items-center text-xs leading-none text-gray-400">
            {duration}
          </span>
          <AccordionChevron expanded={expanded.open} className="text-gray-400" />
        </span>
      </button>

      {run.tool === 'ui::present' ? (
        <div className="border-t border-black/5 px-3 py-2">
          <PresentImageGrid callId={run.callId} items={presentItemsFromRun(run)} />
        </div>
      ) : null}

      {run.result?.hooks && run.result.hooks.length > 0 ? (
        <div className="flex flex-wrap gap-1 border-t border-black/5 px-3 py-1.5">
          {run.result.hooks.map((hook) => (
            <HookStatusChip key={hook.pluginId} report={hook} />
          ))}
        </div>
      ) : null}

      {expanded.open && (
        <div className="space-y-2 border-t border-black/5 px-3 py-2">
          <CollapsibleBlock key={`${run.callId}-args-${run.status}`} title="参数">
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded bg-white/70 p-2 font-mono text-xs text-gray-800">
              {formatToolArgsDisplay(run.tool, run.args)}
            </pre>
          </CollapsibleBlock>
          {run.status !== 'running' &&
            run.result?.hooks &&
            run.result.hooks.some((h) => h.detail) && (
              <CollapsibleBlock key={`${run.callId}-hooks-${run.status}`} title="Hook 详情">
                <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded bg-white/70 p-2 font-mono text-xs text-gray-800">
                  {run.result.hooks
                    .map((h) => h.detail)
                    .filter(Boolean)
                    .join('\n\n')}
                </pre>
              </CollapsibleBlock>
            )}
          {run.status !== 'running' && run.result && (
            <CollapsibleBlock key={`${run.callId}-result-${run.status}`} title="结果">
              {run.truncated ? (
                <p className="mb-1 text-xs text-amber-700">
                  历史同步已截断长输出（完整结果仅存服务端）
                </p>
              ) : null}
              <ToolResultBody result={run.result} tool={run.tool} />
            </CollapsibleBlock>
          )}
          {isRunning && (
            <p className="flex items-center gap-2 text-xs text-gray-500">
              <Spinner /> 执行中…
            </p>
          )}
        </div>
      )}
    </div>
  )
}

function ActionDescription({ text, running }: { text: string; running: boolean }) {
  return (
    <span
      className={`inline-flex max-w-full items-center whitespace-normal break-words rounded px-1.5 py-0.5 text-xs font-medium leading-5 text-gray-800 bg-white/60 ${
        running ? 'tool-desc-breathe' : 'tool-desc-settled'
      }`}
    >
      {text}
    </span>
  )
}

function ToolNameLabel({ name, muted }: { name: string; muted: boolean }) {
  return (
    <code
      className={`inline-flex h-5 shrink-0 items-center break-all text-xs leading-none ${
        muted ? 'text-gray-400' : 'text-gray-600'
      }`}
    >
      {name}
    </code>
  )
}

function useExpanded(): { open: boolean; toggle: () => void } {
  const [open, setOpen] = useState(false)
  return { open, toggle: () => setOpen((v) => !v) }
}

function HookStatusChip({ report }: { report: ToolHookReport }) {
  const tone =
    report.status === 'fail'
      ? 'bg-red-100 text-red-800'
      : report.status === 'skip'
        ? 'bg-slate-100 text-slate-600'
        : 'bg-emerald-100 text-emerald-800'
  const statusLabel = report.status === 'fail' ? '问题' : report.status === 'skip' ? '跳过' : '通过'
  return (
    <span
      className={`inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-[11px] ${tone}`}
      title={report.detail ?? report.summary}
    >
      <span className="font-medium">{report.name}</span>
      <span>{statusLabel}</span>
      <span className="truncate">{report.summary}</span>
      {report.inject ? <span className="shrink-0 text-[10px] opacity-70">已注入</span> : null}
    </span>
  )
}

function StatusBadge({ status }: { status: ToolRun['status'] | 'ended' }) {
  if (status === 'running') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800">
        <Spinner /> 运行中
      </span>
    )
  }
  if (status === 'error') {
    return <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs text-red-700">失败</span>
  }
  if (status === 'ended') {
    return (
      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">已结束</span>
    )
  }
  return <span className="rounded-full bg-green-100 px-2 py-0.5 text-xs text-green-800">完成</span>
}

function Spinner() {
  return (
    <span
      className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-amber-400 border-t-transparent"
      aria-hidden
    />
  )
}

function CollapsibleBlock({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div>
      <button
        type="button"
        className="ui-accordion-trigger mb-1 gap-1 px-0 py-0.5 text-xs font-medium text-gray-600"
        onClick={() => setOpen((v) => !v)}
      >
        <AccordionChevron expanded={open} className="text-gray-400" />
        {title}
      </button>
      {open && children}
    </div>
  )
}

function ToolResultBody({ result, tool }: { result: CallToolResult; tool: string }) {
  const text = extractResultText(result)
  if (!text.trim() || isJsonDebrisLine(text.trim())) {
    return (
      <p className="rounded bg-red-50 p-2 text-xs text-red-800">
        工具返回不完整或格式异常，请重试或查看服务端日志。
      </p>
    )
  }
  const cap = toolCapability(tool)
  const parsed = cap.isShell && text ? parseToolResultJson(text) : null

  if (parsed) {
    return (
      <div className="min-w-0 space-y-2 text-xs">
        <div className="flex flex-wrap gap-2 text-gray-600">
          {parsed.exitCode !== undefined && parsed.exitCode !== null && (
            <span className="rounded bg-white/80 px-2 py-0.5">exit {String(parsed.exitCode)}</span>
          )}
          {parsed.timedOut && (
            <span className="rounded bg-red-100 px-2 py-0.5 text-red-700">超时</span>
          )}
          {parsed.truncated && (
            <span className="rounded bg-amber-100 px-2 py-0.5 text-amber-800">输出已截断</span>
          )}
        </div>
        {parsed.hint && <p className="text-amber-800">{parsed.hint}</p>}
        {parsed.stdout !== undefined && parsed.stdout !== '' && (
          <OutputBlock label="stdout" text={parsed.stdout} />
        )}
        {parsed.stderr !== undefined && parsed.stderr !== '' && (
          <OutputBlock label="stderr" text={parsed.stderr} error />
        )}
        {!parsed.stdout && !parsed.stderr && (
          <pre className="max-h-48 overflow-auto break-all rounded bg-white/70 p-2 font-mono text-gray-800">
            {text}
          </pre>
        )}
      </div>
    )
  }

  if (cap.isInstall && text) {
    try {
      const summary = JSON.parse(text) as {
        name?: string
        status?: string
        toolCount?: number
        tools?: string[]
        statusMessage?: string
      }
      return (
        <div className="space-y-1 text-xs text-gray-700">
          {summary.name && (
            <p>
              插件 <strong>{summary.name}</strong> · {summary.status}
            </p>
          )}
          {summary.toolCount !== undefined && <p>已注册 {summary.toolCount} 个工具</p>}
          {summary.tools && summary.tools.length > 0 && (
            <p className="font-mono text-gray-600">{summary.tools.join(', ')}</p>
          )}
          {summary.statusMessage && <p className="text-red-700">{summary.statusMessage}</p>}
        </div>
      )
    } catch {
      // fall through
    }
  }

  return (
    <pre
      className={`max-h-48 overflow-auto break-all rounded p-2 font-mono text-xs ${
        result.isError ? 'bg-red-50 text-red-900' : 'bg-white/70 text-gray-800'
      }`}
    >
      {text || '(空)'}
    </pre>
  )
}

function OutputBlock({ label, text, error }: { label: string; text: string; error?: boolean }) {
  return (
    <div className="min-w-0">
      <div
        className={`mb-0.5 text-[10px] uppercase tracking-wide ${error ? 'text-red-600' : 'text-gray-500'}`}
      >
        {label}
      </div>
      <pre
        className={`max-h-36 overflow-auto break-all rounded p-2 font-mono text-xs ${
          error ? 'bg-red-50/90 text-red-900' : 'bg-gray-900 text-gray-100'
        }`}
      >
        {text}
      </pre>
    </div>
  )
}

function extractResultText(result: CallToolResult): string {
  return result.content
    .map((part) => {
      if (part.type === 'text' && typeof part.text === 'string') return part.text
      if (part.type === 'json') return JSON.stringify(part.json, null, 2)
      return JSON.stringify(part)
    })
    .filter(Boolean)
    .join('\n')
}

function presentItemsFromRun(run: ToolRun): PresentItem[] {
  for (const part of run.result?.content ?? []) {
    if (part.type !== 'text' || typeof part.text !== 'string') continue
    try {
      const parsed = JSON.parse(part.text) as { items?: PresentItem[] }
      if (Array.isArray(parsed.items) && parsed.items.length > 0) return parsed.items
    } catch {
      /* 非 JSON 结果 */
    }
  }
  const args = run.args as { items?: PresentItem[] } | undefined
  if (!Array.isArray(args?.items)) return []
  return args.items.map((item, index) => ({
    ...item,
    id: item.id || `i${index + 1}`,
  }))
}
