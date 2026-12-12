/**
 * Environment the host's tools inherit.
 *
 * The desktop shell is launched from a menu entry, so its PATH is the session
 * PATH, not the user's shell PATH. Two things the tools need live outside it:
 * `~/.waw/bin` (the remote-agent and codemap installs) and a searxng URL when
 * the container was mapped away from the historical 8888. The host fixes both
 * once, before any tool or sidecar is created, so TS and Rust see one env.
 *
 * `desktop.json` is the existing app configuration file. `searxngUrl` is read
 * only when `SEARXNG_URL` is absent; an explicit environment variable always
 * wins.
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'

export interface HostEnvOptions {
  env?: NodeJS.ProcessEnv
  home?: string
}

function configPath(env: NodeJS.ProcessEnv, home: string): string {
  const base =
    env.XDG_CONFIG_HOME?.trim() ||
    (process.platform === 'win32'
      ? env.APPDATA?.trim() || join(home, 'AppData', 'Roaming')
      : join(home, '.config'))
  return join(base, 'waw', 'desktop.json')
}

function configuredSearxng(env: NodeJS.ProcessEnv, home: string): string | undefined {
  try {
    const raw = readFileSync(configPath(env, home), 'utf8')
    const config = JSON.parse(raw) as { searxngUrl?: unknown }
    return typeof config.searxngUrl === 'string' && config.searxngUrl.trim()
      ? config.searxngUrl.trim()
      : undefined
  } catch {
    // A missing or unreadable desktop.json is normal; the tool's own default
    // (http://127.0.0.1:8888) remains the fallback.
    return undefined
  }
}

/** Put the user-tool directories ahead of the inherited PATH, then merge. */
function mergedPath(env: NodeJS.ProcessEnv, home: string): string {
  const goBin = env.GOBIN?.trim() || join(home, 'go', 'bin')
  const preferred = [join(home, '.waw', 'bin'), join(home, '.local', 'bin'), goBin]
  const inherited = (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)
  return [...new Set([...preferred, ...inherited])].join(delimiter)
}

/**
 * Apply the host environment in place. Returns the env for tests that pass a
 * scratch object instead of `process.env`.
 */
export function applyHostEnv(options: HostEnvOptions = {}): NodeJS.ProcessEnv {
  const env = options.env ?? process.env
  const home = options.home ?? homedir()
  env.PATH = mergedPath(env, home)
  if (!env.SEARXNG_URL?.trim()) {
    const url = configuredSearxng(env, home)
    if (url) env.SEARXNG_URL = url
  }
  return env
}
