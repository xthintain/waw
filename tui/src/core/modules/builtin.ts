/**
 * The built-in modules — what the program is made of, declared in one place.
 *
 * Each entry is an ADAPTER: it wraps something that already exists (a function, a
 * live object, a subsystem) in the `Module` contract so it can be switched off,
 * replaced, or asked about. The adapter holds no logic of its own — moving a
 * capability in here must not change what it does.
 *
 * WHY `required` IS SET THE WAY IT IS
 *
 * The test is not "is it useful" but "is the program still the same program
 * without it":
 *
 *   · `llm`      REQUIRED. Without it there is no agent, only a REPL that cannot
 *                answer. Absence is not a degraded mode, it is a different and
 *                broken thing — so the manager refuses to boot and names it.
 *   · `runner`   REQUIRED. It is the loop. Nothing runs without it.
 *   · `tools`    REQUIRED. A model with no tools is a chat box; and the two
 *                meta-tools that reach the plugin catalogue live here, so
 *                dropping it would also cut off every external tool.
 *   · the rest   optional. Compaction, HITL, the shell, the prompt block and the
 *                session log can each be absent and the agent still works, just
 *                with less — and each one says what is lost.
 *
 * NOTHING HERE STARTS ANYTHING. `init` establishes state, `start` is where work
 * would begin, and today none of these need it — the subsystems they wrap are
 * already built by the composition. That is deliberate: the adapters must be
 * behaviour-preserving, and an adapter that eagerly did work would be a change,
 * not a wrapper.
 */
import type { Module, ModuleOwns } from '../module.js'

/** Ids, as constants so a caller never types one as a string literal twice. */
export const MODULE_IDS = {
  llm: 'llm',
  runner: 'runner',
  tools: 'tools',
  compaction: 'compaction',
  markdown: 'markdown',
  extern: 'extern',
  hitl: 'hitl',
  shell: 'shell',
  prompt: 'prompt',
  session: 'session',
} as const

export type ModuleIdName = (typeof MODULE_IDS)[keyof typeof MODULE_IDS]

/**
 * Wrap an existing capability as a module.
 *
 * The `api` is whatever the caller passes — this function does not inspect it.
 * That is the same rule the registry follows, one level down: an adapter that
 * understood what it was wrapping would have to change whenever that thing did,
 * and the point of the contract is that it does not.
 */
export function adapt<T>(spec: {
  id: string
  required: boolean
  summary: string
  needs?: string[]
  owns?: ModuleOwns
  api: T
}): Module<T> {
  return {
    meta: {
      id: spec.id,
      required: spec.required,
      summary: spec.summary,
      ...(spec.needs ? { needs: spec.needs } : {}),
      ...(spec.owns ? { owns: spec.owns } : {}),
    },
    api: spec.api,
  }
}

/** What the composition hands in, so each adapter can wrap the real thing. */
export interface BuiltinModuleDeps {
  /** The live llm provider — read at run time, so a `/config` swap is visible. */
  llm: unknown
  /** The tool registry, the surface and the executor. */
  registry: unknown
  surface: unknown
  executor: unknown
  /** Compaction, as a function pair rather than the array it will be called on. */
  compaction: {
    compact: (messages: never, cap: number) => unknown
    extract?: (
      messages: never[],
      cap: number,
      threshold?: number,
      opts?: { hardLimit?: boolean; modelSummary?: string },
    ) => unknown
    count: (m: never) => number
  }
  /** Assistant markdown normalization. */
  markdown: unknown
  /** The external tool catalogue — the plugin hub, as a structural view. */
  extern: unknown
  /** The HITL gate. */
  hitl: unknown
  /** The shell runner. */
  shell: unknown
  /** System-prompt assembly. */
  prompt: unknown
  /** Session persistence. */
  session: unknown
}

