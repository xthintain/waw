// config/index.ts — resolve AppConfig from env + config.json. Single responsibility.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { LlmReasoningEffort, LlmWireFormat, ReasoningDialect } from '@waw/llm-compat'
import { normalizeWireFormat, parseReasoningDialect, wireForModel } from '@waw/llm-compat'
import { parsePluginServer } from '../plugin-hub/store.js'
import type { PluginServer } from '../plugin-hub/types.js'
import {
  activeProvider,
  modelForcesNonChatWire,
  readProviders,
  repairIllegalAliasEntries,
  repairDuplicateAliasModels,
  writeProviders,
} from './provider-choices.js'
import { DEFAULT_OUTPUT_STYLE, isOutputStyle, type OutputStyleId } from './output-style.js'
import type { ThemeMode } from '../theme.js'

export interface AppConfig {
  stub: boolean
  workspaceRoot: string
  configDir: string
  /** Where installed skill books live (default: `<configDir>/skills`). */
  skillsDir: string
  /**
   * Default reply layout. The model may switch for one reply when the user names
   * a layout in the conversation; absent/unknown values read as `concise`.
   *
   * Optional so test fixtures and older callers can omit it; `loadConfig` always
   * fills it in, and prompt assembly falls back to the same default.
   */
  outputStyle?: OutputStyleId
  /**
   * Palette to draw with. `auto` asks the terminal for its background (OSC 11)
   * at boot and falls back to dark when it does not answer.
   */
  theme?: ThemeMode | 'auto'
  llm: {
    apiKey?: string
    baseUrl?: string
    model: string
    wireFormat: LlmWireFormat
    temperature: number
    reasoningEffort: LlmReasoningEffort
    /**
     * 模型上显式配置的推理方言；`auto` 按 wire + host 推断。桌面把模型的
     * 「推理方言」随 `/llm` 推下来，工作流嵌套跑用的是同一份 cfg。
     */
    reasoningDialect?: ReasoningDialect | 'auto'
    contextTokens: number
    /** Automatic context compaction (default true). */
    autoCompact?: boolean
    /** Fraction of `contextTokens` that triggers a pass (default 0.85). */
    compactThreshold?: number
  }
  shellPolicy: { whitelist: string[]; blacklist: string[] }
  /**
   * Background tasks.
   *
   * `foregroundMs` is the longest a tool call may WAIT — not how long the
   * process may live, and not merely a default: a model-supplied `timeoutMs`
   * can shorten this, never extend it. On expiry the command is detached into a
   * task, so a long build stops costing a conversation turn. `maxMs` is the
   * separate, much larger ceiling after which a detached process is killed, so
   * nothing hangs around forever.
   */
  tasks: {
    foregroundMs: number
    maxMs: number
  }
  /**
   * Tool names the user listed by hand. A match asks before the tool runs.
   * Empty means every tool runs.
   */
  toolBlacklist: string[]
  /** Plugin ecosystem settings. */
  plugins: {
    /** File the ecosystem records what it knows (absolute). */
    storePath: string
    /** Plugin ids to start during boot rather than on first use. */
    autoLoad: string[]
    /** Servers declared in config.json, already parsed. */
    servers: PluginServer[]
    /**
     * UI plugin FILES the user switched off, by name.
     *
     * A file, not a server: a UI plugin has no `enabled` flag to flip, so the only
     * way to keep one off across a restart is to remember its name and not import
     * it. Without this list the registry's switch would look like it worked and
     * come back on the next boot — the worst kind of switch.
     */
    disabledPlugins: string[]
  }
}

export function resolveConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.TUI_CONFIG_DIR?.trim() || join(homedir(), '.waw', 'tui')
}

