/**
 * The bootstrap — the part that cannot be a plugin, and why.
 *
 * `coreManager` is a plugin so that the CORE is modifiable: new modules can be
 * added later without editing a privileged layer, and the manager itself can be
 * replaced. That works right up to the point where you ask who loads the manager.
 * Something must exist before any plugin does, and that something is this file.
 *
 * It is not a design failure — it is the fixed point of any self-hosting system.
 * `cli.tsx` already occupies the same position for the process (35 lines that
 * call `render(<App/>)`); this is the same idea one level in.
 *
 * WHAT IS IRREDUCIBLE, AND WHY EACH PART IS
 *
 *   1. Scan the plugin directory.   Something must find the manager.
 *   2. Build an EMPTY registry.     A registry must exist before it can be filled.
 *   3. Ask the manager to fill it.  The manager is what knows the module set.
 *   4. Catch the manager failing.   A broken manager must not brick the program.
 *
 * Everything else is a plugin's job. In particular this file does NOT decide what
 * modules exist, what is required, or what order they come in — all of that is the
 * manager's, which is exactly the property that makes the core modifiable.
 *
 * THE FALLBACK IS NOT OPTIONAL
 *
 * A plugin the user can install is a plugin the user can break, and a program whose
 * boot depends on a plugin boots only as reliably as that plugin. So step 4 is a
 * real branch, not a formality: if the manager is absent, throws, or leaves the
 * registry invalid, the built-ins are registered directly and the program runs.
 * The failure is REPORTED, never silent — a session quietly missing its manager
 * would be one whose behaviour nobody could explain.
 */
import { ModuleRegistry } from './registry.js'
import type { Module } from './module.js'

/** What the manager is handed. Deliberately tiny — see the note in `module.ts`. */
export interface CoreManagerApi {
  /** The registry to fill. Empty when this is called. */
  readonly modules: ModuleRegistry
  /**
   * Declare a group of modules that must be managed as a unit.
   *
   * A METHOD rather than a field on each module, because a grouping is a claim
   * about the SET — "these share state" — and no single module can make it alone.
   * The manager checks the members exist before declaring, so a group naming a
   * module nobody registered is refused at boot rather than drawn as a partly
   * fictional row.
   */
  group(spec: { id: string; summary: string; members: string[] }): void
  /** Where the manager reports. */
  log(level: 'debug' | 'info' | 'warn' | 'error', message: string): void
}

/**
 * A manager: something that fills the registry.
 *
 * The shape of a plugin's default export, minus the UI — a manager need not draw
 * anything. It returns nothing: filling the registry IS the effect, and a return
 * value would invite treating it as a result to check, when the registry is.
 */
export type CoreManagerFactory = (api: CoreManagerApi) => void | Promise<void>

export interface BootstrapDeps {
  /**
   * Load the manager, or return `undefined` when there is none.
   *
   * Injected rather than imported so this file never depends on the plugin
   * loader — the same structural-view rule everything else follows, and it lets a
   * test drive the absent and throwing cases without a filesystem.
   */
  loadManager: () => Promise<CoreManagerFactory | undefined>
  /** Register the built-ins directly. The fallback, and the only other way in. */
  registerFallback: (registry: ModuleRegistry) => void
  /** Where a failure is reported. A boot that degraded silently is the one outcome to avoid. */
  onDegraded?: (reason: string) => void
}

export interface BootResult {
  registry: ModuleRegistry
  /** `manager` when the plugin filled it, `fallback` when it could not. */
  via: 'manager' | 'fallback'
  /** Why the fallback was used. Empty when `via === 'manager'`. */
  reason: string
  /**
   * Whether the reason is worth TELLING anyone.
   *
   * A manager that was never installed is not a degradation — it is the normal
   * state of a program nobody configured, and announcing it on every first run
   * would be noise that trains people to ignore the message. A manager that is
   * present and broken IS worth saying: it means the file the user edited is not
   * the file that ran, which they cannot deduce from the program working.
   */
  noteworthy: boolean
  /** What the manager logged while filling the registry. */
  log: string[]
  /** The groupings the manager declared, in declaration order. */
  groups: ModuleGroupSpec[]
}

