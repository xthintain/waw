/**
 * Headless TUI kernel session for desktop (and other non-Ink hosts).
 * Wraps `kernelFeed` + core module bootstrap + UI-plugin loader — same stack as
 * `app.tsx`, without Ink. Plugin UI half is evaluated in the browser; this
 * process owns tools / modules / MCP (`api.capabilities.tools|modules|servers`).
 */
import { existsSync, readFileSync } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import { bootstrap } from '../core/bootstrap.js'
import { loadCoreManager } from '../core/manager-loader.js'
import { loadConfig, saveConfig, type AppConfig } from '../config/index.js'
import { kernelFeed, type Feed } from '../feed/feed.js'
import type { AgentEvent } from '../feed/events.js'
import {
  loadPlugins,
  pluginFilePath,
  type PluginControl,
  type PluginEntry,
} from '../plugin/loader.js'
import { createHeadlessPluginHost } from '../plugin/host.js'
import { EMPTY_MODULE_HANDLE } from '../plugin/loader.js'
import { EMPTY_TOOL_HANDLE } from '../plugin/tool-handle.js'
import { setSlashScanner } from '../plugin/slash-scan-bridge.js'
import {
  createPluginLogStore,
  type PluginLogEntry,
  type PluginLogFilter,
  type PluginLogInput,
} from '../plugin/plugin-log.js'
import type { TaskRegistry } from '../agent/task-registry.js'
import type {
  BdyNetdiskPort,
  HostRestartPort,
  NativeShellJobPort,
  NativeToolPort,
  TreePort,
} from '../agent/desktop-ports/types.js'
import { existingDesktopPluginDirs } from './desktop-plugins.js'

export type HostSession = {
  feed: Feed
  ready: Promise<void>
  /** Loader control once ready; null until boot finishes or if load failed. */
  plugins: () => PluginControl | null
  /** Absolute source text for FE UI-half dynamic import. */
  pluginSource(
    name: string,
  ): { ok: true; name: string; source: string } | { ok: false; reason: string }
  /**
   * Serve a file from a known plugin directory (plugin entry or sibling helper).
   * Used by the browser UI half as real ESM so relative imports resolve.
   */
  pluginModule(
    file: string,
  ): { ok: true; file: string; body: string; contentType: string } | { ok: false; reason: string }
  pluginFiles(): PluginEntry[]
  pluginLogs(filter?: PluginLogFilter): PluginLogEntry[]
  appendPluginLog(entry: PluginLogInput): PluginLogEntry
  clearPluginLogs(): void
  setPluginEnabled(name: string, enabled: boolean): Promise<{ ok: boolean; reason?: string }>
  reloadPlugin(name: string): Promise<{ ok: boolean; reason?: string }>
  subscribe(cb: (e: AgentEvent) => void): () => void
  permissions(): { shellBlacklist: string[]; toolBlacklist: string[] }
  setPermissions(next: { shellBlacklist?: string[]; toolBlacklist?: string[] }): {
    ok: boolean
    reason?: string
  }
  dispose(): Promise<void>
}

/** Desktop host: a whitelist does not deny commands. An empty blacklist intercepts nothing. */
export function loadDesktopConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const cfg = loadConfig(env)
  cfg.shellPolicy.whitelist = []
  return cfg
}

