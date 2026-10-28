/**
 * The module contract.
 *
 * A MODULE is one capability of the agent, wrapped so that three things are true:
 * it can be turned OFF without editing the code that uses it, it can be REPLACED
 * by another implementation, and its position in a pipeline can be changed.
 *
 * This file is the contract only — it knows nothing about the agent, the LLM, or
 * the terminal. That direction matters: `core/` is the layer everything else
 * depends on, so it must not import from any of them. The adapter that turns an
 * existing piece of the agent into a `Module` lives in `core/modules/`.
 *
 * WHY A MODULE DECLARES `required`
 *
 * Some capabilities cannot be absent and still be the same program: without `llm`
 * there is no agent, only a REPL that cannot answer. Turning one of those off is
 * not a degraded mode, it is a different (and broken) program — so the manager
 * REFUSES to start and says which one, rather than booting something that will
 * fail later with a stranger error. An optional module (compaction, the session
 * log) can be absent and the agent still works, just with less.
 */

/** Stable id. Dotted by convention when a module belongs to a sub-manager. */
export type ModuleId = string

/**
 * What a module says about itself, before anything is built.
 *
 * Kept separate from `Module` because the manager must be able to reason about
 * the whole set (order, missing dependencies, what is required) BEFORE it
 * instantiates anything — a module whose dependency is missing must never have
 * its factory called at all.
 */
export interface ModuleMeta {
  id: ModuleId
  /**
   * `true` when the program cannot run without it. Disabling one is refused at
   * start-up with the id named, not silently degraded.
   */
  required: boolean
  /** One line, for the `/modules` panel and the generated docs. */
  summary: string
  /**
   * Modules that must be present and enabled for this one to work.
   *
   * Declared rather than discovered: a module that reaches for another at run
   * time and finds it missing is a crash in the middle of a turn. Declaring it
   * moves that failure to start-up, where it can be reported in one line.
   */
  needs?: ModuleId[]
  /**
   * What this module OWNS, so the rest of the program can ask generically.
   *
   * Before this, "which tool does the shell switch hide?" was a hard-coded
   * `name !== 'shell::exec'` in the composition. That worked for exactly one
   * module and had to be edited for every new one — so a plugin could never
   * own a tool's visibility without the kernel learning its name.
   *
   * Ownership is a DECLARATION, not a runtime registration: a module that is
   * absent owns nothing and changes nothing ("absence is not a decision"), and
   * a module that is present but off makes its owned tools invisible and
   * uncallable. The same rule applies to pipelines it inserted and prompt
   * sections it contributes.
   */
  owns?: ModuleOwns
}

/** The things a module may claim ownership of. */
export interface ModuleOwns {
  /** Tool names whose availability follows this module's switch. */
  tools?: string[]
  /** Pipeline names this module installs stages into. */
  pipelines?: string[]
  /** Prompt section ids this module contributes. */
  promptSections?: string[]
  /** UI surface ids this module draws. */
  ui?: string[]
}

/**
 * What the manager hands a module when it brings it up.
 *
 * Deliberately tiny. Everything a module needs beyond this, it declares in its
 * own factory arguments — passing a god-object context is how modules come to
 * depend on the manager, and then the manager cannot be replaced.
 */
export interface ModuleCtx {
  /**
   * Register a teardown to run when the manager disposes, in reverse order of
   * registration. For a module that opens something in `start()` and has no
   * natural place to close it.
   */
  onDispose(fn: () => void | Promise<void>): void
  /** Where a module reports something worth seeing. */
  log(level: 'debug' | 'info' | 'warn' | 'error', message: string): void
}

/**
 * One module.
 *
 * The three lifecycle calls are all optional and are called in this order:
 * `init` for every module, then `start` for every ENABLED module, then `dispose`
 * for every module that was initialised, in reverse.
 *
 * The `init` / `start` split is not ceremony: `init` must be free of side effects
 * (no processes, no sockets, no file writes) so that the manager can build the
 * whole graph, discover a missing dependency, and abort — having started nothing
 * that then needs unwinding.
 */
export interface Module<T = unknown> {
  readonly meta: ModuleMeta
  /**
   * The capability this module provides, for whoever consumes it.
   *
   * Typed by the module itself — the manager only ever moves these around, never
   * inspects them. A consumer asks the manager for a module by id and gets this.
   */
  readonly api: T
  init?(ctx: ModuleCtx): void | Promise<void>
  start?(ctx: ModuleCtx): void | Promise<void>
  /** Must be idempotent: the manager may call it twice (an explicit stop, then dispose). */
  dispose?(): void | Promise<void>
}

/** A module whose `api` is `T` — the form a consumer names when asking for one. */
export type ModuleOf<T> = Module<T>