/** A group of modules managed as a unit. */
export interface ModuleGroupSpec {
  id: string
  summary: string
  members: string[]
}

/**
 * Build the module registry: the manager if it works, the built-ins if it does not.
 *
 * This does NOT call `initAll` / `startAll` — bringing modules up is the caller's
 * decision, because a caller that only wants to inspect the set (a test, a
 * `--modules` flag) should not start anything.
 */
export async function bootstrap(deps: BootstrapDeps): Promise<BootResult> {
  const registry = new ModuleRegistry()
  // Collected here rather than pushed into `registry.log()`: that method returns a
  // COPY, so pushing to it would discard the line — and a manager's report is the
  // only account of what it did.
  const lines: string[] = []
  const log = (level: 'debug' | 'info' | 'warn' | 'error', message: string) =>
    lines.push(`${level}: ${message}`)
  // The manager's groupings, collected as it declares them.
  const groups: ModuleGroupSpec[] = []

  const fallback = (reason: string, noteworthy = true): BootResult => {
    // Registered into a FRESH registry: a manager that filled half of one before
    // throwing would otherwise leave its partial set behind, and the fallback
    // would add to it — producing a module set that is neither the manager's nor
    // the built-ins', which nothing could reason about.
    const clean = new ModuleRegistry()
    deps.registerFallback(clean)
    if (noteworthy) deps.onDegraded?.(reason)
    // No groups on the fallback path: the built-in wire-up makes no claims about
    // grouping, and inventing them here would be a second opinion about a fact
    // that belongs to the manager.
    return { registry: clean, via: 'fallback', reason, noteworthy, log: [...lines], groups: [] }
  }

  let factory: CoreManagerFactory | undefined
  try {
    factory = await deps.loadManager()
  } catch (err) {
    return fallback(`the core manager could not be loaded: ${describe(err)}`)
  }

  // NOT noteworthy: nothing was configured, so nothing is wrong. This is the
  // ordinary first-run state, and reporting it would make every fresh install
  // open with a message about a file that was never supposed to exist.
  if (!factory) return fallback('no core manager is installed', false)

  try {
    await factory({
      modules: registry,
      log,
      group: (spec) => {
        // Checked HERE, where it can still be fixed cheaply. A group naming a
        // module nobody registered would draw as a partly fictional row in
        // `/modules`, and nothing would say which entry was the lie.
        for (const m of spec.members) {
          if (!registry.has(m)) {
            throw new Error(`group ${spec.id} names a module that is not registered: ${m}`)
          }
        }
        groups.push({ id: spec.id, summary: spec.summary, members: [...spec.members] })
      },
    })
  } catch (err) {
    return fallback(`the core manager failed: ${describe(err)}`)
  }

  // A manager that ran but registered NOTHING has not done its job, and treating
  // an empty registry as success would produce a program with no modules at all —
  // the loudest possible failure reported as silence.
  if (registry.list().length === 0) {
    return fallback('the core manager registered no modules')
  }

  // The required rule is checked HERE, at the one moment it can still be fixed
  // cheaply. A manager that disabled something the program cannot run without is
  // not a degraded mode — it is a set that will fail later, further from the
  // cause.
  const issues = registry.validate()
  if (issues.length > 0) {
    return fallback(
      `the core manager produced an unusable set: ${registry.explain(issues).join('; ')}`,
    )
  }

  return { registry, via: 'manager', reason: '', noteworthy: false, log: [...lines], groups }
}

/** A failure's message, without assuming it is an Error. */
function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Convenience: a factory from a list of modules, for a manager that is just data. */
export function managerFrom(modules: Module<unknown>[]): CoreManagerFactory {
  return ({ modules: registry }) => {
    for (const m of modules) registry.register(m)
  }
}
