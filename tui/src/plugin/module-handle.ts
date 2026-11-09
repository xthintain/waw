/**
 * What a plugin may do with the running program's modules.
 *
 * Declared HERE, in the plugin layer's own terms, rather than importing the
 * module types from `core/` — the same rule every other seam in this codebase
 * follows (`ExternToolGate`, `ExternSurface`, `ServerRow`). The plugin layer must
 * not depend on the core's types, or a change to `Module` stops being a change
 * to one file.
 *
 * READ-ONLY ABOUT OTHER PLUGINS, like the rest of the API: a plugin may place
 * ITSELF in a chain and take itself out, and may ask what modules exist. It
 * cannot remove or reorder anything it did not add — that stays the user's call,
 * made from the registry.
 */

/** One module, as a plugin sees it. A structural view of the registry's status. */
export interface ModuleInfo {
  id: string
  /** True when the program cannot run without it. */
  required: boolean
  enabled: boolean
  summary: string
}

/**
 * A stage in a named pipeline.
 *
 * `next` runs the rest of the chain and returns what it produced. A stage may
 * rewrite the input going in, rewrite the result coming out, or both — and may
 * decline to call `next` at all, which drops the item.
 *
 * The parameters are `any` rather than `unknown` on purpose. This is a BOUNDARY:
 * the chain's real types (an `LlmStreamItem` in, a `StreamBlock` out) are known
 * to the runner and not to a plugin, which reaches this at runtime with a value
 * it cannot name. `unknown` here would refuse every stage a plugin could
 * actually write — it makes the honest case a type error and buys nothing, since
 * the value is untyped by the time it crosses the boundary either way. Callers
 * who DO have the types name them via `ChainStage<In, Out>`.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ChainStage<I = any, O = any> = (input: I, next: (i: I) => O) => O

/** Where a stage may be placed. Omitting `at` appends to the end. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface StageSpec<I = any, O = any> {
  /** Unique within the chain. Used as the anchor for other inserts. */
  id: string
  /** Insert BEFORE the stage with this id. Unknown ids are refused, not ignored. */
  at?: string
  stage: ChainStage<I, O>
}

/**
 * What a plugin may claim, as a MODULE.
 *
 * A plugin that brings a mechanism — memory, plan, scheduler, a tool family —
 * declares it here. The declaration is what the rest of the program reads: the
 * registry draws it in `/modules`, a stage can ask `isEnabled` about it, and its
 * `owns` lists make the generic gates work without the kernel learning any of
 * its names. The alternative, a feature wired straight into the kernel, is what
 * this whole layer exists to avoid.
 *
 * `required` is deliberately NOT part of this: a plugin cannot make itself
 * impossible to remove, because the user must always be able to unload a plugin.
 * Disabling it is how a plugin is switched off.
 */
export interface ModuleDeclaration {
  id: string
  summary: string
  /** Module ids this one expects to exist. Checked by the registry, not here. */
  needs?: string[]
  /** What the module owns — tools, pipelines, prompt sections, UI surfaces. */
  owns?: {
    tools?: string[]
    pipelines?: string[]
    promptSections?: string[]
    ui?: string[]
  }
  /** What a consumer gets from `modules.get(id)`. Free-form on purpose. */
  api?: unknown
  /** Establish state. No side effects, by the registry's contract. */
  init?: () => void | Promise<void>
  /** Begin work, when the module is on. */
  start?: () => void | Promise<void>
  /** Release on unload. Failures are logged, never fatal. */
  dispose?: () => void | Promise<void>
}

/**
 * The pipelines a plugin may insert into.
 *
 * Named rather than dynamic: a plugin asks for `'itemToBlock'` and gets the
 * chain that turns an LLM stream item into a block, or `'toolCall'` and gets the
 * one every tool call is routed through, or `undefined` if this build has no such
 * chain. A free-form lookup by string would let a typo read as "this version has
 * no such pipeline", which is a silent no-op — the worst outcome for something a
 * plugin is trying to install.
 */
export interface ModuleHandle {
  /** Every module the program is built from. */
  modules(): ModuleInfo[]
  /** Is this module present AND enabled? */
  isEnabled(id: string): boolean
  /**
   * What a module's `api` offers, or `undefined`.
   *
   * The capability keeps resolving after a module is switched OFF, so a caller
   * that must not ACT on a disabled module asks `isEnabled` first — this answers
   * "what is it", not "may I use it".
   *
   * `T` is the caller's own structural view: the plugin layer does not know any
   * module's api type, and naming it here would make every module's shape part
   * of this file.
   */
  get<T>(id: string): T | undefined
  /**
   * Insert a stage into a named pipeline.
   *
   * Returns a refusal rather than throwing: a plugin that cannot take its place
   * should be able to say so in its panel instead of failing to load. The
   * refusal is also REMEMBERED by the host, so a plugin that silently did nothing
   * is visible in `/plugins` rather than looking like it worked.
   */
  insertStage(pipeline: string, spec: StageSpec): { ok: boolean; reason?: string }
  /** Remove a stage this plugin inserted. Idempotent. */
  removeStage(pipeline: string, id: string): { ok: boolean; reason?: string }
  /**
   * Declare a module this plugin brings.
   *
   * The declaration is the plugin's half of "the program is made of modules"; the
   * host owns the registry. Refused (with a reason) when the id is taken or the
   * caller is gone, so a plugin can report it rather than fail to load.
   */
  declare(spec: ModuleDeclaration): { ok: boolean; reason?: string }
  /** What a pipeline currently holds, in order. */
  stages(pipeline: string): string[]
}
