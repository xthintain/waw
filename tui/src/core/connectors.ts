/**
 * Connectors — the thing that makes a module switch MEAN something.
 *
 * A module is a DECLARATION: an id, whether it is required, what it needs. That
 * is enough for the manager to assemble a program and for `/modules` to draw it,
 * but on its own it changes nothing — nothing reads the switch.
 *
 * A connector is the other half: the small, typed surface the code that USES a
 * capability goes through, so that the switch is consulted at the moment of use
 * rather than captured once at boot.
 *
 * WHY NOT JUST PASS THE OBJECT
 *
 * The obvious shape — hand the runner the compaction function and let it call it
 * — makes the switch invisible: the function is captured at composition time and
 * a later change never reaches it. That is not hypothetical; it is what
 * `deps.autoCompact` was, a boolean read once and then frozen.
 *
 * So each connector answers a question at the moment it is asked:
 *
 *     compaction.compact(messages, cap)   // returns null when it is OFF
 *
 * The OFF case is the connector's business, not the caller's. A caller that had
 * to check `isEnabled('compaction')` first would have the rule in two places, and
 * the second place would eventually be forgotten.
 *
 * HOW THE "OFF" BEHAVIOUR IS CHOSEN
 *
 * Per capability, because "off" means something different for each — and getting
 * it wrong would be a silent behaviour change rather than a missing feature:
 *
 *   · compaction OFF  → compact() returns null. The context grows. Nothing is
 *     deleted, which is the safe direction: compaction is the one thing the
 *     agent does that destroys information.
 *   · markdown OFF    → the text is not rewritten at the SOURCE. Delivered as a
 *     chain stage in the composition rather than a connector the viewport calls,
 *     because normalization runs both when measuring a row budget and when
 *     drawing the row and those two must agree — a switch between them would make
 *     that agreement conditional on the switch being read identically in both
 *     places. The VIEWPORT still normalizes whatever block it is handed, because
 *     it cannot know a block's provenance (a resumed session's blocks predate any
 *     chain). That double pass is safe — the function is idempotent, measured —
 *     and it means this switch governs the AGENT path, which is the part the
 *     module owns.
 *   · extern OFF      → the gate reports nothing loaded and refuses calls. The
 *     catalogue is not reachable, and the refusal says so.
 *   · shell OFF       → the tool gate marks `shell::exec` disabled, so the
 *     executor refuses it with a reason instead of running it. Enforced at the
 *     moment of use (`isDisabled`), not merely by hiding it from the catalogue —
 *     hiding alone left the tool callable.
 *   · hitl OFF        → approval() returns "allowed", because a gate that is off
 *     does not block. DANGEROUS, and the module's summary says so.
 *   · session OFF     → save() is a no-op and reports that it did not persist.
 *   · prompt OFF      → build() returns the base prompt with no project block.
 *
 * A connector NEVER silently does nothing in a way that looks like success. Where
 * "off" produces a plausible-looking result (session save), it says so in the
 * return value — the caller is told, even if it chooses not to care.
 */
import type { ModuleRegistry } from './registry.js'

/**
 * Compaction, as the runner reaches it.
 *
 * The generic is the MESSAGE type, not the array: a connector is written against
 * "a conversation message", and an array of them is what it is handed. Naming the
 * array here would make every call site wrap and unwrap for no reason.
 *
 * `compact` returning `null` is the existing contract for "nothing to do", which
 * makes OFF indistinguishable from "under the threshold" — deliberately. Both
 * mean the same thing to the caller (send the messages as they are), and giving
 * OFF its own return shape would make every caller handle a case that behaves
 * identically.
 */
export interface CompactionReport {
  dropped: number
  before: number
  after: number
}

export interface CompactionOptions {
  hardLimit?: boolean
  /** Precomputed model summary; absent means build one extractively. */
  modelSummary?: string
  /** Where the verbatim suffix should start. */
  recentStart?: number
  /** Optional pure hook receiving the exact folded slice + summary body before splice. */
  onFolded?: (older: unknown[], summaryBody: string) => void
}

