/**
 * Mechanism plugins that ship INSIDE this program.
 *
 * WHY THIS EXISTS AT ALL
 *
 * Everything the agent does is either a kernel primitive or a mechanism on top of
 * one: a scheduler that wakes a conversation, a goal that keeps one going, a
 * memory that writes at turn end. Those mechanisms used to be constructed inline
 * by the composition — which made them invisible to `/modules` (nothing owned
 * them), impossible to switch off, and impossible to replace without editing the
 * one file everything else depends on.
 *
 * A bundled plugin is the same SHAPE as a file plugin (a function taking the
 * plugin API and returning its teardown), loaded at the same point in boot. The
 * difference is only where the code comes from: a file plugin is compiled by the
 * user, a bundled one was compiled with the program. It therefore gets one extra
 * argument — `BundledHost` — carrying the two kernel powers a mechanism needs and
 * a third-party plugin must not have: registering a tool that is callable WITHOUT
 * `tool::search`/`tool::load`, and starting a run in a conversation.
 *
 * THE HOST HALF NAMES KERNEL TYPES
 *
 * `plugin/` is otherwise careful not to depend on `agent/` — a plugin compiles
 * against `ToolSpec` and gets the kernel's shape by translation. Bundled plugins
 * are in-tree by definition, so naming `ToolDefinition` here costs nothing and
 * buys fidelity: the tool a mechanism registers is the exact definition the
 * built-in surface would have registered, not a lossy translation of it.
 */
import type { CallToolResult, ToolDefinition, ToolHandler } from '../agent/types.js'
import type { TaskRegistry } from '../agent/task-registry.js'
import type { TuiTaskOrigin } from '@waw/shared-types'
import type { AgentEvent } from '../feed/events.js'
import type { PresentItemWire, PresentRequestWire, PresentSink } from './present-contract.js'
import type { PluginApi } from './api.js'

/**
 * How a mechanism asks for a tool call on someone else's behalf.
 *
 * `signal` is the mechanism run's own cancellation, not the calling turn's: a
 * workflow node keeps working after the tool call that started the run has
 * returned, so the two lifetimes cannot be the same controller.
 */
export interface BundledToolCallOptions {
  signal?: AbortSignal
  /** The conversation the call belongs to (plan/goal/memory scoping). */
  sessionId?: string
  /** Correlates the call in logs and the tool surfaces; `workflow:<runId>` by default. */
  requestId?: string
  /**
   * The user already approved this command through HITL.
   *
   * Needed because a mechanism that re-issues a shell call (the tasks plugin
   * starting a command the gate asked about) runs under the OUTER tool's
   * approval: without the flag the inner call would raise a second prompt for
   * the same command, which reads as a loop.
   */
  bypassShellBlacklist?: boolean
  /** The workflow run this call belongs to, so its tasks stay silent. */
  origin?: TuiTaskOrigin
}

/** The kernel tools a bundled plugin may add. */
export interface BundledToolHost {
  /**
   * Add (or replace) a tool in the kernel registry.
   *
   * Replace rather than throw on a name clash: the composition consolidates
   * overlapping desktop tools with `upsert`, and a mechanism replacing a stub of
   * the same name is the ordinary case here. A plugin whose registration failed
   * gets a reason instead of an exception, so it can report rather than crash the
   * boot.
   */
  register(def: ToolDefinition, handler: ToolHandler): { ok: boolean; reason?: string }
  /** Take the tool back. Idempotent; `true` when something was removed. */
  unregister(name: string): boolean
  /**
   * Invoke a registered tool EXACTLY as the model would.
   *
   * This is the seam a workflow `Tool` node needs and the one the plugin contract
   * was missing: a mechanism that wants to call `shell::exec` (or any MCP tool)
   * must go through the same pipeline the model does — blacklist approval
   * markers, the tool-call chain, the edit ledger — or it would get a bypass the
   * model never had. Returning a result rather than throwing mirrors the kernel
   * executor: a failed tool is data for the mechanism, not a crash of it.
   */
  call(
    name: string,
    args: Record<string, unknown>,
    opts?: BundledToolCallOptions,
  ): Promise<CallToolResult>
}

export interface BundledWakeOptions {
  /** The conversation that receives the wake-up. Absent means the active one. */
  sessionId?: string
}

