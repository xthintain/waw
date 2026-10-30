/**
 * The chain — an ordered list of stages, where a stage may be inserted at a
 * NAMED position and may decide what the next one sees.
 *
 * This is what makes "put a plugin between the LLM and the UI" a thing the
 * system can express. A stage wraps the rest of the chain:
 *
 *     const stage: Stage<In, Out> = (input, next) => {
 *       const out = next(input)      // everything after me
 *       return transform(out)
 *     }
 *
 * Two properties are load-bearing and are what the tests below pin:
 *
 *  - WITH NO STAGES INSERTED the chain is the identity: `run(x)` calls the
 *    terminal function with `x` unchanged. That is what lets an existing
 *    hard-coded function be replaced by a chain without changing any behaviour —
 *    the property the whole migration rests on.
 *
 *  - POSITION IS AN ANCHOR ID, NOT AN INDEX. An index shifts under concurrent
 *    insertion, so "insert at 2" means something different depending on what
 *    happened first. An id names a stage, and stays true.
 */
import type { ModuleId } from './module.js'

/**
 * One stage. Receives the input and a `next` that runs the REST of the chain
 * (returning what the terminal produces), so a stage can inspect or rewrite the
 * result on its way back out.
 */
export type Stage<I, O> = (input: I, next: (i: I) => O) => O

/** A named stage. The id is what `insert({ at })` addresses. */
export interface ChainEntry<I, O> {
  id: ModuleId
  stage: Stage<I, O>
}

export interface Chain<I, O> {
  /** Append, or insert BEFORE the stage named `at`. Throws if `at` is unknown. */
  insert(entry: ChainEntry<I, O>, at?: ModuleId): void
  /** Remove by id. Returns whether it was there. */
  remove(id: ModuleId): boolean
  /** Run the chain. With nothing inserted this is exactly `terminal(input)`. */
  run(input: I): O
  /** The ids in the order they will run — for `/modules` and for tests. */
  ids(): ModuleId[]
  /**
   * The stages themselves, in order. A chain built around a DIFFERENT terminal
   * (the nested run's own executor) uses this to start with the same middleware
   * instead of running naked — see `ToolExecutor.inheritStagesFrom`.
   */
  snapshot(): ChainEntry<I, O>[]
  has(id: ModuleId): boolean
}

/**
 * Build a chain ending in `terminal`.
 *
 * `terminal` is the thing that was hard-coded before: for the LLM→UI seam it is
 * `itemBlock`, the function that turns a stream item into a block. Keeping it as
 * the chain's tail (rather than one more stage) is what makes "no plugins" and
 * "the old code" the same execution path, not two.
 */
export function createChain<I, O>(terminal: (input: I) => O): Chain<I, O> {
  const entries: ChainEntry<I, O>[] = []

  const run = (input: I): O => {
    // Built right-to-left so each stage closes over the ones AFTER it. Assembling
    // this per call rather than caching it is deliberate: a stage inserted mid-run
    // takes effect on the next item, which is what a plugin toggled from the UI
    // needs, and the list is short enough that the allocation does not matter.
    let next = terminal
    for (let i = entries.length - 1; i >= 0; i--) {
      const stage = entries[i]!.stage
      const downstream = next
      next = (input: I) => stage(input, downstream)
    }
    return next(input)
  }

  return {
    insert(entry, at) {
      if (entries.some((e) => e.id === entry.id)) {
        throw new Error(`chain stage already present: ${entry.id}`)
      }
      if (at === undefined) {
        entries.push(entry)
        return
      }
      const i = entries.findIndex((e) => e.id === at)
      // Refusing an unknown anchor is the point of using ids: silently appending
      // would put the stage somewhere the caller did not ask for, and the caller
      // would have no way to tell.
      if (i < 0) throw new Error(`chain anchor not found: ${at}`)
      entries.splice(i, 0, entry)
    },

    remove(id) {
      const i = entries.findIndex((e) => e.id === id)
      if (i < 0) return false
      entries.splice(i, 1)
      return true
    },

    run,
    ids: () => entries.map((e) => e.id),
    snapshot: () => [...entries],
    has: (id) => entries.some((e) => e.id === id),
  }
}
