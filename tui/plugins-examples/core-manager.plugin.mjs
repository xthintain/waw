/**
 * coreManager — the module manager, shipped AS A PLUGIN.
 *
 * WHY IT IS A PLUGIN AND NOT CORE CODE
 *
 * If the manager lived in the source, the module set would be a property of the
 * build: adding a module would mean editing the program, and changing what is
 * required would mean a release. As a plugin it is DATA — this file is the
 * module set, and replacing this file replaces the core.
 *
 * That is the point. Copy this into `~/.waw/tui/plugins/`, edit the list, restart,
 * and the program is assembled differently. No rebuild, no privileged layer.
 *
 * WHAT IT IS HANDED, AND WHAT IT IS NOT
 *
 * `bootstrap()` hands it two things and nothing else:
 *
 *   · an EMPTY registry to fill
 *   · a `log` to report through
 *
 * It does not get the agent, the config, the composition, or a god-object of any
 * kind. That is deliberate: a manager that could reach into the program would
 * become the thing everything depends on, and then it could not be replaced —
 * which is the whole reason it is out here.
 *
 * WHAT IT CANNOT DO YET, SAID PLAINLY
 *
 * The registry it fills IS the one the composition reads: `bootstrap` hands the
 * set to the feed, which adopts it into the kernel's own registry by reference,
 * so editing this list changes how the program RUNS and not merely what it
 * reports. Two things follow from that and are worth knowing:
 *
 *   · A module's `api` is still `undefined` here. This file declares what the
 *     program is made of; binding a declaration to the live object it names is
 *     the composition's job, because the composition is what holds those
 *     objects. A manager that built them itself would need the config, the
 *     workspace and the plugin hub, and would stop being replaceable.
 *
 *   · Not every module is WIRED to a behaviour yet. `shell`, `hitl`, `prompt`,
 *     `session`, `compaction`, `markdown` and `extern` all are — switching one
 *     off changes what the program does, which `/modules` and `/tools` will
 *     both show. The rest are declarations the panel draws.
 *
 * WHY THE ORDER MATTERS
 *
 * Modules are registered dependencies-first (`llm` before `runner`), because the
 * registry's `init` pass follows registration order and a module that establishes
 * state another one reads must come first. The registry's `validate()` would catch
 * a missing dependency, but it cannot catch a wrong ORDER — nothing can, except
 * getting it right here.
 *
 * INSTALL: copy into `~/.waw/tui/plugins/` and restart. To see it work, delete a
 * comma and watch the TUI fall back and say why — that path is the one worth
 * understanding, since a manager the user can edit is one the user can break.
 */

/**
 * The module set.
 *
 * `required` is a claim about the PROGRAM, not about usefulness: disabling a
 * required module is refused at boot with its name, rather than producing a
 * program that starts and then fails somewhere less obvious.
 */
const MODULES = [
  {
    id: 'llm',
    required: true,
    summary: 'the model: which provider, and the stream it produces',
    needs: [],
  },
  {
    id: 'tools',
    required: true,
    summary: 'the tool catalogue, what is advertised, and how a call is routed',
    needs: [],
  },
  {
    id: 'runner',
    required: true,
    // Declared, not discovered: the runner reaches for both on every turn, and
    // declaring them moves a mid-turn crash to a start-up line.
    summary: 'the agent loop: one turn, its tool calls, and the chain it emits through',
    needs: ['llm', 'tools'],
  },
  {
    id: 'compaction',
    required: false,
    summary: 'context compaction — off means the context grows unbounded',
    needs: ['llm'],
  },
  {
    id: 'markdown',
    required: false,
    // In the conversation GROUP because it reads what the other two write: the
    // transcript it renders is the message array's visible face.
    summary: 'assistant markdown normalization — off means raw text reaches the viewport',
    needs: [],
  },
  {
    id: 'extern',
    required: false,
    // In the tools GROUP because it shares the catalogue: the surface decides what
    // to advertise from both, so they are one path.
    summary: 'the external tool catalogue (MCP) — off means plugin tools are unavailable',
    needs: ['tools'],
  },
  {
    id: 'hitl',
    required: false,
    summary: 'human approval for shell commands — off means commands run unchecked',
    needs: [],
  },
  {
    id: 'shell',
    required: false,
    summary: 'the shell tool — off means shell::exec is unavailable',
    needs: [],
  },
  {
    id: 'prompt',
    required: false,
    summary: 'system-prompt assembly, including AGENTS.md / CLAUDE.md',
    needs: [],
  },
  {
    id: 'session',
    required: false,
    summary: 'session history on disk — off means the transcript is not persisted',
    needs: [],
  },
]

/**
 * The groupings — modules that must move together, managed as one unit.
 *
 * A flat list is right until two modules share STATE. These do: the conversation
 * trio all read or rewrite the same message array, and the tool pair shares the
 * catalogue and the admitted set. Turning off compaction without knowing the
 * renderer reads the result does not produce "a session without compaction" — it
 * produces one whose transcript disagrees with its own context.
 *
 * The grouping is a CLAIM, so it is checked: `createSubManager` refuses to name a
 * module that is not registered.
 */
const GROUPS = [
  {
    id: 'conversation',
    summary: 'the context: what produces it, what shortens it, what renders it',
    members: ['llm', 'compaction', 'markdown'],
  },
  {
    id: 'tools',
    summary: 'the tool path: the catalogue, the advertise surface, and the router',
    members: ['tools', 'extern'],
  },
]

/**
 * Fill the registry.
 *
 * The modules are registered as DECLARATIONS with no behaviour attached — this
 * plugin says what the program is made of and how those parts relate. Binding a
 * declaration to the live object it names is the composition's job, because the
 * composition is what holds those objects; a manager that tried to build them
 * would need the config, the workspace and the plugin hub, and would stop being
 * replaceable the moment it did.
 */
export default function coreManager({ modules, log, group }) {
  for (const spec of MODULES) {
    modules.register({
      meta: {
        id: spec.id,
        required: spec.required,
        summary: spec.summary,
        ...(spec.needs.length > 0 ? { needs: spec.needs } : {}),
      },
      // A declaration carries no capability. `get(id)` returns undefined for
      // these, which is honest: nothing has been bound yet, and a placeholder
      // object would let a consumer believe it had the real thing.
      api: undefined,
    })
  }

  // The groups are declared THROUGH the host, which checks the members exist — so
  // a claim about the module set is verified against the set, not asserted in a
  // comment and hoped for.
  for (const g of GROUPS) group(g)

  const required = MODULES.filter((m) => m.required).length
  log(
    'info',
    `coreManager: registered ${MODULES.length} modules (${required} required) in ${GROUPS.length} groups`,
  )
}
