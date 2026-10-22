/**
 * Sub-managers — a few modules that must move together, behind one small door.
 *
 * WHY THIS EXISTS AT ALL
 *
 * Flat module management is right until two modules share STATE. `llm`,
 * `compaction` and `markdown` all read or rewrite the same conversation: one
 * produces it, one shortens it, one renders it. Turning off compaction without
 * telling the renderer does not produce "a session without compaction" — it
 * produces one whose transcript disagrees with its own context.
 *
 * So they are bound: the manager above sees ONE entry, and the composition
 * inside them is the sub-manager's business.
 *
 * WHAT IS DELIBERATELY NOT HERE
 *
 * No per-module public API. A `SubManager` exposes exactly two things — turn one
 * of mine on or off, and tell me what state mine are in — and nothing else. The
 * moment it re-exported what its members do, it would be a facade over the whole
 * conversation subsystem, and every consumer would depend on the facade rather
 * than on the parts. That is the coupling this is meant to remove, one level up.
 *
 * The members may use each other freely. That is the other half of the same
 * decision: `compaction` calling `tokenCount` directly is not a boundary
 * violation when both are inside the same unit — it is why they are a unit.
 */
import type { ModuleId } from './module.js'
import type { ModuleRegistry } from './registry.js'

/**
 * One group of modules that is managed as a unit.
 *
 * `setEnabled` is per-member rather than per-group ON PURPOSE. Disabling the
 * whole conversation at once is not a meaningful operation — without `llm` the
 * program is not a program — while disabling compaction inside it is the ordinary
 * case. A group-level switch would offer a control whose only use is to break
 * things.
 */
export interface SubManager {
  readonly id: string
  /** The members, in the order they were declared. */
  readonly members: ModuleId[]
  /** One line, for `/modules`. */
  readonly summary: string
  /**
   * Turn one member on or off, refusing anything that would break the group.
   *
   * Refusals come back rather than throwing: the caller is usually a UI, and it
   * has somewhere to say why.
   */
  setEnabled(id: ModuleId, on: boolean): { ok: boolean; reason?: string }
  /** What the members are, and what state each is in. */
  status(): { id: ModuleId; enabled: boolean; required: boolean }[]
}

/**
 * Build a sub-manager over members that are ALREADY in a registry.
 *
 * Not a registry of its own: members live in the one registry, and this is a VIEW
 * that decides how they may be switched. A second registry would mean two places
 * a module could be, and any question about the program's makeup would have to be
 * asked of both.
 *
 * The declared `members` are checked against the registry at construction — a
 * sub-manager naming a module that does not exist would report a group that is
 * partly fictional, and `/modules` would show it.
 */
export function createSubManager(spec: {
  id: string
  summary: string
  members: ModuleId[]
  registry: ModuleRegistry
}): SubManager {
  const { id, summary, members, registry } = spec

  for (const m of members) {
    if (!registry.has(m)) {
      throw new Error(`sub-manager ${id} names a module that is not registered: ${m}`)
    }
  }

  return {
    id,
    summary,
    members: [...members],

    setEnabled(member, on) {
      // Membership is checked here rather than left to the registry, because the
      // registry would say "no such module" for a module that exists but belongs
      // to someone else — and the caller needs to know which of the two it is.
      if (!members.includes(member)) {
        return { ok: false, reason: `${member} is not part of ${id}` }
      }
      return registry.setEnabled(member, on)
    },

    status() {
      return members.map((m) => {
        const meta = registry.meta(m)
        return {
          id: m,
          enabled: registry.isEnabled(m),
          // `meta` can be undefined only if the registry changed under us, which
          // cannot happen through the public API — but reporting `false` beats
          // throwing from a status read.
          required: meta?.required ?? false,
        }
      })
    },
  }
}

/**
 * The shipped groupings.
 *
 * Only two, and deliberately so. A sub-manager per folder would be a taxonomy
 * rather than a boundary, and the test for including one is whether its members
 * share mutable state — not whether they are related.
 */
export const SUB_MANAGERS = {
  /**
   * The conversation: what produces it, what shortens it, what renders it.
   *
   * These three share the `LlmMessage[]`. Compaction rewrites entries in place and
   * the renderer reads what those entries became, so they cannot be toggled
   * independently without producing a transcript that disagrees with its context.
   */
  conversation: {
    id: 'conversation',
    summary: 'the context: what produces it, what shortens it, what renders it',
    members: ['llm', 'compaction', 'markdown'],
  },
  /**
   * The tool path: the catalogue, what is advertised, and how a call is routed.
   *
   * Shares the registry and the admitted set. A catalogue without a router is a
   * list nothing can call; a router without a catalogue has nothing to route.
   */
  tools: {
    id: 'tools',
    summary: 'the tool path: the catalogue, the advertise surface, and the router',
    members: ['tools', 'extern'],
  },
} as const
