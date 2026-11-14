/**
 * User edits to a built-in tool's `usage` note.
 *
 * The note is the half of a definition that says WHEN to reach for a tool, so
 * it is the half a user is most likely to want to word differently — and it is
 * compiled into each tool file, where an edit would be lost on the next build.
 * This store keeps the user's version outside the source tree, keyed by tool
 * name, and `toolDescription()` resolves against it, so the edit reaches the
 * provider on the next run without touching the definition itself (which still
 * carries the default for "restore").
 *
 * Only built-in definitions are eligible: an MCP or plugin tool can take the
 * same name later, and inheriting a stranger's note would be worse than having
 * none. The caller passes `source`, and anything but `builtin` keeps its own
 * text.
 *
 * A broken file is quarantined and the defaults are used: a note is guidance,
 * not state the program depends on, and refusing to boot over it would be the
 * wrong trade.
 */
import { readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'

import { writeJsonAtomic } from '../plugins/session-file.js'

/** `{version:1, usage:{ [toolName]: text }}` — a flat map, one file per user. */
export interface ToolGuidanceFile {
  version: 1
  usage: Record<string, string>
}

const FILE_NAME = 'tool-guidance.json'

let overrides = new Map<string, string>()
let loadedDir: string | null = null
/** Saves are whole-file rewrites; chaining them keeps two writers off one tmp path. */
let writeChain: Promise<void> = Promise.resolve()

export function guidanceFilePath(configDir: string): string {
  return join(configDir, FILE_NAME)
}

/**
 * Load the overrides for this config directory.
 *
 * Synchronous on purpose: the first serialization of a run can happen before any
 * `await` resumes (tool listing at boot), and reading async here would let a
 * tool be advertised with the default note and only the next call see the edit.
 * Idempotent — `kernelFeed` calls it once per process, but a second call with the
 * same directory is a no-op rather than a re-read.
 */
export function configureGuidanceStore(configDir: string): void {
  if (loadedDir === configDir) return
  loadedDir = configDir
  overrides = readOverrides(guidanceFilePath(configDir))
}

/**
 * The note the model should see: the user's override for a built-in tool, else
 * the definition's own. Trims both, because a note that is only whitespace is
 * no note at all (the settings audit counts it as missing).
 */
export function effectiveUsage(
  name: string,
  fallback?: string,
  source?: string,
): string | undefined {
  const base = fallback?.trim()
  if (source && source !== 'builtin') return base || undefined
  const override = overrides.get(name)?.trim()
  if (override) return override
  return base || undefined
}

export function hasGuidanceOverride(name: string): boolean {
  return overrides.has(name)
}

/**
 * Save (or clear, with an empty note) one tool's override.
 *
 * The in-memory map changes first and the file second: the process that asked
 * sees its edit immediately, and a disk failure is reported to that caller
 * instead of leaving the screen claiming a save that a restart would drop.
 */
export async function saveGuidanceOverride(
  configDir: string,
  name: string,
  usage: string,
): Promise<void> {
  const text = usage.trim()
  if (text) overrides.set(name, text)
  else overrides.delete(name)

  const file = guidanceFilePath(configDir)
  const snapshot = snapshotOf(overrides)
  writeChain = writeChain.then(
    () => writeJsonAtomic(file, snapshot),
    // A previous failure must not poison every later save.
    () => writeJsonAtomic(file, snapshot),
  )
  await writeChain
}

/** Test hook: forget both the map and which directory it came from. */
export function resetGuidanceStore(): void {
  overrides = new Map()
  loadedDir = null
  writeChain = Promise.resolve()
}

function snapshotOf(map: Map<string, string>): ToolGuidanceFile {
  const usage: Record<string, string> = {}
  for (const [name, text] of map) usage[name] = text
  return { version: 1, usage }
}

function readOverrides(file: string): Map<string, string> {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (err) {
    // Missing is the normal first run; anything else is worth one line, because
    // the user's edits will silently not apply.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      warn(`cannot read ${file}: ${errText(err)}`)
    }
    return new Map()
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    quarantine(file)
    return new Map()
  }

  const usage = isRecord(parsed) ? parsed.usage : undefined
  if (!isRecord(usage)) {
    quarantine(file)
    return new Map()
  }

  const map = new Map<string, string>()
  for (const [name, value] of Object.entries(usage)) {
    if (typeof value !== 'string') continue
    const note = value.trim()
    if (note) map.set(name, note)
  }
  return map
}

function quarantine(file: string): void {
  try {
    renameSync(file, `${file}.corrupt-${Date.now()}`)
  } catch {
    /* best-effort: the defaults are what the session continues with */
  }
  warn(`${file} is not a guidance file; using the built-in notes`)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** stderr only, one line, never a bare console: this module also runs in the CLI. */
function warn(message: string): void {
  process.stderr.write(`[tool-guidance] ${message}\n`)
}
