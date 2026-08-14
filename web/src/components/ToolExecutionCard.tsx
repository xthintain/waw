// 单次工具执行卡片：状态、参数、结果可折叠。
import { useState, type ReactNode } from 'react'
import type { CallToolResult } from '@waw/shared-types'
import {
  extractActionDescription,
  extractShellCommand,
  formatDurationMs,
  formatJson,
  isJsonDebrisLine,
  parseToolResultJson,
  resultPreviewText,
  toolCategory,
  truncateCommandPreview,
  type ToolRun,
} from '../lib/tool-run'
import { AccordionChevron } from './ui/chrome'

const CATEGORY_STYLE: Record<
  ReturnType<typeof toolCategory>,
  { icon: string; bar: string; badge: string }
> = {
  install: {
    icon: '📦',
    bar: 'border-rose-200 bg-rose-50/80',
    badge: 'bg-rose-100 text-rose-800',
  },
  shell: {
    icon: '💻',
    bar: 'border-stone-300 bg-stone-50/90',
    badge: 'bg-stone-200 text-stone-800',
  },
  browser: {
    icon: '🌐',
    bar: 'border-orange-200 bg-orange-50/80',
    badge: 'bg-orange-100 text-orange-800',
  },
  network: {
    icon: '🔗',
    bar: 'border-amber-200 bg-amber-50/80',
    badge: 'bg-amber-100 text-amber-800',
  },
  default: { icon: '🔧', bar: 'border-gray-200 bg-gray-50/90', badge: 'bg-gray-200 text-gray-700' },
}

export function ToolExecutionCard({ run }: { run: ToolRun }) {
  const cat = toolCategory(run.tool)
  const style = CATEGORY_STYLE[cat]
  const expanded = useExpanded(run)
  const duration = formatDurationMs(run.startedAt, run.finishedAt)
  const actionDesc = extractActionDescription(run.args)
  const shellCmdFull = run.tool === 'shell_exec' ? extractShellCommand(run.args) : null
  const shellCmd = shellCmdFull ? truncateCommandPreview(shellCmdFull) : null
  const resultPreview =
    !expanded.open && run.result && run.status !== 'running'
      ? resultPreviewText(run.tool, run.result)
      : null
  // 折叠行优先结果摘要；否则展示 shell 命令（过长已省略）
  const preview = resultPreview ?? (!expanded.open ? shellCmd : null)
  const previewTitle =
    resultPreview == null && shellCmdFull && shellCmd !== shellCmdFull ? shellCmdFull : undefined

  return (
    <div
      className={`w-fit max-w-full overflow-hidden rounded-xl border text-left shadow-[var(--shadow-field)] ${style.bar}`}
    >
      <button
        type="button"
        className="ui-accordion-trigger !items-start flex-wrap px-3 py-2.5 text-sm"
        onClick={() => expanded.toggle()}
        aria-expanded={expanded.open}
      >
        <span aria-hidden className="shrink-0 leading-5">
          {style.icon}
        </span>
        {actionDesc ? (
          <ActionDescription text={actionDesc} running={run.status === 'running'} />
        ) : (
          <code className="break-all text-xs text-gray-600">{run.tool}</code>
        )}
        {actionDesc && <code className="shrink-0 break-all text-xs text-gray-400">{run.tool}</code>}
        {preview && (
          <span
            className="min-w-0 max-w-[min(100%,28rem)] flex-1 basis-[8rem] truncate font-mono text-xs text-gray-500"
            title={previewTitle ?? preview}
          >
            {preview}
          </span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-2 self-center">
          <StatusBadge status={run.status} />
          <span className="text-xs text-gray-400">{duration}</span>
          <AccordionChevron expanded={expanded.open} className="text-gray-400" />
        </span>
      </button>

      {expanded.open && (
        <div className="space-y-2 border-t border-black/5 px-3 py-2">
          <CollapsibleBlock
            key={`${run.callId}-args-${run.status}`}
            title="参数"
            defaultOpen={run.status === 'running'}
          >
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded bg-white/70 p-2 font-mono text-xs text-gray-800">
              {formatJson(run.args)}
            </pre>
          </CollapsibleBlock>
          {run.status !== 'running' && run.result && (
            <CollapsibleBlock
              key={`${run.callId}-result-${run.status}`}
              title="结果"
              defaultOpen={run.status === 'error'}
            >
              <ToolResultBody result={run.result} tool={run.tool} />
            </CollapsibleBlock>
          )}
          {run.status === 'running' && (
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
      className={`max-w-full whitespace-normal break-words rounded px-1.5 py-0.5 text-xs font-medium leading-5 text-gray-800 bg-white/60 ${
        running ? 'tool-desc-breathe' : 'tool-desc-settled'
      }`}
    >
      {text}
    </span>
  )
}

function useExpanded(run: ToolRun): { open: boolean; toggle: () => void } {
  const [manual, setManual] = useState<boolean | null>(null)
  const derived = run.status === 'running' || run.status === 'error'
  const open = manual ?? derived
  return { open, toggle: () => setManual(!open) }
}

function StatusBadge({ status }: { status: ToolRun['status'] }) {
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

function CollapsibleBlock({
  title,
  children,
  defaultOpen = true,
}: {
  title: string
  children: ReactNode
  defaultOpen?: boolean
}) {
  const [open, setOpen] = useState(defaultOpen)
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
  const parsed =
    (tool === 'shell_exec' || tool === 'browser_use') && text ? parseToolResultJson(text) : null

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

  if (tool === 'install_plugin' && text) {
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

export function ToolExecutionList({ runs, compact }: { runs: ToolRun[]; compact?: boolean }) {
  if (runs.length === 0) return null
  return (
    <div className={`mb-2 ${compact ? 'space-y-1.5' : 'space-y-2'}`}>
      {!compact && runs.length > 0 && (
        <div className="text-xs font-medium text-gray-500">工具执行 · {runs.length}</div>
      )}
      {runs.map((run) => (
        <ToolExecutionCard key={run.callId} run={run} />
      ))}
    </div>
  )
}
