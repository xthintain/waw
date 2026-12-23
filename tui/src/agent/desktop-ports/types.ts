import type { PluginHub } from '../../plugin-hub/hub.js'
import type { AppConfig } from '../../config/index.js'
import type { ShellPolicyInput } from '../shell-policy.js'
import type { TaskRegistry } from '../task-registry.js'
import type { ReportService } from '../../report/service.js'
import type { SuggestService } from '../../suggest/service.js'
import type { AgentEvent } from '../../feed/events.js'
import type { ShellJob, SpawnShellJobOptions } from '../run-shell.js'
import type { CallToolResult } from '../types.js'

/**
 * The Rust tool runtime (`native/waw-tools`), when this host owns a child.
 *
 * The port is deliberately narrow: it executes a name the TS registry already
 * knows and returns the same `CallToolResult` shape a TS handler would. It does
 * NOT own definitions, approvals, path policy or the tool surface — those stay
 * in the agent layer, so a missing binary can never make a tool name vanish or
 * change what the model is told.
 *
 * Absent means "this host did not wire the Rust runtime"; the TS handlers stay
 * in charge and the feature flag is a no-op.
 */
export interface NativeToolPort {
  available(): boolean
  unavailableReason(): string
  /** Some tools depend on a platform quirk the sidecar has not implemented. */
  supports?(name: string): boolean
  call(
    name: string,
    args: Record<string, unknown>,
    opts: {
      workspaceRoot: string
      sessionId?: string | null
      host?: Record<string, unknown>
      signal?: AbortSignal
      timeoutMs?: number
    },
  ): Promise<CallToolResult>
}

/**
 * A shell job owned by the Rust sidecar. The port is deliberately only a
 * process/job primitive: approval, cwd resolution, foreground budget and task
 * adoption stay in `shell::exec` and `execShellWithBudget`.
 */
export interface NativeShellJobPort {
  available(): boolean
  spawn(options: SpawnShellJobOptions): ShellJob
}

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

/**
 * The engineering-tree half of `bdy-core`, for the `cmd::tree::*` tools.
 *
 * Present only in a host that owns a bdy-core child AND can resolve a local
 * project root. Unlike `bdy` (netdisk, always advertised), the tree pack is
 * offered per conversation: the host answers `isNodeTree(root)` and the
 * composition advertises the pack only where a `.bdynd` exists.
 */
export interface TreePort {
  available(): boolean
  unavailableReason(): string
  /** Does this local root carry a `.bdynd` project (node-tree project)? */
  isNodeTree(root: string): boolean
  list(root: string): Promise<TreePortNode[]>
  status(root: string): Promise<TreePortStatus>
  manifest(root: string, commitId: string): Promise<TreePortManifest>
  diff(root: string, from: string, to: string): Promise<TreePortDiff>
  file(root: string, commitId: string, path: string, maxBytes?: number): Promise<TreePortFile>
  snapshot(input: TreePortSnapshotInput): Promise<TreePortSnapshot>
  increment(root: string, commitId: string, ref?: string): Promise<TreePortIncrement>
  /** `sessionId` is the caller: a live run of another conversation blocks it. */
  checkout(root: string, commitId: string, sessionId?: string): Promise<TreePortCheckout>
  mergePlan(root: string, ours: string, theirs: string): Promise<TreePortMergePlan>
  mergeApply(input: TreePortMergeInput): Promise<TreePortMergeResult>
}

export interface TreePortNode {
  id: string
  parentId?: string
  mergeSources?: string[]
  branch: string
  seq: number
  message: string
  timeMs: number
  kind: 'native' | 'git'
  gitSha?: string
  manifestOid?: string
}

export interface TreePortStatus {
  head: string
  branch: string
  nodes: number
  nativeNodes: number
  branches: Array<{ branch: string; nodes: number; tip: string }>
}

export interface TreePortManifest {
  commitId: string
  message?: string
  manifestOid: string
  files: Array<{ path: string; oid: string; sha256: string; size: number; mode?: number }>
  totalBytes: number
}

export interface TreePortDiffFile {
  path: string
  status: 'added' | 'modified' | 'deleted'
  additions?: number
  deletions?: number
  fromOid?: string
  toOid?: string
}