/**
 * Why a wake-up did or did not start something.
 *
 * Refusals are answers, not exceptions: "that session is not loaded" is the
 * normal outcome of a timer firing after its conversation was closed, and the
 * plugin records it on the job rather than losing it in a stack trace.
 */
export interface BundledWakeResult {
  ok: boolean
  reason?: string
}

/** Start (or queue into) a run. Installed by the feed, which owns the run slot. */
export type BundledWake = (task: string, opts?: BundledWakeOptions) => BundledWakeResult

/**
 * A tool that exists only inside ONE child run.
 *
 * A workflow node may hand a dispatched child a capability the conversation
 * never sees (DynamicAgents injects `agent::dispatch`). It cannot go into the
 * shared registry: registering it there would advertise it to every session and
 * every concurrent run. The host therefore puts it on the child's own surface
 * and executor, where it disappears with the child.
 */
export interface BundledNestedLocalTool {
  definition: ToolDefinition
  handler: (
    args: Record<string, unknown>,
    ctx: { signal: AbortSignal; sessionId?: string },
  ) => Promise<CallToolResult>
}

/** One isolated child run, as `cmd::subagent` asks for it. */
export interface BundledNestedInput {
  prompt: string
  /** 发起它的会话：子代理继承该会话的工作区（远程项目），不能落到默认根。 */
  sessionId?: string
  /** Extra instructions appended to the child's own system prompt. */
  system?: string
  /** A model to run the child on; the host may refuse one it cannot serve. */
  modelId?: string
  maxRounds?: number
  /**
   * The mechanism run that owns this child turn.
   *
   * It reaches every tool call the child makes, so a background shell task is
   * recorded as workflow-owned and never wakes the parent conversation.
   */
  origin?: TuiTaskOrigin
  /**
   * Tool names (exact, or a `prefix*` pattern) this child must not see.
   *
   * Used by AgentDag to keep a workflow unit from starting another workflow,
   * a design run, a scheduler or another subagent.
   */
  denyTools?: string[]
  /**
   * Tools offered to THIS child and nobody else.
   *
   * Added to the child's own surface + executor, so they are invisible to the
   * conversation and to concurrent runs and are gone when the child ends.
   */
  extraTools?: BundledNestedLocalTool[]
}

export interface BundledNestedResult {
  ok: boolean
  text?: string
  error?: string
  /**
   * The child finished but produced no text. Kept as `ok` because a side-effect
   * task may legitimately answer with nothing — but the caller must be able to
   * tell that apart from a child that burned its rounds and never answered.
   */
  empty?: boolean
  /** Tool calls the child executed; 0 with `empty` usually means it stalled. */
  toolCalls?: number
}

/**
 * Run a nested kernel turn that shares no history with its parent.
 *
 * This is a KERNEL power rather than something a mechanism can assemble: the
 * child needs the real tool surface, a fresh executor, and a surface that cannot
 * recurse into the mechanism that dispatched it. Exposing the pieces instead of
 * the act would let a plugin build a child with recursion or without the
 * approval rules — and every future mechanism that dispatches work would copy
 * that assembly.
 */
export type BundledNested = (
  input: BundledNestedInput,
  signal: AbortSignal,
) => Promise<BundledNestedResult>

/**
 * Locations the kernel owns, so a mechanism does not re-derive them.
 *
 * A plugin's own state belongs in `api.store`; these are the PROGRAM's places —
 * the workspace it was started on and the config directory — which a mechanism
 * such as memory or plans must write beside the rest of the session's data.
 * Handing them in keeps a mechanism from reading `process.cwd()` or guessing a
 * path, both of which are how a file ends up somewhere nobody looks.
 */
export interface BundledPaths {
  /**
   * The program's start workspace — deliberately NOT the conversation's project.
   *
   * Plans and goals are session state keyed by session id, not project content:
   * they must survive a conversation moving between projects, be listable in one
   * scan (`sessionStateFrames`), and stay writable even when the bound root is
   * read-only or remote. Anything that acts on project FILES (present previews,
   * attachment paths) reads `ToolContext.workspaceRoot` instead, which is the
   * conversation's own root, resolved per call.
   */
  workspaceRoot: string
  configDir: string
  /**
   * Where the skill books live (`TUI_CONFIG_DIR/skills` by default).
   *
   * A mechanism whose tool carries its method book at call time reads the SAME
   * files `skill::read` serves, so a book the user edited is the one the model
   * gets — not a second copy compiled into the program.
   */
  skillsDir: string
}

