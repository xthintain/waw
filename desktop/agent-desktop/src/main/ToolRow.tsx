import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { ToolHookReport } from '@waw/shared-types'
import { getTasksVersion, subscribeTasks, taskById } from '../agent/task-store'
import { openTaskPanel } from '../agent/task-panel-store'
import { TASK_STATUS_LABEL, taskTone } from '../lib/task-format'
import { formatToolArgs } from '../lib/tool-args-format'
import type { TuiTaskStatus } from '../agent/tui-types'
import { useAppSettings } from '../settings/app-settings'
import { UiSlot } from '../plugin/UiSlot'
import type { ToolCard } from '../types'
import { formatDuration } from './RunStatus'
import { ThinkingBlock } from './ThinkingBlock'
import { ToolResultView } from './tool-views/ToolResultView'

/** Headline is the model's description. A missing one is an error, never a fixed sentence. */
function cardCopy(tool: ToolCard): { summary: string; command: string } {
  const command = tool.args.trim()
  const raw = tool.description.trim()
  if (tool.status === 'error') {
    return { summary: raw || '缺少 description', command }
  }
  const summary = raw && raw !== tool.name && raw !== command ? raw : ''
  return { summary, command: command && command !== summary ? command : '' }
}

/** Stable no-op subscription for cards that have no background task. */
const NO_TASK_VERSION = 0
const noTaskSubscribe = () => () => {}
const noTaskVersion = () => NO_TASK_VERSION

/** Facts every style of the same call reads the same way. */
function useCardFacts(tool: ToolCard) {
  // A detached call keeps updating after the turn ended: the card follows the
  // task store rather than the result it returned when the budget expired.
  // Only those cards subscribe — otherwise every task frame re-renders every
  // tool card in the transcript for a fact they do not read.
  const hasTask = Boolean(tool.taskId)
  useSyncExternalStore(
    hasTask ? subscribeTasks : noTaskSubscribe,
    hasTask ? getTasksVersion : noTaskVersion,
    hasTask ? getTasksVersion : noTaskVersion,
  )
  const task = tool.taskId ? taskById(tool.taskId) : undefined
  const running = tool.status === 'running'
  const failed = tool.status === 'error'
  const done = tool.status === 'done' || failed
  const persistedStart =
    typeof tool.startedAt === 'number' && Number.isFinite(tool.startedAt) && tool.startedAt > 0
      ? tool.startedAt
      : null
  const runStartRef = useRef<number | null>(null)
  const toolIdRef = useRef(tool.id)
  if (toolIdRef.current !== tool.id) {
    toolIdRef.current = tool.id
    runStartRef.current = null
  }
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!running) {
      runStartRef.current = null
      return
    }
    if (persistedStart === null && runStartRef.current === null) {
      runStartRef.current = Date.now()
    }
    const tick = () => {
      if (document.visibilityState === 'visible') setNow(Date.now())
    }
    const id = window.setInterval(tick, 1000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      window.clearInterval(id)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [running, persistedStart, tool.id])

  const { summary, command } = cardCopy(tool)
  const displayName = tool.name
  const state = running ? '调用中' : failed ? '失败' : '完成'
  const tone = running ? 'run' : failed ? 'err' : 'ok'
  const start = persistedStart ?? runStartRef.current
  const spent = running
    ? `${formatDuration(Math.max(0, now - (start ?? now)))}…`
    : done && typeof tool.durationMs === 'number' && tool.durationMs >= 0
      ? formatDuration(tool.durationMs)
      : ''
  return {
    task,
    running,
    failed,
    done,
    summary,
    command,
    displayName,
    state,
    tone,
    spent,
  }
}

/**
 * 工具卡与思考卡分开渲染：若该工具带有前置思考（`tool.thinking`），
 * 思考作为独立的 `ThinkingBlock` 排在工具卡上方，不再混进工具卡内部。
 */
export function ToolRow({ tool, hideThinking }: { tool: ToolCard; hideThinking?: boolean }) {
  const [settings] = useAppSettings()
  const style = settings.toolCardStyle
  const reasoning = hideThinking ? '' : (tool.thinking ?? '').trim()
  const card =
    style === 'ambient' ? (
      <AmbientCard tool={tool} />
    ) : style === 'web' ? (
      <WebCard tool={tool} />
    ) : style === 'line' ? (
      <LineCard tool={tool} />
    ) : (
      <BeatsCard tool={tool} />
    )

  return (
    <UiSlot id="tool.row">
      {reasoning ? (
        <div className="tool-row-stack">
          <ThinkingBlock
            block={{
              id: `${tool.id}-think`,
              text: reasoning,
              status: 'done',
              startedAt: 0,
              finishedAt: tool.thinkingMs,
            }}
          />
          {card}
        </div>
      ) : (
        card
      )}
    </UiSlot>
  )
}

