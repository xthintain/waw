/**
 * The module registry — where modules are declared, and the only thing that
 * knows what the program is made of.
 *
 * It answers three questions and refuses to do anything else:
 *
 *   what is here?          `list()` / `has()` / `get()`
 *   can this set run?      `validate()` — missing dependencies, required-but-disabled
 *   bring it up            `initAll()` → `startAll()` → `disposeAll()`
 *
 * WHAT IT DELIBERATELY DOES NOT DO
 *
 * It never inspects a module's `api`. It moves modules around and knows their
 * metadata; the moment it understands what a module provides, it becomes the
 * thing every module depends on, and then it cannot be replaced — which is the
 * whole point of putting the manager in a plugin.
 *
 * The `required` rule is enforced HERE rather than at each call site, so there is
 * one answer to "why did it refuse to start": a `required` module was disabled.
 * Enforcing it per-caller is how programs end up booting without an LLM and
 * failing three screens later with an unrelated error.
 */
import type { Module, ModuleCtx, ModuleId, ModuleMeta, ModuleOwns } from './module.js'

/** A registered module and its current switch. */
interface Entry<T = unknown> {
  module: Module<T>
  enabled: boolean
}

export interface ModuleStatus {
  id: ModuleId
  required: boolean
  enabled: boolean
  summary: string
  /** Modules this one declared, whether or not they are present. */
  needs: ModuleId[]
  /** What this module claims, when it claims anything. */
  owns?: ModuleOwns
}

/**
 * Why a module cannot be used, or `ok`.
 *
 * Returned rather than thrown so the caller decides how to say it — a CLI prints
 * it, a test asserts on it, and the `/modules` panel renders it. A thrown string
 * would force the wording on everyone.
 */
export type ValidationIssue =
  | { kind: 'missing'; id: ModuleId; neededBy: ModuleId }
  | { kind: 'disabled-required'; id: ModuleId }
  | { kind: 'disabled-dependency'; id: ModuleId; neededBy: ModuleId }

export class ModuleRegistry {
  private readonly entries = new Map<ModuleId, Entry>()
  private readonly disposers: Array<() => void | Promise<void>> = []
  private readonly logLines: string[] = []
  private started = false
  /** Whether a boot set has already been taken on — see `adopt`. */
  private adopted = false

  /**
   * Declare a module. Enabled unless `enabled` says otherwise.
   *
   * A duplicate id throws: two modules claiming the same id means a consumer
   * asking for it gets whichever registered last, and nothing would say so.
   */
  register<T>(module: Module<T>, enabled = true): void {
    const id = module.meta.id
    if (this.entries.has(id)) throw new Error(`module already registered: ${id}`)
    this.entries.set(id, { module: module as Module<unknown>, enabled })
  }

  has(id: ModuleId): boolean {
    return this.entries.has(id)
  }

  /**
   * The module's capability, or `undefined`.
   *
   * `undefined` rather than a throw because a consumer that can degrade should be
   * able to ask "is compaction here?" without wrapping every call — the
   * required ones are already guaranteed present by `validate()`.
   */
  get<T>(id: ModuleId): T | undefined {
    return this.entries.get(id)?.module.api as T | undefined
  }

  meta(id: ModuleId): ModuleMeta | undefined {
    return this.entries.get(id)?.module.meta
  }

  /** Turn a module on or off, refusing changes that would break a dependency. */
  setEnabled(id: ModuleId, on: boolean): { ok: boolean; reason?: string } {
    const e = this.entries.get(id)
    if (!e) return { ok: false, reason: `no such module: ${id}` }
    if (!on && e.module.meta.required) {
      // Disabling a required module is allowed BEFORE start — the manager then
      // refuses to boot and names it, which is the honest outcome. Once running
      // it is refused here instead: the program has already committed to needing
      // it, and declining to boot is a different act from taking it away.
      if (this.started) return { ok: false, reason: `${id} is required and cannot be disabled` }
    }
    if (!on) {
      // Checked whether or not the manager has started. A set where an enabled
      // module's dependency is off is inconsistent either way, and refusing the
      // change says WHY at the moment it is made — the alternative is a set that
      // only fails `validate()` later, with no mention of who made it so.
      const dependents = [...this.entries.values()].filter(
        (o) => o.enabled && o.module.meta.needs?.includes(id),
      )
      if (dependents.length > 0) {
        const ids = dependents.map((d) => d.module.meta.id).join(', ')
        return { ok: false, reason: `${id} is needed by ${ids}` }
      }
    }
    e.enabled = on
    return { ok: true }
  }