/**
 * The program's conversation surface, as a mechanism may use it.
 *
 * A program without a sidebar accepts the rename and shows nothing — the title
 * is still recorded by the sink the host installed, so the same mechanism runs
 * in both modes rather than needing a mode check.
 */
export interface BundledSessionHost {
  /** Rename the conversation in the program's UI. */
  setTitle(title: string): void
}

/**
 * One card in a gallery request.
 *
 * Mirrors web `ui::present` (`services/agent-service/.../present.tool.ts`) so a
 * mechanism written against either runtime asks for the same thing. The shape
 * itself lives in `present-contract.ts` because the feed's `hitl` event carries
 * it too.
 */
export type BundledPresentItem = PresentItemWire

export type BundledPresentRequest = PresentRequestWire

/**
 * Show a request and wait for the human's choice.
 *
 * The returned value becomes the tool result verbatim — the gallery's answer is
 * data for the model, not a UI concern the mechanism should reinterpret.
 *
 * ABSENT means the program has no gallery surface. A mechanism must then degrade
 * honestly (say so) rather than pretend the user saw something, which is why this
 * is a capability on the host instead of a kernel event.
 */
export type BundledPresent = PresentSink

/**
 * Report a mechanism-owned state change on the program's event stream.
 *
 * Goal/plan state lives in the mechanism; the event contract carries it so a
 * client can render the change without polling files. `sessionId` scopes the
 * event to the conversation that changed — a run in another conversation may be
 * streaming at the same time, so "the active session" is not good enough.
 *
 * Before the feed exists (the composition is built first) this is a no-op: there
 * is no subscriber yet, and nothing a mechanism does during boot changes user
 * state.
 */
export type BundledEmit = (event: AgentEvent, sessionId?: string) => void

/** What an in-tree mechanism is allowed to touch beyond the plugin API. */
export interface BundledHost {
  tools: BundledToolHost
  /** The program's directories. */
  paths: BundledPaths
  /** The program's conversation surface (title today). */
  session: BundledSessionHost
  /**
   * `cli` is a terminal; `desktop` is hosted by a GUI shell.
   *
   * A mechanism whose surface only exists in one of them (the gallery) asks
   * rather than offering a tool that could never work.
   */
  mode: 'cli' | 'desktop'
  /** The program's gallery surface, when it has one. See `BundledPresent`. */
  present?: BundledPresent
  /** Publish the mechanism's state changes (goal/plan/iteration). */
  emit: BundledEmit
  /**
   * Hand a message to a conversation as if it had been typed there.
   *
   * Before the host is ready — the composition is built before the feed that owns
   * the run slot — this refuses with a reason instead of dropping the wake-up.
   */
  wake: BundledWake
  /**
   * Dispatch an isolated child run.
   *
   * Unlike `wake`, this is ready when the factory runs: isolation is built from
   * the kernel surface, not from the feed's run slot, so there is nothing to wait
   * for.
   */
  nested: BundledNested
  /**
   * Background tasks, when this host has them.
   *
   * The desktop host does; the CLI does not — one process per invocation has no
   * conversation to wake. A mechanism asking for a task without this must
   * refuse honestly instead of pretending the work was suspended.
   */
  tasks?: TaskRegistry
}

/**
 * A bundled plugin's factory.
 *
 * Synchronous on purpose. It runs while the composition is being built, and a
 * mechanism that needed to await something there would force every caller of
 * `createComposition` to become async — for work (reading a file, spawning a
 * process) that a bundled plugin can also do on its first `wake` or through
 * `api.timers`. File plugins keep their async form; their loader already is.
 */
export type BundledFactory = (api: PluginApi, host: BundledHost) => void | (() => void)

export interface BundledPlugin {
  /** Stable name, also the module id it usually declares. */
  name: string
  /** One line for anything that lists the mechanisms in force. */
  summary?: string
  factory: BundledFactory
}

/** One bundled plugin's outcome, for the caller that reports it. */
export interface BundledPluginResult {
  name: string
  state: 'loaded' | 'failed'
  reason?: string
}

/** Re-exported so a bundled plugin file needs one import, not two. */
export type { CallToolResult, PluginApi, ToolDefinition, ToolHandler }