/**
 * The kernel's workspace: where `.waw/plans`, `.waw/goals` and the rest of the
 * session-scoped mechanism state live.
 *
 * `WAW_WS_ROOT` and `process.cwd()` are right for a terminal or the repo's
 * `tui/`, but an INSTALLED desktop host runs from the host bundle — a directory
 * the installer replaces wholesale. Using it as the state root scattered plans
 * across installs and deleted them on every update: a plan written before an
 * update vanished, and pursuit then saw a session with no plan and stopped.
 * A bundle is recognisable by its manifest; its state belongs beside the config,
 * which `TUI_CONFIG_DIR` already relocates as one unit.
 */
export function resolveWorkspaceRoot(
  env: NodeJS.ProcessEnv = process.env,
  configDir: string = resolveConfigDir(env),
): string {
  const override = env.WAW_WS_ROOT?.trim()
  if (override) return override
  if (existsSync(join(process.cwd(), 'host-bundle.json'))) return join(configDir, 'workspace')
  return process.cwd()
}

/** Skill-book root: `WAW_TUI_SKILLS_DIR`, else `<configDir>/skills`. */
export function resolveSkillsDir(
  env: NodeJS.ProcessEnv = process.env,
  configDir: string = resolveConfigDir(env),
): string {
  return env.WAW_TUI_SKILLS_DIR?.trim() || join(configDir, 'skills')
}

interface LlmFileShape {
  /** The provider in force, by id, when the file holds a catalogue. */
  active?: string
  /** The catalogue the panel writes: several providers, one of them active. */
  providers?: unknown[]
  apiKey?: string
  baseUrl?: string
  model?: string
  wireFormat?: LlmWireFormat
  temperature?: number
  reasoningEffort?: LlmReasoningEffort
  reasoningDialect?: string
  contextTokens?: number
  autoCompact?: boolean
  compactThreshold?: number
}

interface ShellPolicyFileShape {
  whitelist?: string[]
  blacklist?: string[]
}

/**
 * The plugin ecosystem's settings. `servers` is the declared catalogue — the
 * same shape the plugin store persists, so a server can be declared here or
 * imported later without either path being special.
 */
interface PluginsFileShape {
  /** Where the ecosystem records what it knows (default: `<configDir>/plugins.json`). */
  storePath?: string
  /** Start these plugin ids during boot instead of waiting for a `tool::load`. */
  autoLoad?: string[]
  /** Servers declared straight in the config. */
  servers?: unknown[]
  /** UI plugin files to leave switched off. */
  disabledPlugins?: string[]
}

interface PermissionsFileShape {
  toolBlacklist?: string[]
}

interface TasksFileShape {
  /** Foreground budget for one tool call, in ms. */
  foregroundMs?: number
  /** Hard ceiling for a detached task, in ms (0 disables). */
  maxMs?: number
}

interface FileShape {
  outputStyle?: string
  /** 'dark' | 'light' | 'auto' — which palette to draw with. */
  theme?: string
  llm?: LlmFileShape
  shellPolicy?: ShellPolicyFileShape
  permissions?: PermissionsFileShape
  plugins?: PluginsFileShape
  tasks?: TasksFileShape
}

/**
 * Everything `/config` may change, in one shape.
 *
 * Split by WHEN it can take effect, because that is the honest part of the answer the
 * panel has to give: the shell is resolved per tool call and the leading/theme per
 * frame, while the provider and the compaction policy belong to the kernel and are
 * read at the start of the next run — rebuilding the kernel to apply them at once
 * would recreate the plugin hub and orphan every plugin child process.
 */
