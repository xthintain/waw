import { useState, useSyncExternalStore } from 'react'
import type { ToolHookReport } from '@waw/shared-types'
import { getTasksVersion, subscribeTasks, taskById } from '../agent/task-store'
import { openTaskPanel } from '../agent/task-panel-store'
import { TASK_STATUS_LABEL, taskTone } from '../lib/task-format'
import { toolLabel } from '../fixtures'
import type { TuiTaskStatus } from '../agent/tui-types'
import { useAppSettings } from '../settings/app-settings'
import { UiSlot } from '../plugin/UiSlot'
import type { ToolCard } from '../types'
import { formatDuration } from './RunStatus'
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

type Beat = 'think' | 'tool'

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
  const { summary, command } = cardCopy(tool)
  const displayName = toolLabel(tool.name)
  const reasoning = (tool.thinking ?? '').trim()
  const state = running ? '调用中' : failed ? '失败' : '完成'
  const tone = running ? 'run' : failed ? 'err' : 'ok'
  const spent =
    done && typeof tool.durationMs === 'number' && tool.durationMs >= 100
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
    reasoning,
    state,
    tone,
    spent,
  }
}

/**
 * 工具卡按偏好渲染：两拍卡（默认）/ 网页版单行 / 极简单行。
 *
 * 三者的状态、文案与结果来源完全一致（`useCardFacts`），只有排版与展开
 * 方式不同——切换样式不该改变任何事实。
 */
export function ToolRow({ tool }: { tool: ToolCard }) {
  const [settings] = useAppSettings()
  const style = settings.toolCardStyle
  return (
    <UiSlot id="tool.row">
      {style === 'web' ? (
        <WebCard tool={tool} />
      ) : style === 'line' ? (
        <LineCard tool={tool} />
      ) : (
        <BeatsCard tool={tool} />
      )}
    </UiSlot>
  )
}

/**
 * 两拍卡：一次工具动作有「想」和「调」两拍。
 *
 * 折叠时只显示当前那一拍（调用动手做了什么，或有思考时切成「想」的那一拍），
 * 最多两行；展开时两拍沿一条竖轨排开，点和线就是这次动作的时间线。默认停在
 * 调用：卡片先回答「做了什么」，想转到「为什么」是一次点击的事。
 */
function BeatsCard({ tool }: { tool: ToolCard }) {
  const facts = useCardFacts(tool)
  const [open, setOpen] = useState(false)
  const [face, setFace] = useState<Beat>('tool')
  const {
    task,
    running,
    failed,
    done,
    summary,
    command,
    displayName,
    reasoning,
    state,
    tone,
    spent,
  } = facts
  const hooks = tool.hooks ?? []
  const hookDetails = hooks.filter((h) => h.detail)
  const thinkLabel = `思考${tool.thinkingMs !== undefined ? ` · ${formatDuration(tool.thinkingMs)}` : ''}`

  return (
    <div className={`tool-card card-b${open ? ' is-open' : ''}`} data-face={face}>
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
        {/* 展开时两拍都在，开关就只对折叠态有意义 */}
        {reasoning && !open ? (
          <div className="b-switch" role="group" aria-label="显示哪一拍">
            <button
              type="button"
              aria-pressed={face === 'think'}
              className={face === 'think' ? 'on' : undefined}
              onClick={() => setFace('think')}
            >
              思考
            </button>
            <button
              type="button"
              aria-pressed={face === 'tool'}
              className={face === 'tool' ? 'on' : undefined}
              onClick={() => setFace('tool')}
            >
              调用
            </button>
          </div>
        ) : null}
      </div>

      <div className="b-body">
        {reasoning ? (
          <div
            className="b-stop"
            data-stop="think"
            data-on={face === 'think' ? '1' : '0'}
            data-tone="think"
          >
            <span className="b-dot" aria-hidden />
            <div className="b-stop-main">
              <div className="b-stop-label">{thinkLabel}</div>
              <div className="b-think">{reasoning}</div>
            </div>
          </div>
        ) : null}

        <div
          className="b-stop"
          data-stop="tool"
          data-on={face === 'tool' ? '1' : '0'}
          data-tone={tone}
        >
          <span className="b-dot" aria-hidden />
          <div className="b-stop-main">
            <div className="b-stop-label">
              {running ? '调用中' : failed ? '调用 · 失败' : '调用 · 完成'}
            </div>
            <div className="b-call">
              <div className="b-desc">{summary || command || displayName}</div>
              {command ? <div className="b-target">{command}</div> : null}
              {open && done ? <ToolResultView tool={tool} variant="beats" /> : null}
              {open && running ? (
                <p className="tool-running-hint">
                  <i className="tool-spin" aria-hidden /> 执行中…
                </p>
              ) : null}
            </div>
          </div>
        </div>

        {open ? (
          <div className="b-detail">
            <ArgsBlock args={tool.args} />
            <HooksDetailBlock hooks={hookDetails} />
          </div>
        ) : null}
      </div>

      {hooks.length > 0 ? <HookChips hooks={hooks} /> : null}
    </div>
  )
}