export interface TreePortDiff {
  from: string
  to: string
  files: TreePortDiffFile[]
  additions: number
  deletions: number
  added: number
  modified: number
  deleted: number
}

export interface TreePortFile {
  commitId: string
  path: string
  oid: string
  size: number
  binary?: boolean
  truncated?: boolean
  text?: string
}

export interface TreePortSnapshotInput {
  root: string
  sessionId: string
  message: string
  parentId?: string
}

export interface TreePortSnapshot {
  commitId: string
  parentId?: string
  seq: number
  branch: string
  message: string
  forked?: boolean
  sessionId: string
  sync?: { state: string; pending: number; message?: string }
}

export interface TreePortIncrement {
  imported: number
  nodes: TreePortNode[]
  branch: string
  head?: string
}

export interface TreePortCheckout {
  commitId: string
  kind?: string
  worktreePath?: string
  conversation?: unknown
}

export interface TreePortMergeFile {
  path: string
  status: 'added' | 'modified' | 'deleted' | 'conflict'
  ours?: string
  theirs?: string
  conflict?: 'content' | 'binary' | 'delete_modify'
  additions?: number
  deletions?: number
}

export interface TreePortMergePlan {
  ours: string
  theirs: string
  baseId?: string
  relation: 'same' | 'fast_forward' | 'contained' | 'diverged' | 'unrelated'
  files: TreePortMergeFile[]
  conflicts: number
  additions: number
  deletions: number
}

export interface TreePortMergeInput {
  root: string
  sessionId: string
  ours: string
  theirs: string
  message?: string
  conflictPolicy?: 'abort' | 'markers'
}

export interface TreePortMergeResult {
  applied: boolean
  commitId?: string
  parentId?: string
  branch?: string
  seq?: number
  message?: string
  relation: TreePortMergePlan['relation']
  conflicts: number
  conflictPaths?: string[]
  filesChanged: number
  markers?: boolean
  sync?: { state: string; pending: number; message?: string }
}

/**
 * Restart the host process and the plugin system it owns.
 *
 * PRESENT ONLY IN A HOST THAT CAN REPLACE ITSELF. A successful call does not
 * resolve: the process is going away, and the replacement host wakes the
 * conversation with the restart report (see `Feed.wakeAfterRestart`). A refusal
 * resolves with the reason, so the model can tell the user what blocked it.
 */
export interface HostRestartPort {
  restart(input: {
    /** The conversation to wake once the replacement host is listening. */
    sessionId: string
    requestId: string
    /** Why the model asked; carried into the wake report. */
    reason?: string
  }): Promise<{ ok: false; reason: string }>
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
  /** The Rust tool runtime, when this host owns a waw-tools child. */
  nativeTools?: NativeToolPort
  /** Native shell jobs for the desktop foreground budget. */
  nativeShell?: NativeShellJobPort
  /**
   * The engineering-tree tools, when this host owns a bdy-core child.
   *
   * Absent means the pack is not registered at all: these tools act on a
   * project timeline, and a host without one would only be able to say so.
   */
  tree?: TreePort
  /**
   * The self-restart control, when this host can be replaced by a new process.
   *
   * Absent means `host::restart` is not registered at all: the terminal and the
   * stdio host have no detached supervisor to bring them back.
   */
  hostRestart?: HostRestartPort
  /**
   * Publish an event on the host's live feed. Built-in tools have no host, so
   * the feed's owner injects this; the tree pack uses it to tell the UI that a
   * tool changed a project timeline.
   */
  emit?: (event: AgentEvent, sessionId?: string) => void
  /**
   * Feature-plan template rows contributed by an optional capability module
   * (such as `spec`) for the calling session, or `null` for the plain template.
   * Mirrors `PlanServiceOptions.featureSteps` so the native `cmd::plan::create`
   * path builds the exact same template as the TS service.
   */
  planFeatureSteps?: (sessionId?: string) => ReadonlyArray<{
    scaffoldStep: string
    title: string
    stage: 'locate' | 'implement' | 'verify'
  }> | null
}
