/**
 * Where the desktop's plugin files live at runtime.
 *
 * Two places load them: the host (tools / modules / servers) and the bridge
 * that shells out to ssh. Both used to climb `../../../` from this directory to
 * `<repo>/desktop/agent-desktop/src/plugins`, which is true only while the host
 * runs from the checkout. The installed app runs the compiled host from
 * `~/.local/share/waw/host`, so the same expression resolved to
 * `~/.local/share/waw/desktop/agent-desktop/src/plugins` — and every remote
 * feature failed with `remote-bridge missing`.
 *
 * These files are build outputs of the repository, not part of the app bundle:
 * `scripts/install-extras.mjs` rebuilds them into `$WAW_EXTRAS_DIR` (default
 * `~/.local/share/waw/extras`), so the app bundle can be reinstalled without
 * recompiling them and vice versa. The checkout is still checked first, so a
 * developer running from the repo always sees the current sources.
 */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export type PluginPathOptions = {
  /** Directory of the calling module; defaults to this file's directory. */
  here?: string
  env?: NodeJS.ProcessEnv
  home?: string
  /** Injection point for tests; defaults to `fs.existsSync`. */
  exists?: (path: string) => boolean
}

function envOf(opts: PluginPathOptions): NodeJS.ProcessEnv {
  return opts.env ?? process.env
}

/** `$XDG_DATA_HOME/waw`, or `~/.local/share/waw`. */
export function wawDataHome(opts: PluginPathOptions = {}): string {
  const xdg = envOf(opts).XDG_DATA_HOME?.trim()
  return xdg ? resolve(xdg, 'waw') : join(opts.home ?? homedir(), '.local', 'share', 'waw')
}

/** Directory for artifacts that are installed beside the bundle, not inside it. */
export function wawExtrasDir(opts: PluginPathOptions = {}): string {
  const override = envOf(opts).WAW_EXTRAS_DIR?.trim()
  return override ? resolve(override) : join(wawDataHome(opts), 'extras')
}

/** Candidate plugin directories, most authoritative first. */
export function desktopPluginDirs(opts: PluginPathOptions = {}): string[] {
  const env = envOf(opts)
  const here = opts.here ?? dirname(fileURLToPath(import.meta.url))
  const override = env.WAW_DESKTOP_PLUGINS_DIR?.trim()
  const dirs = [
    ...(override ? [resolve(override)] : []),
    // Checkout layout (`tui/src/host` or `tui/dist/host` → repo root).
    resolve(here, '../../../desktop/agent-desktop/src/plugins'),
    // Installed layout: the extras copy written by scripts/install-extras.mjs.
    join(wawExtrasDir(opts), 'plugins'),
  ]
  return [...new Set(dirs)]
}

/** Candidate directories that actually exist, in the same order. */
export function existingDesktopPluginDirs(opts: PluginPathOptions = {}): string[] {
  const exists = opts.exists ?? existsSync
  return desktopPluginDirs(opts).filter((dir) => exists(dir))
}

/** The first existing plugin directory, or null when the host has none. */
export function desktopPluginsDir(opts: PluginPathOptions = {}): string | null {
  return existingDesktopPluginDirs(opts)[0] ?? null
}

/** Absolute path of one bundled file (e.g. `remote-bridge.mjs`), or null. */
export function desktopPluginFile(name: string, opts: PluginPathOptions = {}): string | null {
  const exists = opts.exists ?? existsSync
  for (const dir of desktopPluginDirs(opts)) {
    const full = join(dir, name)
    if (exists(full)) return full
  }
  return null
}