export interface ConfigPatch {
  /**
   * Shell to run `shell::exec` under — a name the panel offers, or an absolute path.
   *
   * An absolute path is honoured rather than rejected: the panel's cycle is a
   * convenience, and a user whose shell is not on it still needs a way to say so.
   * `agent/shell-target.ts` is where a name becomes an executable and an argv.
   */
  shell?: string
  leading?: 1 | 1.5 | 2
  theme?: Record<string, string>
  /** Which palette variant to draw with ('auto' = detect, fall back to dark). */
  themeMode?: ThemeMode | 'auto'
  /**
   * Default reply layout. Read at prompt assembly time, so a switch applies to
   * the next run without rebuilding the kernel.
   */
  outputStyle?: OutputStyleId
  /**
   * The provider to put in force, BY ID — chosen from the catalogue the config file
   * already holds. Not a set of fields to merge: the panel chooses a provider, and
   * `model` belongs to `/model`. Editing a provider's fields is what the picker does
   * when ADDING one, and that writes the whole entry.
   */
  provider?: string
  contextTokens?: number
  autoCompact?: boolean
  compactThreshold?: number
  /** What to write to config.json, when the user asked for it to be kept. */
  persist?: Record<string, unknown>
}

/**
 * Merge a patch into the user's config.json, keeping everything else in it.
 *
 * The file is the user's — it holds their API key and whatever else they put there —
 * so this reads, merges one level into each named section, and writes the whole thing
 * back rather than emitting a fresh file from defaults. Keys this code does not know
 * about survive, which is what makes a hand-added field safe to keep.
 */
export function saveConfig(
  configDir: string,
  patch: Record<string, unknown>,
): { ok: true } | { ok: false; reason: string } {
  const path = join(configDir, 'config.json')
  let current: Record<string, unknown> = {}
  try {
    current = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
  } catch {
    /* no file yet, or unreadable: start from what we are about to write */
  }
  const next: Record<string, unknown> = { ...current }
  for (const [k, v] of Object.entries(patch)) {
    const had = next[k]
    next[k] =
      v && typeof v === 'object' && !Array.isArray(v) && had && typeof had === 'object'
        ? { ...(had as Record<string, unknown>), ...(v as Record<string, unknown>) }
        : v
  }
  try {
    mkdirSync(configDir, { recursive: true })
    writeFileSync(path, JSON.stringify(next, null, 2) + '\n', 'utf8')
    return { ok: true }
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.map((item) => String(item).trim()).filter(Boolean)
}

/** A known output style, or undefined so the caller can fall through. */
/** Narrow a config/env value to a theme mode ('auto' allowed). */
function themeMode(value: unknown): ThemeMode | 'auto' | undefined {
  return value === 'dark' || value === 'light' || value === 'auto' ? value : undefined
}

function outputStyle(value: unknown): OutputStyleId | undefined {
  return isOutputStyle(value) ? value : undefined
}

/** Read config.json if present; never throws on missing/parse error. */
function readFileConfig(configDir: string): FileShape {
  try {
    const text = readFileSync(join(configDir, 'config.json'), 'utf8')
    return JSON.parse(text) as FileShape
  } catch {
    return {}
  }
}

/**
 * The `llm` block AS THE FILE HOLDS IT — the catalogue, not the resolved entry.
 *
 * `loadConfig` answers "which provider is in force" and hands back a flat block, which
 * is what the kernel needs. The panel needs the opposite: the list, so it has something
 * to switch TO. Reading the catalogue out of the resolved config would only ever find
 * the one provider already running, which is the bug this exists to avoid.
 */
export function readLlmFileBlock(configDir: string): LlmFileShape {
  return readFileConfig(configDir).llm ?? {}
}

/**
 * One-shot catalogue repair for host startup. Not called from `loadConfig`
 * (tests and every hot path hit that). Writes only when the catalogue changed.
 */
export function repairPersistedProviders(configDir: string = resolveConfigDir()): {
  changed: boolean
} {
  const file = readFileConfig(configDir)
  if (!file.llm?.providers) return { changed: false }
  // Remove rows on the wrong wire first: an alias those rows carried is not a
  // duplicate, it is the same provider stored twice, and the surviving row owns
  // the name.
  const legal = repairIllegalAliasEntries(readProviders(file.llm))
  const repaired = repairDuplicateAliasModels(legal.list)
  if (!legal.changed && !repaired.changed) return { changed: false }
  const target = activeProvider(repaired.list)
  const saved = saveConfig(configDir, {
    llm: {
      ...writeProviders(repaired.list),
      ...(target?.model ? { model: target.model } : {}),
      ...(target?.baseUrl ? { baseUrl: target.baseUrl } : {}),
      ...(target?.wireFormat ? { wireFormat: target.wireFormat } : {}),
      ...(target?.apiKey ? { apiKey: target.apiKey } : {}),
    },
  })
  return { changed: saved.ok }
}

function num(v: string | undefined): number | undefined {
  return v == null ? undefined : Number(v)
}

/** Env wins over the file, which wins over the default. Negative is not a duration. */
function duration(
  envValue: string | undefined,
  fileValue: number | undefined,
  fallback: number,
): number {
  const fromEnv = envValue?.trim() ? Number(envValue) : undefined
  const value = fromEnv ?? fileValue
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return fallback
  return Math.floor(value)
}

/** Defaults for the background-task budgets, shared by loaders and test fixtures. */
export const DEFAULT_TASKS = { foregroundMs: 120_000, maxMs: 1_800_000 } as const

/** Soft threshold is always below the 90% hard limit. */
function thresholdFraction(v: number | undefined): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 0.85
  return Math.min(0.85, Math.max(0.1, v))
}