export interface CompactionConnector<Msg> {
  compact(messages: Msg[], cap: number, threshold?: number): CompactionReport | null
  /**
   * Fold older messages into a summary and keep a recent suffix.
   *
   * Separate from `compact` because it is the web-agent-style pass: it can drop
   * non-tool bloat, not just tool bodies, and it mutates the array in place.
   * Returns null when the capability is off or nothing was removable.
   */
  extract?(
    messages: Msg[],
    cap: number,
    threshold?: number,
    opts?: CompactionOptions,
  ): CompactionReport | null
  count(messages: Msg[]): number
  /** Whether the capability is live — for a caller that must say so. */
  enabled(): boolean
}

export interface MarkdownConnector {
  normalize(text: string): string
  enabled(): boolean
}

/**
 * Extern — the external tool catalogue.
 *
 * Typed to MIRROR the two structural views the tool path already declared
 * (`ExternSurface` in tool-surface, `ExternToolGate` in tool-executor) rather
 * than with `unknown`. That is not decoration: the connector is handed to those
 * two in place of the hub, so its shapes have to BE theirs — and precise types
 * mean the substitution is checked by the compiler instead of by a cast.
 */
export interface ExternToolShape {
  name: string
  description?: string
  // Exactly the shape `ToolDefinition['inputSchema']` has — `properties` as a
  // Record, not `unknown`. Widening it would compile, and would then refuse the
  // substitution at the one place it matters: the connector is handed to the
  // surface and the executor IN PLACE OF the hub, so its shapes must BE theirs
  // and the compiler should prove it rather than a cast asserting it.
  inputSchema: { type: 'object'; properties?: Record<string, unknown>; required?: string[] }
  serverId: string
  serverName: string
}

/**
 * Exactly the MCP-shaped result `CallToolResult` is — including its
 * discriminated union.
 *
 * A looser `{ type: string; text?: string }` would compile here and fail at the
 * substitution, which is the right place for it to fail: the executor expects the
 * union, and a connector that cannot satisfy it is not a stand-in for the hub.
 */
export interface ExternCallResult {
  content: Array<{ type: 'text'; text: string } | { type: 'json'; json: unknown }>
  isError?: boolean
}

export interface ExternConnector {
  isLoaded(name: string): boolean
  listLoaded(): ExternToolShape[]
  call(name: string, args: Record<string, unknown>): Promise<ExternCallResult>
  enabled(): boolean
}

export interface ShellConnector {
  /** Whether the shell tool may run at all. */
  enabled(): boolean
}

export interface HitlConnector {
  /**
   * Whether approval is required.
   *
   * When the module is OFF this returns `false` — a gate that is off does not
   * block. Named for the question the caller has (`required()`), not for the
   * module's state, so a call site reads as what it means.
   */
  required(): boolean
  enabled(): boolean
}

export interface SessionConnector {
  /** Persist, reporting whether it actually did. */
  save(...args: unknown[]): { saved: boolean; reason?: string }
  enabled(): boolean
}

export interface PromptConnector {
  build(base: string, projectBlock: string): string
  enabled(): boolean
}

/** Every connector a composition can hand out, by module id. */
export interface Connectors<Msg = unknown> {
  compaction: CompactionConnector<Msg>
  markdown: MarkdownConnector
  extern: ExternConnector
  shell: ShellConnector
  hitl: HitlConnector
  session: SessionConnector
  prompt: PromptConnector
}

/**
 * The raw capabilities, as the composition holds them.
 *
 * Undefined members are allowed: a session without a shell has no `exec`, and the
 * connector must still be constructible so the rest of the program works. The
 * connector treats "not provided" and "turned off" the same way — both mean the
 * capability is not available — because a caller has no use for the difference.
 */
