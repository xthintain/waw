import type { PluginHub } from '../../plugin-hub/hub.js'
import type { AppConfig } from '../../config/index.js'
import type { ShellPolicyInput } from '../shell-policy.js'
import type { TaskRegistry } from '../task-registry.js'
import type { ReportService } from '../../report/service.js'
import type { SuggestService } from '../../suggest/service.js'

/** Desktop-only ports — never import Nest / agent-service ports. */
export type DesktopToolPorts = {
  config: AppConfig
  /** The process default root: the configured workspace, used by unbound sessions. */
  workspaceRoot: string
  /**
   * The local root ONE conversation's tools act in.
   *
   * A project is bound per conversation, so this is the only correct answer for
   * a tool call; reading `workspaceRoot` directly would hand every conversation
   * the root of whichever project the host happened to start in. A remote
   * conversation's binding names a path on another host and is not returned
   * here — its routing stage redirects the call instead.
   */
  rootFor(sessionId?: string | null): string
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
  /**
   * Report blocks for the desktop pane. Always present in desktop mode: the
   * pane's host route reads the same `.waw/reports` files this service writes,
   * so the two ends cannot drift.
   */
  report: ReportService
  /**
   * Clickable next steps at the end of a turn. Always present in desktop mode:
   * the chips are a desktop surface, and the same service persists them for a
   * webview reload through the host snapshot.
   */
  suggest: SuggestService
}