export function createHostSession(
  config?: AppConfig,
  ports: {
    /**
     * The host's bdy-core view. Passed in rather than built here because the
     * child is created by the host entry — one child per host, shared by the
     * netdisk tools, the timeline and the settings routes.
     */
    bdy?: BdyNetdiskPort
    /** The host's Rust tool runtime, when it owns a waw-tools child. */
    nativeTools?: NativeToolPort
    /** Native shell jobs, when the host routes shell execution to waw-tools. */
    nativeShell?: NativeShellJobPort
    /** The host's engineering-tree view, for `cmd::tree::*`. */
    tree?: TreePort
    /**
     * The host's self-restart control, for `host::restart`. Only the HTTP host
     * passes one: it is the process a detached supervisor can replace.
     */
    hostRestart?: HostRestartPort
    /**
     * Archive lookup over the host's meta cache. Optional so an embedding that
     * has no cache (and therefore no archive state) simply gets an empty set.
     */
    archivedSessions?: () => Set<string>
  } = {},
): HostSession {
  const cfg = config ?? loadDesktopConfig()
  // agent-desktop / http-host always uses the full desktop-native tool surface.
  // Both optional ports are injected: archive state lives in the host's meta
  // cache (SQLite), which the agent layer must not import, and the bdy child
  // belongs to whoever also shuts it down.
  const feed = kernelFeed(cfg, {
    mode: 'desktop',
    ...(ports.bdy ? { bdy: ports.bdy } : {}),
    ...(ports.nativeTools ? { nativeTools: ports.nativeTools } : {}),
    ...(ports.nativeShell ? { nativeShell: ports.nativeShell } : {}),
    ...(ports.tree ? { tree: ports.tree } : {}),
    ...(ports.hostRestart ? { hostRestart: ports.hostRestart } : {}),
    ...(ports.archivedSessions ? { archivedSessions: ports.archivedSessions } : {}),
  })
  const pluginLog = createPluginLogStore({
    filePath: join(cfg.configDir, 'logs', 'plugins.jsonl'),
  })
  let pluginControl: PluginControl | null = null
  let pluginsDispose: (() => void) | null = null

  const ready = (async () => {
    const dir = join(cfg.configDir, 'plugins')
    const boot = await bootstrap({
      loadManager: () => loadCoreManager(dir),
      registerFallback: (r) => feed.registerBuiltinModules?.(r),
    })
    feed.adoptModules?.(boot.registry, {
      via: boot.via,
      reason: boot.reason,
      groups: boot.groups,
    })

    // Checkout first, then the installed extras copy (see desktop-plugins.ts).
    const bundled = existingDesktopPluginDirs()
    pluginLog.log({
      level: 'info',
      stage: 'discover',
      message: `host plugin discovery starting (userDir=${dir}, bundled=${bundled.length})`,
      detail: JSON.stringify({ dir, bundled }),
    })
    const host = createHeadlessPluginHost()
    const res = await loadPlugins({
      dir,
      ...(bundled.length > 0 ? { extraDirs: bundled } : {}),
      host,
      disabled: cfg.plugins.disabledPlugins,
      logger: pluginLog,
      servers: () => feed.pluginServers?.() ?? [],
      addServer: (draft) =>
        feed.addPlugin?.(draft) ?? Promise.resolve({ ok: false, reason: 'no hub' }),
      modules: (name) => feed.pluginModules?.(name) ?? EMPTY_MODULE_HANDLE,
      // Same bundle the TUI hands in: the host owns the kernel, so a plugin's
      // sections and event subscription work identically in both modes.
      services: (name) => ({
        ...feed.pluginServices?.(name),
        events: {
          on: (type, fn) =>
            feed.subscribe((e) => {
              if (type === '*' || e.type === type) fn(e)
            }),
        },
      }),
      tools: (name) => feed.pluginTools?.(name) ?? EMPTY_TOOL_HANDLE,
      removeStages: (name) => feed.dropPluginStages?.(name),
      removeServers: (name) => {
        feed.dropPluginServers?.(name)
      },
      // Host owns kernel halves; UI/extras run in the browser against the same file.
      capabilities: { tools: true, modules: true, servers: true, ui: false, extras: false },
    })
    pluginControl = res.control
    setSlashScanner(() => res.control.scanSlash())
    pluginsDispose = res.dispose
    for (const f of res.failed) {
      process.stderr.write(`[tui-host] plugin ${f.file} failed: ${f.error}\n`)
    }
    // A plugin's declared servers are persisted with it. Uninstalling a plugin
    // leaves nothing to unload, so without this its rows outlive it — forever,
    // in a list that has no tool behind them.
    const orphaned = feed.pruneOrphanPluginServers?.(res.control.list().map((e) => e.name))
    if (orphaned && orphaned.length > 0) {
      process.stderr.write(
        `[tui-host] dropped servers of uninstalled plugins: ${orphaned.join(', ')}\n`,
      )
    }
    pluginLog.log({
      level: res.failed.length > 0 ? 'warn' : 'info',
      stage: 'discover',
      message: `host plugin boot finished (loaded=${res.loaded.length}, disabled=${res.disabled.length}, failed=${res.failed.length})`,
      detail: JSON.stringify({
        loaded: res.loaded,
        disabled: res.disabled,
        failed: res.failed.map((f) => f.file),
        orphaned: orphaned ?? [],
      }),
    })
    if (res.loaded.length > 0) {
      process.stderr.write(`[tui-host] plugins loaded: ${res.loaded.join(', ')}\n`)
    }
  })()

  function persistDisabled(): { ok: true } | { ok: false; reason: string } {
    if (!pluginControl) return { ok: false, reason: 'plugin loader not ready' }
    const off = pluginControl
      .list()
      .filter((e) => e.state === 'disabled')
      .map((e) => e.name)
    return saveConfig(cfg.configDir, { plugins: { disabledPlugins: off } })
  }

  function cleanList(value: string[] | undefined): string[] | undefined {
    if (!value) return undefined
    return value.map((item) => item.trim()).filter(Boolean)
  }

  return {
    feed,
    ready,
    permissions: () => ({
      shellBlacklist: [...cfg.shellPolicy.blacklist],
      toolBlacklist: [...cfg.toolBlacklist],
    }),
    setPermissions(next) {
      const shellBlacklist = cleanList(next.shellBlacklist)
      const toolBlacklist = cleanList(next.toolBlacklist)
      if (shellBlacklist) cfg.shellPolicy.blacklist = shellBlacklist
      if (toolBlacklist) cfg.toolBlacklist = toolBlacklist
      const saved = saveConfig(cfg.configDir, {
        ...(shellBlacklist ? { shellPolicy: { blacklist: shellBlacklist } } : {}),
        ...(toolBlacklist ? { permissions: { toolBlacklist } } : {}),
      })
      if (!saved.ok) return saved
      return { ok: true }
    },
    plugins: () => pluginControl,
    pluginFiles: () => pluginControl?.list() ?? [],
    pluginLogs: (filter) => pluginLog.query(filter),
    appendPluginLog: (entry) => pluginLog.ingest(entry),
    clearPluginLogs: () => pluginLog.clear(),
    pluginSource(name) {
      const row = pluginControl?.list().find((e) => e.name === name)
      if (!row) {
        const reason = `no plugin named "${name}"`
        pluginLog.log({
          level: 'warn',
          stage: 'resolve',
          plugin: name,
          message: `pluginSource miss: ${reason}`,
        })
        return { ok: false, reason }
      }
      const filePath = pluginFilePath(row)
      try {
        const source = readFileSync(filePath, 'utf8')
        pluginLog.log({
          level: 'info',
          stage: 'resolve',
          plugin: name,
          message: `pluginSource hit for ${name} (${Buffer.byteLength(source, 'utf8')} bytes)`,
          detail: JSON.stringify({
            file: row.file,
            dir: row.dir,
            bytes: Buffer.byteLength(source, 'utf8'),
          }),
        })
        return { ok: true, name, source }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err)
        pluginLog.log({
          level: 'error',
          stage: 'resolve',
          plugin: name,
          message: `pluginSource read failed for ${name}: ${reason}`,
          detail: err instanceof Error && err.stack ? err.stack : reason,
        })
        return { ok: false, reason }
      }
    },
    pluginModule(file) {
      const base = basename(file)
      if (
        !base ||
        base !== file ||
        base.includes('..') ||
        file.includes('/') ||
        file.includes('\\')
      ) {
        pluginLog.log({
          level: 'warn',
          stage: 'resolve',
          message: `pluginModule rejected invalid path: ${file}`,
        })
        return { ok: false, reason: 'invalid module path' }
      }
      if (!/\.(mjs|js|cjs|json)$/i.test(base)) {
        pluginLog.log({
          level: 'warn',
          stage: 'resolve',
          message: `pluginModule rejected disallowed extension: ${base}`,
        })
        return { ok: false, reason: 'only .mjs/.js/.cjs/.json allowed' }
      }
      const dirs = [join(cfg.configDir, 'plugins'), ...existingDesktopPluginDirs()]
      for (const dir of dirs) {
        const full = resolve(dir, base)
        const root = resolve(dir)
        // Separator-agnostic fence: `root + '/'` never matches on Windows, where
        // resolve() returns backslashes, so every module was reported missing.
        const rel = relative(root, full)
        if (!rel || rel.startsWith('..') || isAbsolute(rel)) continue
        if (!existsSync(full)) continue
        try {
          const body = readFileSync(full, 'utf8')
          const contentType = base.endsWith('.json')
            ? 'application/json; charset=utf-8'
            : 'text/javascript; charset=utf-8'
          const bytes = Buffer.byteLength(body, 'utf8')
          pluginLog.log({
            level: 'info',
            stage: 'resolve',
            message: `pluginModule hit: ${base} (${bytes} bytes)`,
            detail: JSON.stringify({ file: base, dir, bytes, contentType }),
          })
          return { ok: true, file: base, body, contentType }
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err)
          pluginLog.log({
            level: 'error',
            stage: 'resolve',
            message: `pluginModule read failed for ${base}: ${reason}`,
            detail: err instanceof Error && err.stack ? err.stack : reason,
          })
          return { ok: false, reason }
        }
      }
      pluginLog.log({
        level: 'warn',
        stage: 'resolve',
        message: `pluginModule miss (404): ${base}`,
        detail: JSON.stringify({ file: base, searchedDirs: dirs }),
      })
      return { ok: false, reason: `no plugin module named "${base}"` }
    },
    async setPluginEnabled(name, enabled) {
      const op = enabled ? 'enable' : 'disable'
      await ready
      const control = pluginControl
      if (!control) {
        const reason = 'plugin loader not ready'
        pluginLog.log({
          level: 'warn',
          stage: 'control',
          plugin: name,
          message: `${op} failed for ${name}: ${reason}`,
        })
        return { ok: false, reason }
      }
      const res = enabled ? await control.enable(name) : await control.disable(name)
      if (res.ok) {
        const saved = persistDisabled()
        if (!saved.ok) {
          pluginLog.log({
            level: 'error',
            stage: 'control',
            plugin: name,
            message: `persistDisabled failed after ${op} for ${name}: ${saved.reason}`,
          })
          return { ok: false, reason: saved.reason }
        }
      }
      pluginLog.log({
        level: res.ok ? 'info' : 'warn',
        stage: 'control',
        plugin: name,
        message: `${op} ${name} -> ${res.ok ? 'ok' : `failed (${res.reason ?? 'unknown'})`}`,
      })
      return res
    },
    async reloadPlugin(name) {
      await ready
      const control = pluginControl
      if (!control) {
        const reason = 'plugin loader not ready'
        pluginLog.log({
          level: 'warn',
          stage: 'control',
          plugin: name,
          message: `reload failed for ${name}: ${reason}`,
        })
        return { ok: false, reason }
      }
      const res = await control.reload(name)
      pluginLog.log({
        level: res.ok ? 'info' : 'warn',
        stage: 'control',
        plugin: name,
        message: `reload ${name} -> ${res.ok ? 'ok' : `failed (${res.reason ?? 'unknown'})`}`,
      })
      return res
    },
    subscribe(cb) {
      return feed.subscribe(cb)
    },
    async dispose() {
      // Detached shell jobs are their own process groups: nothing else takes
      // them down, so a closed window would leave builds running forever.
      feed.moduleApi<TaskRegistry>('tasks')?.dispose()
      pluginsDispose?.()
      pluginsDispose = null
      pluginControl = null
      await feed.dispose?.()
      feed.cancel()
    },
  }
}
