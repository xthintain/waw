import type { PluginHub } from '../../plugin-hub/hub.js'
import type { AppConfig } from '../../config/index.js'
import type { ShellPolicyInput } from '../shell-policy.js'
import type { TaskRegistry } from '../task-registry.js'
import { localRootFor } from '../session-workspace.js'
import type {
  BdyNetdiskPort,
  DesktopToolPorts,
  HostRestartPort,
  NativeShellJobPort,
  NativeToolPort,
  TreePort,
} from './types.js'
import type { AgentEvent } from '../../feed/events.js'
import { createReportService } from '../../report/service.js'
import { createSuggestService } from '../../suggest/service.js'

export function createDesktopToolPorts(input: {
  config: AppConfig
  plugins: PluginHub
  shellPolicy: ShellPolicyInput
  sessionId?: string | null
  /** Host hook: persist the new title and tell the sidebar. */
  onTitle?: (title: string) => void
  /** Background tasks, when the host runs shell jobs that can outlive a turn. */
  tasks?: TaskRegistry
  /** Live-feed sink for built-in tools; without it report frames go nowhere. */
  onEvent?: (event: AgentEvent, sessionId?: string) => void
  /**
   * Which drawable surfaces this host has. Default: both, the desktop's answer.
   *
   * A surface that is off omits its port, and the registrar then does not
   * register its tool at all — see `DesktopToolPorts.report`.
   */
  surfaces?: { report?: boolean; suggest?: boolean }
  /** The host's bdy-core view, when it has one. See `DesktopToolPorts.bdy`. */
  bdy?: BdyNetdiskPort
  /** The Rust tool runtime, when this host owns a waw-tools child. */
  nativeTools?: NativeToolPort
  /** Native shell jobs for the desktop foreground budget. */
  nativeShell?: NativeShellJobPort
  /** The host's engineering-tree view. See `DesktopToolPorts.tree`. */
  tree?: TreePort
  /** The self-restart control. See `DesktopToolPorts.hostRestart`. */
  hostRestart?: HostRestartPort
  /** Archive lookup from the host's meta cache. See `DesktopToolPorts.archivedSessions`. */
  archivedSessions?: () => Set<string>
  /** Feature-plan template rows contributed by capability modules (e.g. spec). */
  planFeatureSteps?: DesktopToolPorts['planFeatureSteps']
}): DesktopToolPorts {
  const sessionId = input.sessionId ?? null
  let title = '新会话'
  let proxyUrl: string | null = null
  let noProxy: string | null = null
  const disabled = new Set<string>()
  const commands = new Map<string, string>()
  const sink = (event: AgentEvent, sessionId?: string) => input.onEvent?.(event, sessionId)
  const report =
    input.surfaces?.report === false
      ? undefined
      : createReportService(input.config.workspaceRoot, sink)
  const suggest =
    input.surfaces?.suggest === false
      ? undefined
      : createSuggestService(input.config.workspaceRoot, sink)

  return {
    config: input.config,
    workspaceRoot: input.config.workspaceRoot,
    rootFor: (sessionId) => localRootFor(sessionId, input.config.workspaceRoot),
    configDir: input.config.configDir,
    shellPolicy: input.shellPolicy,
    plugins: input.plugins,
    session: {
      getId: () => sessionId,
      setTitle: (t) => {
        title = t
        input.onTitle?.(t)
      },
      getTitle: () => title,
    },
    shellProxy: {
      get: () => ({ url: proxyUrl, noProxy }),
      set: (value) => {
        proxyUrl = value.url && value.url.trim() ? value.url.trim() : null
        noProxy = value.noProxy && value.noProxy.trim() ? value.noProxy.trim() : null
      },
    },
    disables: {
      list: () => [...disabled],
      disable: (names) => {
        for (const n of names) disabled.add(n)
      },
      enable: (names) => {
        if (names.length === 0) disabled.clear()
        else for (const n of names) disabled.delete(n)
      },
    },
    shellCommands: {
      list: () => [...commands.entries()].map(([name, command]) => ({ name, command })),
      register: (name, command) => {
        commands.set(name, command)
      },
    },
    ...(input.tasks ? { tasks: input.tasks } : {}),
    ...(report ? { report } : {}),
    ...(suggest ? { suggest } : {}),
    ...(input.bdy ? { bdy: input.bdy } : {}),
    ...(input.nativeTools ? { nativeTools: input.nativeTools } : {}),
    ...(input.nativeShell ? { nativeShell: input.nativeShell } : {}),
    ...(input.tree ? { tree: input.tree } : {}),
    ...(input.hostRestart ? { hostRestart: input.hostRestart } : {}),
    ...(input.onEvent ? { emit: (event, sessionId) => input.onEvent?.(event, sessionId) } : {}),
    ...(input.archivedSessions ? { archivedSessions: input.archivedSessions } : {}),
    ...(input.planFeatureSteps ? { planFeatureSteps: input.planFeatureSteps } : {}),
    models: {
      list: () => {
        const llm = input.config.llm
        const active = llm.model
        return [
          {
            id: active,
            modelId: active,
            provider: 'tui',
            active: true,
          },
        ]
      },
    },
  }
}