/**
 * 两拍卡（工具侧）：思考已拆为独立卡片，本卡专注于「调用」的执行与输出。
 */
function BeatsCard({ tool }: { tool: ToolCard }) {
  const facts = useCardFacts(tool)
  const [open, setOpen] = useState(false)
  const { task, running, failed, summary, command, displayName, state, tone, spent } = facts
  const hooks = tool.hooks ?? []
  const hookDetails = hooks.filter((h) => h.detail)

  return (
    <div
      className={`tool-card card-b${tone === 'run' ? ' is-run' : ''}${open ? ' is-open' : ''}`}
      data-face="tool"
      data-tone={tone}
    >
      <div className="b-head">
        <button
          type="button"
          className="b-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <span className="b-caret" data-open={open ? '1' : '0'} aria-hidden>
            ▾
          </span>
          <span className="b-state" data-tone={tone}>
            {state}
          </span>
          <code className="b-name">{displayName}</code>
          {spent ? <span className="b-time">{spent}</span> : null}
        </button>
        {task ? <TaskChip taskId={task.id} status={task.status} /> : null}
      </div>

      <div className="b-body">
        <div className="b-stop" data-stop="tool" data-on="1" data-tone={tone}>
          <span className="b-dot" aria-hidden />
          <div className="b-stop-main">
            <div className="b-stop-label">
              {running ? '调用中' : failed ? '调用 · 失败' : '调用 · 完成'}
            </div>
            <div className="b-call">
              {/* 展开时参数块本身就是「做了什么」：有 summary 才再衬一行描述。 */}
              {summary || !open || !command ? (
                <div className="b-desc">{summary || command || displayName}</div>
              ) : null}
              {open ? (
                <>
                  <ArgsView args={tool.args} />
                  <ResultSection tool={tool} variant="beats" />
                  <HooksDetailBlock hooks={hookDetails} />
                </>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      {hooks.length > 0 ? <HookChips hooks={hooks} /> : null}
    </div>
  )
}

/**
 * 网页版：一行头（描述为主，工具名次之，右侧状态与耗时），点开看执行与输出。
 */
function WebCard({ tool }: { tool: ToolCard }) {
  const facts = useCardFacts(tool)
  const [open, setOpen] = useState(false)
  const { task, failed, summary, command, displayName, state, tone, spent } = facts
  const hooks = tool.hooks ?? []
  const hookDetails = hooks.filter((h) => h.detail)

  return (
    <div className={`tool-card card-web${tone === 'run' ? ' is-run' : ''}`} data-tone={tone}>
      <div className="tw-head">
        <button
          type="button"
          className="tw-head-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <span className="tw-desc">{summary || command || displayName}</span>
          {summary ? <code className="tw-name">{displayName}</code> : null}
          <span className="tw-meta">
            <span className="tw-state" data-tone={tone}>
              {state}
            </span>
            {spent ? <span className="tw-time">{spent}</span> : null}
            <span className="tw-caret" data-open={open ? '1' : '0'} aria-hidden>
              ▾
            </span>
          </span>
        </button>
        {task ? <TaskChip taskId={task.id} status={task.status} /> : null}
      </div>

      {open ? (
        <div className="tw-body">
          <ArgsView args={tool.args} />
          <ResultSection tool={tool} variant="plain" />
          <HooksDetailBlock hooks={hookDetails} />
        </div>
      ) : null}

      {hooks.length > 0 ? <HookChips hooks={hooks} /> : null}
      {failed && !open ? <p className="tw-error-line">{summary || '工具调用失败'}</p> : null}
    </div>
  )
}

/**
 * 极简单行：状态点 + 工具名 + 一行描述 + 耗时，没有卡片外壳。适合把工具
 * 当运行日志看的场景；展开才出现参数与结果。
 */
function LineCard({ tool }: { tool: ToolCard }) {
  const facts = useCardFacts(tool)
  const [open, setOpen] = useState(false)
  const { summary, command, displayName, state, tone, spent } = facts
  const hooks = tool.hooks ?? []

  return (
    <div className={`tool-card card-line${tone === 'run' ? ' is-run' : ''}`} data-tone={tone}>
      <button
        type="button"
        className="tl-head"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <code className="tl-name">{displayName}</code>
        <span className="tl-desc">{summary || command || state}</span>
        {spent ? <span className="tl-time">{spent}</span> : null}
      </button>
      {open ? (
        <div className="tl-body">
          <ArgsView args={tool.args} />
          <ResultSection tool={tool} variant="plain" />
        </div>
      ) : null}
      {hooks.length > 0 ? <HookChips hooks={hooks} /> : null}
    </div>
  )
}

/**
 * 融入态：去方块外框与实底，默认折叠为单行轻量轨迹；展开后仅用淡底缩进块
 * 展示执行与输出，在纯色与壁纸毛玻璃主题下都不打断正文阅读节奏。
 */
function AmbientCard({ tool }: { tool: ToolCard }) {
  const facts = useCardFacts(tool)
  const [open, setOpen] = useState(false)
  const { task, summary, command, displayName, state, tone, spent } = facts
  const hooks = tool.hooks ?? []
  const hookDetails = hooks.filter((h) => h.detail)

  return (
    <div
      className={`tool-card card-ambient${tone === 'run' ? ' is-run' : ''}${open ? ' is-open' : ''}`}
      data-tone={tone}
    >
      <div className="ta-head">
        <button
          type="button"
          className="ta-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <code className="ta-name">{displayName}</code>
          <span className="ta-desc">{summary || command || state}</span>
          <span className="ta-meta">
            {spent ? <span className="ta-time">{spent}</span> : null}
            <span className="ta-caret" data-open={open ? '1' : '0'} aria-hidden>
              ▸
            </span>
          </span>
        </button>
        {task ? <TaskChip taskId={task.id} status={task.status} /> : null}
      </div>
      {open ? (
        <div className="ta-body">
          <ArgsView args={tool.args} />
          <ResultSection tool={tool} variant="plain" />
          <HooksDetailBlock hooks={hookDetails} />
        </div>
      ) : null}
      {hooks.length > 0 ? <HookChips hooks={hooks} /> : null}
    </div>
  )
}

function TaskChip({ taskId, status }: { taskId: string; status: TuiTaskStatus }) {
  return (
    <button
      type="button"
      className="bgt-chip"
      data-tone={taskTone(status)}
      title="打开后台任务面板"
      onClick={() => openTaskPanel(taskId)}
    >
      <i className="bgt-dot" data-tone={taskTone(status)} aria-hidden="true" />
      后台任务 · {TASK_STATUS_LABEL[status]}
    </button>
  )
}

/**
 * 执行块：宿主给的一行 note（命令 / 路径 / 查询），JSON 形态美化后等宽显示。
 * 展开即全部可见，不再有第二层折叠条；空 note 不占位。三种卡共用。
 */
function ArgsView({ args }: { args: string }) {
  const text = useMemo(() => formatToolArgs(args), [args])
  if (!text) return null
  // 美化后的 JSON 保留换行与缩进（横向滚动）；单行命令按宽度折行。
  const json = text.includes('\n')
  return (
    <div className="tool-block">
      <div className="tool-block-label">执行</div>
      <pre className={json ? 'tool-pre tool-json' : 'tool-pre'}>{text}</pre>
    </div>
  )
}

/** 输出块：运行中给过程提示，结束（成功或失败）直接铺开结构化结果。 */
function ResultSection({ tool, variant }: { tool: ToolCard; variant: 'beats' | 'plain' }) {
  return (
    <div className="tool-block tool-result">
      <div className="tool-block-label">输出</div>
      {tool.status === 'running' ? (
        <p className="tool-running-hint">
          <i className="tool-spin" aria-hidden /> 执行中…
        </p>
      ) : (
        <ToolResultView tool={tool} variant={variant} />
      )}
    </div>
  )
}

function HooksDetailBlock({ hooks }: { hooks: ToolHookReport[] }) {
  const [open, setOpen] = useState(false)
  if (hooks.length === 0) return null
  return (
    <div className="tool-block">
      <button
        type="button"
        className="tool-block-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span data-open={open ? '1' : '0'}>▸</span>
        Hook 详情
      </button>
      {open ? <pre className="tool-pre">{hooks.map((h) => h.detail).join('\n\n')}</pre> : null}
    </div>
  )
}

function HookChips({ hooks }: { hooks: ToolHookReport[] }) {
  return (
    <div className="tool-hooks">
      {hooks.map((hook) => (
        <HookChip key={hook.pluginId} report={hook} />
      ))}
    </div>
  )
}

/**
 * One post-tool guard report, aligned with the web agent's `HookStatusChip`.
 *
 * The chip is the report; the injected text (failures only) is already part of
 * the tool output below it, so nothing here is duplicated into the model.
 */
function HookChip({ report }: { report: ToolHookReport }) {
  const label = report.status === 'fail' ? '问题' : report.status === 'skip' ? '跳过' : '通过'
  return (
    <span className={`hook-chip ${report.status}`} title={report.detail ?? report.summary}>
      <span className="hook-chip-name">{report.name}</span>
      <span className="hook-chip-status">{label}</span>
      <span className="hook-chip-summary">{report.summary}</span>
      {report.inject ? <span className="hook-chip-inject">已注入</span> : null}
    </span>
  )
}