  isEnabled(id: ModuleId): boolean {
    return this.entries.get(id)?.enabled === true
  }

  /** Every module, in registration order. */
  list(): ModuleStatus[] {
    return [...this.entries.values()].map((e) => {
      const owns = e.module.meta.owns
      return {
        id: e.module.meta.id,
        required: e.module.meta.required,
        enabled: e.enabled,
        summary: e.module.meta.summary,
        needs: e.module.meta.needs ?? [],
        // Only when claimed: an empty object would draw as a row with nothing
        // behind it, and every existing caller compares these snapshots.
        ...(owns && Object.keys(owns).length > 0 ? { owns } : {}),
      }
    })
  }

  /**
   * Which module owns `tool`, if any.
   *
   * Scanned per call rather than indexed at registration time because modules
   * arrive LATER than the composition that asks (`adopt`), so an index built at
   * construction would answer for an empty set forever. The list is tiny, and
   * the alternative is one more thing to keep in step.
   *
   * An absent owner means "nobody claimed it" — NOT "disabled". The caller must
   * treat that as available; conflating the two would hide every built-in tool
   * the moment a module system existed but claimed nothing.
   */
  ownerOfTool(tool: string): ModuleId | undefined {
    return this.ownerOf((meta) => meta.owns?.tools, tool)
  }

  /** Which module owns a pipeline, if any. */
  ownerOfPipeline(pipeline: string): ModuleId | undefined {
    return this.ownerOf((meta) => meta.owns?.pipelines, pipeline)
  }

  /** Which module contributes a prompt section, if any. */
  ownerOfPromptSection(section: string): ModuleId | undefined {
    return this.ownerOf((meta) => meta.owns?.promptSections, section)
  }

  /** Which module draws a UI surface, if any. */
  ownerOfUi(surface: string): ModuleId | undefined {
    return this.ownerOf((meta) => meta.owns?.ui, surface)
  }

  /**
   * Remove a module.
   *
   * Refused for `required` modules and for any module an ENABLED module still
   * needs — the same two rules `setEnabled` enforces, because removal is the
   * stronger form of the same act and must not have a weaker gate.
   *
   * This does NOT dispose: the caller owns the lifecycle it started, and a
   * synchronous remove that awaited a plugin's teardown would be a different
   * contract. It is the plugin bridge's job to unload what it declared.
   */
  unregister(id: ModuleId): { ok: boolean; reason?: string } {
    const e = this.entries.get(id)
    if (!e) return { ok: false, reason: `no such module: ${id}` }
    if (e.module.meta.required) return { ok: false, reason: `${id} is required` }
    const dependents = [...this.entries.values()].filter(
      (o) => o.enabled && o.module.meta.id !== id && o.module.meta.needs?.includes(id),
    )
    if (dependents.length > 0) {
      return {
        ok: false,
        reason: `${id} is needed by ${dependents.map((d) => d.module.meta.id).join(', ')}`,
      }
    }
    this.entries.delete(id)
    return { ok: true }
  }

  private ownerOf(
    pick: (meta: ModuleMeta) => readonly string[] | undefined,
    value: string,
  ): ModuleId | undefined {
    for (const e of this.entries.values()) {
      if (pick(e.module.meta)?.includes(value)) return e.module.meta.id
    }
    return undefined
  }