/**
 * The catalogue entry in force, or null when the file has no catalogue.
 *
 * A file may hold BOTH shapes (an older flat block plus a catalogue written later), so
 * the catalogue wins when it has an entry in force: it is the newer, more specific
 * statement of intent, and the flat block beside it is what the panel has not rewritten
 * yet. A catalogue whose `active` names nothing falls back to its first entry, because
 * a hand-edited file with a stale pointer must still start a session.
 */
function activeEntry(llm: LlmFileShape | undefined): {
  id: string
  baseUrl?: string
  apiKey?: string
  wireFormat?: LlmWireFormat
  model?: string
} | null {
  const list = llm?.providers
  if (!Array.isArray(list) || list.length === 0) return null
  const entries = list.filter(
    (v): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v),
  )
  if (entries.length === 0) return null
  const pick = entries.find((e) => e.id === llm?.active) ?? entries[0]!
  if (typeof pick.id !== 'string' || !pick.id) return null
  const wire = pick.wireFormat
  return {
    id: pick.id,
    ...(typeof pick.baseUrl === 'string' ? { baseUrl: pick.baseUrl } : {}),
    ...(typeof pick.apiKey === 'string' ? { apiKey: pick.apiKey } : {}),
    ...(wire === 'openai_chat' || wire === 'openai_responses' || wire === 'anthropic_messages'
      ? { wireFormat: wire }
      : {}),
    ...(typeof pick.model === 'string' ? { model: pick.model } : {}),
  }
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  configDir: string = resolveConfigDir(env),
): AppConfig {
  const file = readFileConfig(configDir)
  // The catalogue is resolved to the entry in force BEFORE anything else reads the
  // fields, so the rest of this function (and everything downstream) sees one provider
  // and never has to know a list exists.
  const chosen = activeEntry(file.llm)
  const model = env.WAW_LLM_MODEL?.trim() || chosen?.model || file.llm?.model || 'gpt-4o-mini'
  const storedWire = chosen?.wireFormat || file.llm?.wireFormat

  let wireFormat: LlmWireFormat = wireForModel(
    model,
    (env.WAW_LLM_WIRE_FORMAT?.trim() as LlmWireFormat | '') || storedWire || 'openai_chat',
  )
  let baseUrl = env.WAW_LLM_BASE_URL?.trim() || chosen?.baseUrl || file.llm?.baseUrl || undefined
  let apiKey = env.WAW_LLM_API_KEY?.trim() || chosen?.apiKey || file.llm?.apiKey || undefined

  // Hand-edited file: don't serve ccs-claude-* on a non-Anthropic wire. Prefer the
  // Anthropic row that already holds the alias. This process only — no disk write.
  if (
    modelForcesNonChatWire(model) &&
    storedWire &&
    normalizeWireFormat(storedWire) !== wireForModel(model, 'openai_chat') &&
    !env.WAW_LLM_BASE_URL?.trim()
  ) {
    const forced = wireForModel(model, 'openai_chat')
    const sibling = readProviders(file.llm ?? {}).providers.find(
      (p) => p.wireFormat === forced && p.model === model,
    )
    if (sibling) {
      wireFormat = forced
      if (sibling.baseUrl) baseUrl = sibling.baseUrl
      if (!env.WAW_LLM_API_KEY?.trim() && sibling.apiKey) apiKey = sibling.apiKey
    }
  }

  const reasoningEffort: LlmReasoningEffort =
    (env.WAW_LLM_REASONING_EFFORT?.trim() as LlmReasoningEffort | '') ||
    file.llm?.reasoningEffort ||
    'off'

  return {
    stub: !apiKey,
    workspaceRoot: resolveWorkspaceRoot(env, configDir),
    configDir,
    // One relocation rule for the whole ecosystem: TUI_CONFIG_DIR moves the
    // session files, plugins.json and skills together. WAW_TUI_SKILLS_DIR is the
    // escape hatch for a shared skill collection.
    skillsDir: resolveSkillsDir(env, configDir),
    // Valid env wins over a valid file value, which wins over the default. An
    // unknown word in either place falls through rather than breaking boot.
    theme: themeMode(env.WAW_TUI_THEME?.trim()) ?? themeMode(file.theme) ?? 'auto',
    outputStyle:
      outputStyle(env.WAW_OUTPUT_STYLE?.trim()) ??
      outputStyle(file.outputStyle) ??
      DEFAULT_OUTPUT_STYLE,
    llm: {
      apiKey,
      baseUrl,
      model,
      wireFormat,
      temperature: num(env.WAW_LLM_TEMPERATURE) ?? file.llm?.temperature ?? 0.7,
      reasoningEffort,
      reasoningDialect: parseReasoningDialect(
        env.WAW_LLM_REASONING_DIALECT?.trim() || file.llm?.reasoningDialect,
      ),
      contextTokens: num(env.WAW_LLM_CONTEXT_TOKENS) ?? file.llm?.contextTokens ?? 128_000,
      autoCompact: file.llm?.autoCompact ?? true,
      compactThreshold: thresholdFraction(file.llm?.compactThreshold),
    },
    shellPolicy: {
      whitelist: stringList(file.shellPolicy?.whitelist),
      // Only rules written in config.json. A missing list intercepts nothing.
      blacklist: stringList(file.shellPolicy?.blacklist),
    },
    tasks: {
      foregroundMs: duration(
        env.WAW_TASK_FOREGROUND_MS,
        file.tasks?.foregroundMs,
        DEFAULT_TASKS.foregroundMs,
      ),
      maxMs: duration(env.WAW_TASK_MAX_MS, file.tasks?.maxMs, DEFAULT_TASKS.maxMs),
    },
    toolBlacklist: stringList(file.permissions?.toolBlacklist),
    plugins: {
      // Defaults to the config dir, so the whole ecosystem lives beside the
      // session files and one TUI_CONFIG_DIR relocates all of it.
      storePath: file.plugins?.storePath?.trim() || join(configDir, 'plugins.json'),
      autoLoad: (file.plugins?.autoLoad ?? []).filter((x): x is string => typeof x === 'string'),
      servers: parseServerList(file.plugins?.servers),
      disabledPlugins: (file.plugins?.disabledPlugins ?? []).filter(
        (x): x is string => typeof x === 'string',
      ),
    },
  }
}

/** Servers declared in config.json — validated by the store's own parser. */
function parseServerList(raw: unknown): PluginServer[] {
  if (!Array.isArray(raw)) return []
  const out: PluginServer[] = []
  for (const entry of raw) {
    const s = parsePluginServer(entry)
    if (s) out.push(s)
  }
  return out
}