/**
 * 网页版：和 web agent 的 `ToolExecutionCard` 同一语义——一行头（描述为主，
 * 工具名次之，右侧状态与耗时），点开看参数、思考与结果。没有「哪一拍」的
 * 切换：思考是展开内容的一部分，不是另一种展示状态。
 */
function WebCard({ tool }: { tool: ToolCard }) {
  const facts = useCardFacts(tool)
  const [open, setOpen] = useState(false)
  const { task, running, failed, summary, command, displayName, reasoning, state, tone, spent } =
    facts
  const hooks = tool.hooks ?? []
  const hookDetails = hooks.filter((h) => h.detail)

  return (
    <div className="tool-card card-web" data-tone={tone}>
      {/* The task chip is a button of its own: nesting it inside the toggle
          (as this used to) made a click on it toggle the card as well, and
          interactive content inside a button is invalid markup. */}
      <div className="tw-head">
        <button
          type="button"
          className="tw-head-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <span className="tw-dot" data-tone={tone} aria-hidden />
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
          {reasoning ? (
            <div className="tool-think">
              <div className="tool-think-label">
                思考
                {tool.thinkingMs !== undefined ? ` · ${formatDuration(tool.thinkingMs)}` : ''}
              </div>
              <div className="tool-think-text">{reasoning}</div>
            </div>
          ) : null}
          {command ? <p className="tw-target">{command}</p> : null}
          <ArgsBlock args={tool.args} />
          <HooksDetailBlock hooks={hookDetails} />
          {running ? (
            <p className="tool-running-hint">
              <i className="tool-spin" aria-hidden /> 执行中…
            </p>
          ) : (
            <div className="tool-block">
              <div className="tool-block-label">结果</div>
              <ToolResultView tool={tool} variant="plain" />
            </div>
          )}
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
  const { running, summary, command, displayName, state, tone, spent } = facts
  const hooks = tool.hooks ?? []

  return (
    <div className="tool-card card-line" data-tone={tone}>
      <button
        type="button"
        className="tl-head"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <i className="tl-dot" data-tone={tone} aria-hidden />
        <code className="tl-name">{displayName}</code>
        <span className="tl-desc">{summary || command || state}</span>
        {spent ? <span className="tl-time">{spent}</span> : null}
      </button>
      {open ? (
        <div className="tl-body">
          {command ? <p className="tw-target">{command}</p> : null}
          <ArgsBlock args={tool.args} />
          {running ? (
            <p className="tool-running-hint">
              <i className="tool-spin" aria-hidden /> 执行中…
            </p>
          ) : (
            <ToolResultView tool={tool} variant="plain" />
          )}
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

/** 参数块：默认收起。三种卡共用，展开行为与文案一致。 */
function ArgsBlock({ args }: { args: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="tool-block">
      <button
        type="button"
        className="tool-block-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span data-open={open ? '1' : '0'}>▸</span>
        参数
      </button>
      {open ? <pre className="tool-pre">{args || '—'}</pre> : null}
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
