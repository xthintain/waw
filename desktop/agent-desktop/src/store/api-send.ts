// `send` 动作：解析并分发斜杠命令（插件 / TUI host / web 回落）、`$` 资源、
// 以及普通的 TUI 运行或演示回放。
import { openWorkshop } from '../agent/holographic-ui-store'
import { tuiFetchPluginFiles, tuiFetchPlugins } from '../agent/tui-host-api'
import { findPluginSlash } from '../plugin/registry'
import { stepsForDraft } from '../fixtures'
import { dispatchSlash } from '../slash/dispatch'
import { hostSlashResources } from '../slash/live-resources'
import { parseInvocation } from '../slash/parse'
import { dispatchTuiSlash, TUI_SLASH_COMMANDS } from '../slash/tui-commands'
import { runWorkflowSlashAction } from '../slash/workflow-action'
import { errorNotice, warnNotice } from './local-notice'
import { sessionOwnsRun } from './state'
import { runTuiSlash } from './api-slash'
import type { ApiRuntime } from './api-shared'
import type { DesktopApi } from './api'

export function createSend(runtime: ApiRuntime): DesktopApi['send'] {
  const {
    state,
    dispatch,
    session,
    plugins,
    tuiLiveRef,
    replyLocal,
    replyNotice,
    startTui,
    startDemo,
    startAsideTurn,
  } = runtime

  return (override) => {
    let text = (override ?? session.draft).trim()
    if (!text) return
    const inv = parseInvocation(text)
    // `/btw` opens a temporary conversation of its own, so it runs BESIDE
    // the current turn: the busy guard must not refuse it, and the run must
    // not be queued behind the active one.
    const aside = inv?.prefix === '/' && inv.command.toLowerCase() === 'btw'
    // Another conversation's run must not block this one: the host keys
    // runs by sessionId and runs them concurrently.
    if (!aside && sessionOwnsRun(state, session.id)) return
    const staged = state.attachmentsBySession[session.id] ?? []

    if (inv && inv.prefix === '/') {
      const pluginSlash = findPluginSlash(plugins, inv.command)
      const live = tuiLiveRef.current
      if (pluginSlash && dispatchTuiSlash(inv.command, inv.args, { live }) == null) {
        void Promise.resolve()
          .then(() => pluginSlash.run(inv.args))
          .then((message) => {
            if (typeof message === 'string' && message.trim()) {
              replyLocal(session.id, text, message)
              return
            }
            dispatch({ type: 'draft', sessionId: session.id, draft: '' })
          })
          .catch((err: unknown) => {
            const message = err instanceof Error ? err.message : String(err)
            const title = `/${pluginSlash.name} 失败：${message}`
            replyNotice(session.id, text, errorNotice(title, message))
          })
        return
      }
      const tui = dispatchTuiSlash(inv.command, inv.args, { live })
      if (tui && runTuiSlash(runtime, text, inv, tui, staged)) return

      // TUI host 只接 TUI_SLASH_COMMANDS；勿把 web 斜杠展开成 cmd::*/workflow 等未接线工具提示
      if (tuiLiveRef.current) {
        replyLocal(
          session.id,
          text,
          `「/${inv.command}」在桌面 TUI 运行时未接线。\n` +
            TUI_SLASH_COMMANDS.map((c) => `/${c.name} — ${c.description}`).join('\n'),
        )
        return
      }

      const result = dispatchSlash(inv, { sessionId: session.id })
      if (result.kind === 'error') {
        replyNotice(session.id, text, errorNotice(result.message))
        return
      }
      if (result.kind === 'expand' || result.kind === 'btw') {
        text = result.kind === 'expand' ? result.prompt : result.expanded
      } else if (result.kind === 'passthrough') {
        text = result.text
      } else if (result.kind === 'workflow') {
        // Demo mode has no host run, but the workflow routes are independent
        // of the conversation — a connected host can still answer them.
        void runWorkflowSlashAction(result.action, { sessionId: session.id })
          .then((message) => replyLocal(session.id, text, message))
          .catch((err: unknown) => {
            const message = err instanceof Error ? err.message : String(err)
            const title = `/workflow 失败：${message}`
            replyNotice(session.id, text, errorNotice(title, message))
          })
        return
      } else if (result.kind === 'open_panel') {
        openWorkshop('capabilities', {
          capabilitiesTab:
            result.panel === 'workflows'
              ? 'workflows'
              : result.tab === 'skill'
                ? 'skills'
                : 'plugins',
        })
        return
      } else if (result.kind === 'goal_control' || result.kind === 'plan_control') {
        const message =
          '该 web 斜杠命令依赖 gateway；桌面运行时走 TUI host，请用 /help 查看可用命令。'
        replyNotice(session.id, text, warnNotice(message, message, '依赖 gateway'))
        return
      }
    }

    // `$` resources belong to the HOST, not to this shell: ask it for the
    // roster before dispatching, or every `$name` answers "当前 Hub 无已安装
    // 资源" while the host has books and plugins installed.
    if (inv && inv.prefix === '$' && tuiLiveRef.current) {
      const echo = inv.raw.trim() || text
      dispatch({ type: 'draft', sessionId: session.id, draft: '' })
      void Promise.all([tuiFetchPlugins(), tuiFetchPluginFiles()])
        .then(([servers, files]) => {
          const result = dispatchSlash(inv, {
            sessionId: session.id,
            resources: hostSlashResources(servers, files),
          })
          if (result.kind === 'expand') {
            startTui(session.id, result.prompt, staged, echo)
            return
          }
          if (result.kind === 'btw') {
            // Same temporary-conversation rule as `/btw` itself.
            startAsideTurn(session.id, result.expanded, echo, inv.args)
            return
          }
          if (result.kind === 'open_panel') {
            openWorkshop('capabilities', {
              capabilitiesTab:
                result.panel === 'workflows'
                  ? 'workflows'
                  : result.tab === 'skill'
                    ? 'skills'
                    : 'plugins',
            })
            return
          }
          if (result.kind === 'error') {
            replyNotice(session.id, text, errorNotice(result.message))
            return
          }
          replyLocal(session.id, text, '该 $ 资源暂未接线')
        })
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err)
          const title = `$ 命令失败：${message}`
          replyNotice(session.id, text, errorNotice(title, message))
        })
      return
    }

    if (tuiLiveRef.current) startTui(session.id, text, staged)
    else startDemo(session.id, stepsForDraft(text))
  }
}