/**
 * Build every built-in module.
 *
 * Returned as a list rather than registered directly, so the caller decides what
 * to do with them — the composition registers them, and a test can register a
 * subset without building a whole program.
 */
export function builtinModules(deps: BuiltinModuleDeps): Module<unknown>[] {
  return [
    adapt({
      id: MODULE_IDS.llm,
      required: true,
      summary: 'the model: which provider, and the stream it produces',
      api: deps.llm,
    }),
    adapt({
      id: MODULE_IDS.tools,
      required: true,
      summary: 'the tool catalogue, what is advertised, and how a call is routed',
      api: { registry: deps.registry, surface: deps.surface, executor: deps.executor },
    }),
    adapt({
      id: MODULE_IDS.runner,
      required: true,
      summary: 'the agent loop: one turn, its tool calls, and the chain it emits through',
      // The runner needs an LLM and tools to have anything to do. Declared rather
      // than discovered: reaching for a missing one mid-turn is a crash, and this
      // moves that failure to start-up where it is one line.
      needs: [MODULE_IDS.llm, MODULE_IDS.tools],
      api: {},
    }),
    adapt({
      id: MODULE_IDS.compaction,
      required: false,
      summary: 'context compaction — off means the context grows unbounded',
      needs: [MODULE_IDS.llm],
      // The policy seam belongs to compaction: with the module off the
      // `compactionPolicy` chain still runs (its terminal is the default rule),
      // but a stage that asks to change the policy knows who owns that decision.
      owns: { pipelines: ['compactionPolicy'] },
      api: deps.compaction,
    }),
    adapt({
      id: MODULE_IDS.markdown,
      required: false,
      // In the conversation group because it READS what the other two write: the
      // transcript it renders is the message array's visible face, so changing
      // compaction without it would leave the two disagreeing.
      summary: 'assistant markdown normalization — off means raw text reaches the viewport',
      api: deps.markdown,
    }),
    adapt({
      id: MODULE_IDS.extern,
      required: false,
      // In the tools group because it SHARES the catalogue: the surface decides
      // what is advertised from both, so they are one path rather than two.
      summary: 'the external tool catalogue (MCP) — off means plugin tools are unavailable',
      needs: [MODULE_IDS.tools],
      api: deps.extern,
    }),
    adapt({
      id: MODULE_IDS.hitl,
      required: false,
      summary: 'human approval for shell commands — off means commands run unchecked',
      owns: { pipelines: ['toolApproval'] },
      api: deps.hitl,
    }),
    adapt({
      id: MODULE_IDS.shell,
      required: false,
      summary: 'the shell tool — off means shell::exec is unavailable',
      // The declaration the composition used to hard-code. Now the generic gate
      // reads it, so a plugin-declared module can own tools without the kernel
      // learning any of their names.
      owns: { tools: ['shell::exec'] },
      api: deps.shell,
    }),
    adapt({
      id: MODULE_IDS.prompt,
      required: false,
      summary: 'system-prompt assembly, including AGENTS.md / CLAUDE.md',
      owns: { pipelines: ['promptBuild'], promptSections: ['agents'] },
      api: deps.prompt,
    }),
    adapt({
      id: MODULE_IDS.session,
      required: false,
      summary: 'session history on disk — off means the transcript is not persisted',
      api: deps.session,
    }),
  ]
}

/**
 * The fallback wire-up: register the built-ins directly, with no manager.
 *
 * EXISTS FOR ONE REASON. `coreManager` is a plugin, so it can be broken, absent,
 * or replaced by something worse — and the program must still run. This is what
 * runs when it does not: the same modules, in the same order, registered without
 * anything clever. It is deliberately the dumb version, because a fallback that
 * needed its own machinery would be a second thing that can fail.
 */
export function staticModuleFallback(
  registry: { register: (m: Module<unknown>, enabled?: boolean) => void },
  deps: BuiltinModuleDeps,
): void {
  for (const m of builtinModules(deps)) registry.register(m)
}
