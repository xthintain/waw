import type { PluginHub } from '../../plugin-hub/hub.js'
import type { AppConfig } from '../../config/index.js'
import type { ShellPolicyInput } from '../shell-policy.js'
import type { TaskRegistry } from '../task-registry.js'
import type { ReportService } from '../../report/service.js'
import type { SuggestService } from '../../suggest/service.js'

/**
 * The netdisk half of `bdy-core`, as the `bdy::*` tools need it.
 *
 * Declared HERE, in the agent layer, and implemented by the host: the kernel may
 * not import `host/`, and the child process's lifetime belongs to whoever also
 * shuts it down. One child per host serves the tools, the timeline and the
 * settings panel, so the port is a view of that child rather than a client that
 * can be created on its own.
 *
 * Absent means "this host has no bdy-core": the tools then say so, which is a
 * different fact from a binary that was not built or a netdisk login that has
 * expired. The tools stay registered either way — a name that disappears from
 * the catalogue teaches the model the capability does not exist.
 */
export interface BdyNetdiskPort {
  /** Is the bdy-core child resolvable (built) on this machine? */
  available(): boolean
  /** Why not, in words the user can act on. */
  unavailableReason(): string
  ls(input: { path?: string; space?: BdySpace }): Promise<BdyNetdiskListing>
  search(input: { key: string; path?: string; space?: BdySpace }): Promise<BdyNetdiskListing>
  mkdir(input: { path: string; parents?: boolean; space?: BdySpace }): Promise<BdyNetdiskMkdir>
  rm(input: { path?: string; paths?: string[]; space?: BdySpace }): Promise<BdyNetdiskRemoved>
  cp(input: BdyNetdiskTransfer): Promise<BdyNetdiskTransferResult>
  mv(input: BdyNetdiskTransfer): Promise<BdyNetdiskTransferResult>
}

/** `cmd` = the app sandbox root, `home` = the whole drive. Resolved by bdy-core. */
export type BdySpace = 'cmd' | 'home'

/** One remote entry, exactly as bdy-core reports it. */
export interface BdyNetdiskEntry {
  path: string
  name: string
  size: number
  isDir: boolean
  /** Unix seconds, when bdy-core reported one. */
  mtime?: number
  md5?: string
}

export interface BdyNetdiskListing {
  path: string
  entries: BdyNetdiskEntry[]
  key?: string
}

export interface BdyNetdiskMkdir {
  created: string
}

export interface BdyNetdiskRemoved {
  deleted: string[]
}

export interface BdyNetdiskTransfer {
  from: string
  to: string
  space?: BdySpace
}

export interface BdyNetdiskTransferResult {
  from: string
  to: string
  opera: 'copy' | 'move'
  destDir: string
  newName: string
}

/**
 * The builtin tool pack's host ports.
 *
 * Used by BOTH hosts — the desktop (agent-desktop / http-host) and the CLI. The
 * "desktop" in the directory name is historical: what varies between hosts is
 * not the pack but which SURFACES exist, and a surface is expressed by the
 * presence of its port (see `report` / `suggest` below) rather than by a mode
 * flag the pack would have to branch on.
 *
 * Never import Nest / agent-service ports here.
 */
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
   * Report blocks for a host with a "汇报" pane.
   *
   * PRESENT ⟺ `ui::report` IS REGISTERED. The terminal has no pane, so a CLI port
   * set omits this and the tool is not registered at all — better than offering a
   * pen with no paper, which the model would call and then have to explain away.
   * When present, the pane's host route reads the same `.waw/reports` files this
   * service writes, so the two ends cannot drift.
   */
  report?: ReportService
  /**
   * Clickable next steps at the end of a turn.
   *
   * PRESENT ⟺ `ui::suggest` IS REGISTERED, on the same rule as `report`: the
   * chips are drawn by a client, and the desktop client persists them for a
   * webview reload through the host snapshot.
   */
  suggest?: SuggestService
  /**
   * Which conversations are archived.
   *
   * A JSONL transcript does not record archival — that is a sidebar decision,
   * kept in the host's `meta.sqlite`. Injected as a plain function so this layer
   * never imports the SQLite cache: a tool that reaches for `node:sqlite` turns
   * every consumer of the tool pack into a database client.
   *
   * Absent means "nothing is archived", which is the truth for a host with no
   * meta cache (the CLI never archives anything).
   */
  archivedSessions?: () => Set<string>
  /**
   * The netdisk commands, when this host owns a bdy-core child.
   *
   * UNLIKE `report` / `suggest`, absence does NOT remove the tools: `bdy::*` is
   * part of the catalogue either way, and a call without a port says the host is
   * not wired. Removing the names would make the tool set depend on whether a Go
   * binary had been built, which is not something the model should have to
   * discover.
   */
  bdy?: BdyNetdiskPort
}
