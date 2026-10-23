import type { PluginHub } from '../../plugin-hub/hub.js'
import type { AppConfig } from '../../config/index.js'
import type { ShellPolicyInput } from '../shell-policy.js'
import type { Scheduler } from '../scheduler.js'
import type { DesktopToolPorts, SubagentPort } from './types.js'

export function createDesktopToolPorts(input: {
  config: AppConfig
  plugins: PluginHub
  shellPolicy: ShellPolicyInput
  sessionId?: string | null
  scheduler: Scheduler
  subagent: SubagentPort
}): DesktopToolPorts {
  const sessionId = input.sessionId ?? null
  let title = '新会话'
  let proxyUrl: string | null = null
  let noProxy: string | null = null
  const disabled = new Set<string>()
  const commands = new Map<string, string>()

  return {
    config: input.config,
    workspaceRoot: input.config.workspaceRoot,
    configDir: input.config.configDir,
    shellPolicy: input.shellPolicy,
    plugins: input.plugins,
    session: {
      getId: () => sessionId,
      setTitle: (t) => {
        title = t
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
    scheduler: input.scheduler,
    subagent: input.subagent,
  }
}