export interface ConnectorDeps<Msg> {
  registry: ModuleRegistry
  compaction?: {
    compact: (m: Msg[], cap: number, threshold?: number) => CompactionReport | null
    extract?: (
      m: Msg[],
      cap: number,
      threshold?: number,
      opts?: CompactionOptions,
    ) => CompactionReport | null
    count: (m: Msg[]) => number
  }
  markdown?: (text: string) => string
  extern?: {
    isLoaded(name: string): boolean
    listLoaded(): ExternToolShape[]
    call(name: string, args: Record<string, unknown>): Promise<ExternCallResult>
  }
  shell?: unknown
  hitl?: unknown
  session?: (...args: unknown[]) => unknown
  prompt?: { build(base: string, projectBlock: string): string } | unknown
}

/**
 * Is this capability usable?
 *
 * THREE answers, not two, and the third is the one that is easy to miss:
 *
 *   · the module is registered and enabled  → usable
 *   · the module is registered and disabled → NOT usable, deliberately
 *   · the module is NOT registered at all   → usable
 *
 * The last case is a session with no module system — a bare composition in a
 * test, or a caller that predates the manager. Gating on "is it registered"
 * would make every such session silently lose compaction, the session log and
 * the rest, which is a behaviour change nobody asked for and no panel would
 * explain. An ABSENT declaration means "nobody said", not "off".
 *
 * This is the same distinction `bootstrap` makes between a manager that was never
 * installed and one that is broken: absence is not a decision.
 */
const live = (r: ModuleRegistry, id: string) => !r.has(id) || r.isEnabled(id)

export function createConnectors<Msg>(deps: ConnectorDeps<Msg>): Connectors<Msg> {
  const { registry, compaction, markdown, extern, session } = deps

  return {
    compaction: {
      enabled: () => live(registry, 'compaction'),
      // OFF returns null — the same "send them as they are" answer the caller
      // already handles for "under the threshold". Compaction is the one thing
      // the agent does that DELETES information, so the off-direction must be
      // the one that deletes nothing.
      compact: (messages, cap, threshold) =>
        live(registry, 'compaction') && compaction
          ? compaction.compact(messages, cap, threshold)
          : null,
      extract: (messages, cap, threshold, opts) =>
        live(registry, 'compaction') && compaction?.extract
          ? compaction.extract(messages, cap, threshold, opts)
          : null,
      count: (messages) =>
        live(registry, 'compaction') && compaction ? compaction.count(messages) : 0,
    },

    markdown: {
      enabled: () => live(registry, 'markdown'),
      // Identity when off: raw text reaches the viewport, which is what "off"
      // should look like. Normalizing anyway would make the switch cosmetic.
      normalize: (text) => (live(registry, 'markdown') && markdown ? markdown(text) : text),
    },

    extern: {
      enabled: () => live(registry, 'extern'),
      // Nothing is loaded when off, so `tool::load` cannot admit anything and
      // `tool::call` refuses — the catalogue becomes unreachable without the
      // call sites having to know about the switch.
      isLoaded: (name) => (live(registry, 'extern') && extern ? extern.isLoaded(name) : false),
      listLoaded: () => (live(registry, 'extern') && extern ? extern.listLoaded() : []),
      call: async (name, args) => {
        if (!live(registry, 'extern') || !extern) {
          throw new Error(`the external tool catalogue is disabled, so ${name} cannot be called`)
        }
        return extern.call(name, args)
      },
    },

    shell: {
      enabled: () => live(registry, 'shell'),
    },

    hitl: {
      enabled: () => live(registry, 'hitl'),
      // OFF means no approval is required. Said plainly because it is the one
      // switch that removes a safety net rather than a convenience.
      required: () => live(registry, 'hitl'),
    },

    session: {
      enabled: () => live(registry, 'session'),
      // A no-op that REPORTS: the caller is told it did not persist, even if it
      // chooses not to care. Silence here would make "the log is off" and "the
      // log is broken" indistinguishable.
      save: (...args) => {
        if (!live(registry, 'session') || !session) {
          return { saved: false, reason: 'the session log is disabled' }
        }
        session(...args)
        return { saved: true }
      },
    },

    prompt: {
      enabled: () => live(registry, 'prompt'),
      build: (base, projectBlock) =>
        live(registry, 'prompt') ? `${base}\n\n${projectBlock}` : base,
    },
  }
}
