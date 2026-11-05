import type { PluginHub } from '../../plugin-hub/hub.js'
import type { AppConfig } from '../../config/index.js'
import type { ShellPolicyInput } from '../shell-policy.js'
import type { TaskRegistry } from '../task-registry.js'

/** Desktop-only ports — never import Nest / agent-service ports. */
export type DesktopToolPorts = {
  config: AppConfig
  workspaceRoot: string
  configDir: string
  shellPolicy: ShellPolicyInput
  plugins: PluginHub
  /** Mutable session title store (JSONL meta / in-memory). */
  session: {
    getId(): string | null
    setTitle(title: string): void
    getTitle(): string
  }
  /** Shell proxy injected into shell::exec env when set. */
  shellProxy: {
    get(): { url: string | null; noProxy: string | null }
    set(value: { url: string | null; noProxy?: string | null }): void
  }
  /** Session-level tool disables (shell::disable/enable). */
  disables: {
    list(): string[]
    disable(names: string[]): void
    enable(names: string[]): void
  }
  /** Dynamic shell::register commands. */
  shellCommands: {
    list(): Array<{ name: string; command: string }>
    register(name: string, command: string): void
  }
  /** Model catalog for llm::list_models (from TUI config). */
  models: {
    list(): Array<{ id: string; modelId: string; provider: string; active: boolean }>
  }
  /**
   * Background tasks. Absent in a host that has none, and then `shell::exec`
   * keeps its old blocking behaviour rather than pretending to detach.
   */
  tasks?: TaskRegistry
}
