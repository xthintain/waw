// `cmd::subagent` 专属卡：任务数、成功/失败、每个子 agent 的结果摘要。
// 结果不是合法 JSON（例如历史截断）时，调用方仍走通用 ToolExecutionCard。
import { useState } from 'react'
import { formatDurationMs, type ToolRun } from '../../lib/tool-run'
import type { SubagentOutcome, SubagentResultItem } from '../../lib/subagent-result'

const STATUS_LABEL: Record<string, string> = {
  running: '后台运行中',
  done: '后台已完成',
  error: '后台失败',
  not_found: '任务未找到（可能已过期）',
}

export function SubagentCard({
  run,
  outcome,
  streaming = true,
}: {
  run: ToolRun
  outcome: SubagentOutcome
  streaming?: boolean
}) {
  const isRunning = run.status === 'running' && streaming
  const okCount = outcome.results.filter((r) => r.ok).length
  const failCount = outcome.results.length - okCount
  const failed = failCount > 0 || outcome.status === 'error' || Boolean(outcome.error)
  const duration = formatDurationMs(run.startedAt, run.finishedAt)

  return (
    <div className="max-w-full overflow-hidden rounded-xl border border-indigo-200 bg-indigo-50/80 text-left shadow-[var(--shadow-field)]">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-sm">
        <span aria-hidden className="inline-flex h-5 shrink-0 items-center leading-none">
          🤖
        </span>
        <span className="font-medium text-gray-800">子 agent</span>
        <span className="text-xs text-gray-600">{headline(outcome, okCount, failCount)}</span>
        <span className="ml-auto inline-flex shrink-0 items-center gap-2">
          <OutcomeBadge running={isRunning} failed={failed} />
          <span className="inline-flex h-5 items-center text-xs leading-none text-gray-400">
            {duration}
          </span>
        </span>
      </div>

      {outcome.runId ? (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-indigo-200/70 px-3 py-1.5 text-xs text-gray-600">
          <span className="rounded-full bg-white/80 px-2 py-0.5 font-mono">{outcome.runId}</span>
          {outcome.status ? <span>{STATUS_LABEL[outcome.status] ?? outcome.status}</span> : null}
        </div>
      ) : null}

      {outcome.kind === 'submitted' ? (
        <p className="border-t border-indigo-200/70 px-3 py-2 text-xs leading-relaxed text-gray-600">
          任务在后台运行，完成后会自动唤醒本会话续跑；稍后也可让 agent 用
          <code className="mx-1 font-mono">action=status</code>查询结果。
        </p>
      ) : null}

      {outcome.error ? (
        <p className="border-t border-indigo-200/70 px-3 py-2 text-xs text-red-700">
          {outcome.error}
        </p>
      ) : null}

      {outcome.results.length > 0 ? (
        <ul className="space-y-1.5 border-t border-indigo-200/70 px-3 py-2">
          {outcome.results.map((item, index) => (
            <ResultRow key={`${item.id}-${index}`} item={item} index={index} />
          ))}
        </ul>
      ) : outcome.kind !== 'submitted' && !outcome.error ? (
        <p className="border-t border-indigo-200/70 px-3 py-2 text-xs text-gray-500">暂无结果。</p>
      ) : null}
    </div>
  )
}

function headline(outcome: SubagentOutcome, okCount: number, failCount: number): string {
  if (outcome.kind === 'submitted') return `${outcome.count} 个任务已提交`
  if (outcome.kind === 'status') return outcome.runId ? `${outcome.count} 个任务` : ''
  const parts = [`${outcome.count} 个任务`, `${okCount} 成功`]
  if (failCount > 0) parts.push(`${failCount} 失败`)
  return parts.join(' · ')
}

function OutcomeBadge({ running, failed }: { running: boolean; failed: boolean }) {
  if (running) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800">
        <span
          className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-amber-400 border-t-transparent"
          aria-hidden
        />
        运行中
      </span>
    )
  }
  if (failed) {
    return <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs text-red-700">有失败</span>
  }
  return <span className="rounded-full bg-green-100 px-2 py-0.5 text-xs text-green-800">完成</span>
}

function ResultRow({ item, index }: { item: SubagentResultItem; index: number }) {
  const [open, setOpen] = useState(false)
  const body = item.error ?? item.text ?? ''
  // 长文本先折叠，点击查看全文；错误也按同样规则，避免长堆栈撑满气泡。
  const collapsible = body.length > 240 || body.split('\n').length > 5
  return (
    <li className="rounded-lg border border-indigo-200/60 bg-white/80 px-2.5 py-2">
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <span
          className={
            item.ok
              ? 'rounded-full bg-green-100 px-1.5 py-0.5 text-green-800'
              : 'rounded-full bg-red-100 px-1.5 py-0.5 text-red-700'
          }
        >
          {item.ok ? '成功' : '失败'}
        </span>
        <span className="font-mono text-gray-500">{item.id}</span>
        <span className="text-gray-400">#{index + 1}</span>
      </div>
      {body ? (
        <>
          <p
            className={`mt-1 whitespace-pre-wrap break-words text-xs leading-relaxed ${
              item.error ? 'text-red-800' : 'text-gray-800'
            } ${!open && collapsible ? 'max-h-24 overflow-hidden' : ''}`}
          >
            {body}
          </p>
          {collapsible ? (
            <button
              type="button"
              className="mt-1 text-xs text-indigo-700 underline"
              onClick={() => setOpen((v) => !v)}
            >
              {open ? '收起' : '查看全文'}
            </button>
          ) : null}
        </>
      ) : (
        <p className="mt-1 text-xs text-gray-500">(空回复)</p>
      )}
    </li>
  )
}