  /**
   * Take on the module set another registry holds.
   *
   * Why not just replace the object: the composition holds THIS registry by
   * reference, and the chains a plugin inserted into were resolved against it.
   * Swapping the object would leave the old one in the composition's hands and
   * the new one in nobody's — two module sets, one of them invisible.
   *
   * TAKE ON, NOT REPLACE — because this registry is no longer empty when the boot
   * set arrives. A bundled mechanism declares its module while the composition is
   * being built (before the manager's file has even been read), and its `api` is a
   * LIVE object (the scheduler's timers). The boot set can describe that module's
   * switch but cannot supply its implementation, so for an id both sides know the
   * rule is: keep the module built here, take the manager's enabled/disabled
   * decision. An id only the boot set has is added — that is the manager extending
   * the program. An id only this registry has is KEPT: a compiled-in mechanism
   * cannot be removed by omission, and dropping it would leave its tools with no
   * owner, which the gate reads as "always offered" — the opposite of the intent.
   *
   * Refuses a second adoption. A React double-invoke in dev must not be able to
   * rearrange a running program's modules; that was the original reason for the
   * emptiness check and it is now tracked explicitly.
   */
  adopt(other: ModuleRegistry): void {
    if (this.adopted) throw new Error('cannot adopt a module set twice')
    this.adopted = true
    for (const [id, incoming] of other.entries) {
      const mine = this.entries.get(id)
      if (mine) {
        mine.enabled = incoming.enabled
        continue
      }
      this.entries.set(id, incoming)
    }
  }

  /**
   * Everything wrong with the current set, in one list.
   *
   * Returns ALL issues rather than the first: a person who disabled two modules
   * should learn both reasons in one run, not one per attempt.
   */
  validate(): ValidationIssue[] {
    const issues: ValidationIssue[] = []
    for (const e of this.entries.values()) {
      const { id, required, needs = [] } = e.module.meta
      if (required && !e.enabled) issues.push({ kind: 'disabled-required', id })
      for (const need of needs) {
        const dep = this.entries.get(need)
        // An absent dependency is reported even for a disabled module: the
        // declaration is wrong either way, and only the author can fix it.
        if (!dep) issues.push({ kind: 'missing', id: need, neededBy: id })
        else if (e.enabled && !dep.enabled)
          issues.push({ kind: 'disabled-dependency', id: need, neededBy: id })
      }
    }
    return issues
  }

  /** One line per issue, for a CLI or a panel. */
  explain(issues: ValidationIssue[] = this.validate()): string[] {
    return issues.map((i) =>
      i.kind === 'missing'
        ? `${i.neededBy} needs ${i.id}, which is not registered`
        : i.kind === 'disabled-required'
          ? `${i.id} is required and cannot be disabled`
          : `${i.neededBy} needs ${i.id}, which is disabled`,
    )
  }

  /**
   * Build every module's internal state. No side effects, by contract.
   *
   * Runs for DISABLED modules too: `init` is where a module establishes state
   * another module might reference while assembling the graph, and a module that
   * is off today may be turned on later without a restart.
   */
  async initAll(ctx?: Partial<ModuleCtx>): Promise<void> {
    const full = this.makeCtx(ctx)
    for (const e of this.entries.values()) await e.module.init?.(full)
  }

  /** Bring up every ENABLED module. */
  async startAll(ctx?: Partial<ModuleCtx>): Promise<void> {
    const full = this.makeCtx(ctx)
    for (const e of this.entries.values()) {
      if (e.enabled) await e.module.start?.(full)
    }
    this.started = true
  }

  /**
   * Release everything, in reverse of registration.
   *
   * Reverse order so a module that was built on another is torn down first —
   * forward order would close the thing a later module is still using. Each
   * disposal is isolated: one module failing to release must not strand the rest,
   * or a single bad plugin leaks every process the session started.
   */
  async disposeAll(): Promise<string[]> {
    const failures: string[] = []
    for (const e of [...this.entries.values()].reverse()) {
      try {
        await e.module.dispose?.()
      } catch (err) {
        failures.push(`${e.module.meta.id}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    for (const fn of [...this.disposers].reverse()) {
      try {
        await fn()
      } catch (err) {
        failures.push(`disposer: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    this.disposers.length = 0
    this.started = false
    return failures
  }

  /** What modules logged, for a caller that has nowhere to put it yet. */
  log(): string[] {
    return [...this.logLines]
  }

  private makeCtx(ctx?: Partial<ModuleCtx>): ModuleCtx {
    return {
      onDispose: (fn) => {
        this.disposers.push(fn)
      },
      log: (level, message) => {
        this.logLines.push(`${level}: ${message}`)
        ctx?.log?.(level, message)
      },
    }
  }
}
