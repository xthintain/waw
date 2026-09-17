// config/index.ts — resolve AppConfig from env + config.json. Single responsibility.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { LlmReasoningEffort, LlmWireFormat } from '@waw/llm-compat'
import { DEFAULT_BLACKLIST } from '../agent/shell-policy.js'
import { parsePluginServer } from '../plugin-hub/store.js'
import type { PluginServer } from '../plugin-hub/types.js'

export interface AppConfig {
  stub: boolean
  workspaceRoot: string
  configDir: string
  llm: {
    apiKey?: string
    baseUrl?: string
    model: string
    wireFormat: LlmWireFormat
    temperature: number
    reasoningEffort: LlmReasoningEffort
    contextTokens: number
  }
  shellPolicy: { whitelist: string[]; blacklist: string[] }
  /** Plugin ecosystem settings. */
  plugins: {
    /** File the ecosystem records what it knows (absolute). */
    storePath: string
    /** Plugin ids to start during boot rather than on first use. */
    autoLoad: string[]
    /** Servers declared in config.json, already parsed. */
    servers: PluginServer[]
  }
}

export function resolveConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.TUI_CONFIG_DIR?.trim() || join(homedir(), '.waw', 'tui')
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
  contextTokens?: number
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
}

interface FileShape {
  llm?: LlmFileShape
  shellPolicy?: ShellPolicyFileShape
  plugins?: PluginsFileShape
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
  /** `pwsh` | `cmd` | `bash` (Windows); elsewhere the shell is /bin/sh. */
  shell?: string
  leading?: 1 | 1.5 | 2
  theme?: Record<string, string>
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

function num(v: string | undefined): number | undefined {
  return v == null ? undefined : Number(v)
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

  const wireFormat: LlmWireFormat =
    (env.WAW_LLM_WIRE_FORMAT?.trim() as LlmWireFormat | '') ||
    chosen?.wireFormat ||
    file.llm?.wireFormat ||
    'openai_chat'

  const reasoningEffort: LlmReasoningEffort =
    (env.WAW_LLM_REASONING_EFFORT?.trim() as LlmReasoningEffort | '') ||
    file.llm?.reasoningEffort ||
    'off'

  const apiKey = env.WAW_LLM_API_KEY?.trim() || chosen?.apiKey || file.llm?.apiKey || undefined

  return {
    stub: !apiKey,
    workspaceRoot: env.WAW_WS_ROOT?.trim() || process.cwd(),
    configDir,
    llm: {
      apiKey,
      baseUrl: env.WAW_LLM_BASE_URL?.trim() || chosen?.baseUrl || file.llm?.baseUrl || undefined,
      model: env.WAW_LLM_MODEL?.trim() || chosen?.model || file.llm?.model || 'gpt-4o-mini',
      wireFormat,
      temperature: num(env.WAW_LLM_TEMPERATURE) ?? file.llm?.temperature ?? 0.7,
      reasoningEffort,
      contextTokens: num(env.WAW_LLM_CONTEXT_TOKENS) ?? file.llm?.contextTokens ?? 128_000,
    },
    shellPolicy: {
      whitelist: file.shellPolicy?.whitelist ?? [],
      blacklist: file.shellPolicy?.blacklist
        ? [...file.shellPolicy.blacklist]
        : [...DEFAULT_BLACKLIST],
    },
    plugins: {
      // Defaults to the config dir, so the whole ecosystem lives beside the
      // session files and one TUI_CONFIG_DIR relocates all of it.
      storePath: file.plugins?.storePath?.trim() || join(configDir, 'plugins.json'),
      autoLoad: (file.plugins?.autoLoad ?? []).filter((x): x is string => typeof x === 'string'),
      servers: parseServerList(file.plugins?.servers),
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
