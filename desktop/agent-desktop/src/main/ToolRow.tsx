import { useState, useSyncExternalStore } from 'react'
import type { ToolHookReport } from '@waw/shared-types'
import { getTasksVersion, subscribeTasks, taskById } from '../agent/task-store'
import { openTaskPanel } from '../agent/task-panel-store'
import { TASK_STATUS_LABEL, taskTone } from '../lib/task-format'
import { toolLabel } from '../fixtures'
import { UiSlot } from '../plugin/UiSlot'
import type { ToolCard } from '../types'
import { CollapseTail } from './CollapseTail'
import { formatDuration } from './RunStatus'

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

/**
 * 两拍卡：一次工具动作有「想」和「调」两拍。
 *
 * 折叠时只显示当前那一拍（调用动手做了什么，或有思考时切成「想」的那一拍），
 * 最多两行；展开时两拍沿一条竖轨排开，点和线就是这次动作的时间线。默认停在
 * 调用：卡片先回答「做了什么」，想转到「为什么」是一次点击的事。
 */
export function ToolRow({ tool }: { tool: ToolCard }) {
  // A detached call keeps updating after the turn ended: the card follows the
  // task store rather than the result it returned when the budget expired.
  useSyncExternalStore(subscribeTasks, getTasksVersion, getTasksVersion)
  const task = tool.taskId ? taskById(tool.taskId) : undefined
  const [open, setOpen] = useState(false)
  const [face, setFace] = useState<Beat>('tool')
  const [argsOpen, setArgsOpen] = useState(false)
  const [hooksOpen, setHooksOpen] = useState(false)
  const running = tool.status === 'running'
  const failed = tool.status === 'error'
  const done = tool.status === 'done' || failed
  const { summary, command } = cardCopy(tool)
  const displayName = toolLabel(tool.name)
  const hooks = tool.hooks ?? []
  const hookDetails = hooks.filter((h) => h.detail)
  const reasoning = (tool.thinking ?? '').trim()

  const state = running ? '调用中' : failed ? '失败' : '完成'
  const tone = running ? 'run' : failed ? 'err' : 'ok'
  const spent =
    done && typeof tool.durationMs === 'number' && tool.durationMs >= 100
      ? formatDuration(tool.durationMs)
      : ''
  const thinkLabel = `思考${tool.thinkingMs !== undefined ? ` · ${formatDuration(tool.thinkingMs)}` : ''}`

  return (
    <UiSlot id="tool.row">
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
          {task ? (
            <button
              type="button"
              className="bgt-chip"
              data-tone={taskTone(task.status)}
              title="打开后台任务面板"
              onClick={() => openTaskPanel(task.id)}
            >
              <i className="bgt-dot" data-tone={taskTone(task.status)} aria-hidden="true" />
              后台任务 · {TASK_STATUS_LABEL[task.status]}
            </button>
          ) : null}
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
                {open && done ? <pre className="b-out">{tool.result || '—'}</pre> : null}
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
              <div className="tool-block">
                <button
                  type="button"
                  className="tool-block-toggle"
                  aria-expanded={argsOpen}
                  onClick={() => setArgsOpen((v) => !v)}
                >
                  <span data-open={argsOpen ? '1' : '0'}>▸</span>
                  参数
                </button>
                {argsOpen ? <pre className="tool-pre">{tool.args || '—'}</pre> : null}
              </div>
              {hookDetails.length > 0 ? (
                <div className="tool-block">
                  <button
                    type="button"
                    className="tool-block-toggle"
                    aria-expanded={hooksOpen}
                    onClick={() => setHooksOpen((v) => !v)}
                  >
                    <span data-open={hooksOpen ? '1' : '0'}>▸</span>
                    Hook 详情
                  </button>
                  {hooksOpen ? (
                    <pre className="tool-pre">{hookDetails.map((h) => h.detail).join('\n\n')}</pre>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        {hooks.length > 0 ? (
          <div className="tool-hooks">
            {hooks.map((hook) => (
              <HookChip key={hook.pluginId} report={hook} />
            ))}
          </div>
        ) : null}

        {open ? <CollapseTail onClick={() => setOpen(false)} /> : null}
      </div>
    </UiSlot>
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
