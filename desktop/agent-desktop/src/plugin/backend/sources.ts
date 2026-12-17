import type { PluginFactory, PluginSource } from './loader'
import { PLUGIN_SUFFIX } from './loader'
import { PLUGIN_API_CONTRACT } from './api'
import { getTuiHostBase, getTuiHostToken } from '../../agent/tui-host-api'
import { pushNotice } from '../../lib/app-notice'

/**
 * Plugin discovery for the desktop UI half.
 *
 * Prefer Vite-bundled modules for plugins that ship under `src/plugins/` so
 * app-relative imports (`.tsx` / settings panels) resolve. Drop-in plugins from
 * tui-host are loaded as real ESM URLs (`/plugin-modules/…`) so sibling
 * relative imports like `./websearch-core.mjs` keep working — blob: URLs cannot
 * resolve those.
 *
 * SEC-031: in a shell-managed (Tauri) session the host is token-authenticated.
 * Module bytes are fetched with that token, validated as JavaScript, and only
 * then imported through a Blob URL (relative sibling specifiers are fetched
 * and rewritten recursively to their own validated Blob URLs). A loopback port
 * squatter that cannot satisfy the token gate never gets module code imported
 * into the privileged main webview. Browser dev has no token and keeps the
 * plain HTTP ESM import.
 */

const bundledModules = import.meta.glob('/src/plugins/*.plugin.mjs')

/** One stamp per page load so a reload picks up edited drop-in plugins. */
const hostModuleStamp = Date.now()

function bundledNames(): string[] {
  return Object.keys(bundledModules)
    .map((path) => path.split('/').pop() ?? path)
    .filter((file) => file.endsWith(PLUGIN_SUFFIX))
    .map((file) => file.slice(0, -PLUGIN_SUFFIX.length))
    .sort()
}

export function bundledSource(): PluginSource {
  return {
    list() {
      return bundledNames()
    },
    async import(name) {
      const path = `/src/plugins/${name}${PLUGIN_SUFFIX}`
      const loader = bundledModules[path]
      if (!loader) throw new Error(`no bundled plugin named "${name}"`)
      return (await loader()) as { default?: PluginFactory }
    },
  }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

function authInit(token: string, extra: RequestInit = {}): RequestInit {
  return {
    ...extra,
    redirect: 'error',
    cache: 'no-store',
    ...(token
      ? {
          headers: {
            ...(extra.headers as Record<string, string> | undefined),
            'X-WAW-Token': token,
          },
        }
      : {}),
  }
}

/** The response looks like an ESM/text module we are willing to execute. */
function isJavaScriptResponse(res: Response): boolean {
  const contentType = (res.headers.get('content-type') ?? '').trim()
  return /^(text|application)\/(javascript|ecmascript|plain)\b/i.test(contentType)
}

function sameOrigin(url: string, base: string): boolean {
  try {
    const anchor =
      typeof window !== 'undefined' && window.location ? window.location.href : 'http://127.0.0.1/'
    const left = new URL(url, anchor)
    const right = new URL(base, anchor)
    return left.origin === right.origin
  } catch {
    return false
  }
}

export async function fetchHostPluginNames(
  base: string,
  token = getTuiHostToken(),
  fetchImpl: FetchLike = (url, init) => fetch(url, init),
): Promise<string[] | null> {
  try {
    const res = await fetchImpl(`${base}/plugin-files`, authInit(token))
    if (!res.ok) return null
    // A token-authenticated session must see a JSON answer from the managed
    // host itself; a redirect or a foreign content type is a refusal.
    if (token) {
      const contentType = (res.headers.get('content-type') ?? '').trim()
      if (!/^application\/json\b/i.test(contentType)) return null
      if (res.url && !sameOrigin(res.url, base)) return null
    }
    const data = (await res.json()) as {
      files?: Array<{ name: string }>
      contract?: string
    }
    // The host half runs the same file with a different API surface. Loading
    // its files against an incompatible contract would fail at import time with
    // an unrelated error, or worse, half-work; name the real reason instead.
    if (typeof data.contract === 'string' && data.contract !== PLUGIN_API_CONTRACT) {
      pushNotice(
        'plugin-contract',
        `插件协议不一致：宿主 ${data.contract}，桌面 ${PLUGIN_API_CONTRACT}。已跳过宿主插件文件。`,
      )
      return null
    }
    return (data.files ?? []).map((f) => f.name).sort()
  } catch {
    return null
  }
}

/** Fetch one plugin module with the host token and verify its content type. */
export async function fetchHostModule(
  base: string,
  file: string,
  token: string,
  stamp: number,
  fetchImpl: FetchLike = (url, init) => fetch(url, init),
): Promise<string> {
  const res = await fetchImpl(
    `${base}/plugin-modules/${encodeURIComponent(file)}?t=${stamp}`,
    authInit(token),
  )
  if (!res.ok) {
    throw new Error(`plugin module "${file}" rejected by host (HTTP ${res.status})`)
  }
  if (token) {
    if (!isJavaScriptResponse(res)) {
      throw new Error(`plugin module "${file}" has unexpected content type`)
    }
    if (res.url && !sameOrigin(res.url, base)) {
      throw new Error(`plugin module "${file}" came from a foreign origin`)
    }
  }
  return res.text()
}

function resolveRelativeModule(from: string, spec: string): string {
  const clean = spec.split(/[?#]/)[0] ?? ''
  if (!clean.startsWith('./')) {
    throw new Error(`plugin module "${from}" imports outside its directory: ${spec}`)
  }
  const target = clean.slice(2)
  if (
    !target ||
    target.includes('/') ||
    target.includes('\\') ||
    target.includes('..') ||
    target.includes('\0')
  ) {
    throw new Error(`plugin module "${from}" imports invalid sibling: ${spec}`)
  }
  return target
}

const RELATIVE_IMPORT =
  /((?:from\s+|import\s*(?:\(\s*)?|export\s+\*\s+from\s+)['"])(\.{1,2}\/[^'"]+)(['"])/g

/**
 * Build an authenticated module loader for a token-protected host.
 *
 * Relative sibling imports are resolved the same way the host serves them
 * (flat directory), fetched with the same token, and rewritten to validated
 * Blob URLs so they keep working without exposing the token in a URL.
 */
export function createAuthenticatedModuleLoader(
  base: string,
  token: string,
  opts: {
    stamp?: number
    fetchImpl?: FetchLike
    importModule?: (url: string) => Promise<{ default?: PluginFactory }>
    createObjectURL?: (blob: Blob) => string
  } = {},
): (name: string) => Promise<{ default?: PluginFactory }> {
  const stamp = opts.stamp ?? hostModuleStamp
  const fetchImpl = opts.fetchImpl ?? ((url, init) => fetch(url, init))
  const importModule =
    opts.importModule ??
    ((url: string) => import(/* @vite-ignore */ url) as Promise<{ default?: PluginFactory }>)
  const createObjectURL =
    opts.createObjectURL ??
    ((blob: Blob) => {
      if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
        throw new Error('blob module URLs are unavailable in this runtime')
      }
      return URL.createObjectURL(blob)
    })
  const cache = new Map<string, Promise<string>>()

  const blobUrlFor = (file: string): Promise<string> => {
    const cached = cache.get(file)
    if (cached) return cached
    const job = (async () => {
      let text = await fetchHostModule(base, file, token, stamp, fetchImpl)
      const matches = [...text.matchAll(RELATIVE_IMPORT)]
      if (matches.length > 0) {
        const rewritten = new Map<string, string>()
        for (const match of matches) {
          const spec = match[2]!
          if (rewritten.has(spec)) continue
          const target = resolveRelativeModule(file, spec)
          rewritten.set(spec, await blobUrlFor(target))
        }
        text = text.replace(
          RELATIVE_IMPORT,
          (whole, prefix: string, spec: string, suffix: string) => {
            const url = rewritten.get(spec)
            return url ? `${prefix}${url}${suffix}` : whole
          },
        )
      }
      return createObjectURL(new Blob([text], { type: 'text/javascript' }))
    })()
    cache.set(file, job)
    job.catch(() => {
      if (cache.get(file) === job) cache.delete(file)
    })
    return job
  }

  return async (name) => {
    const entry = `${name}${PLUGIN_SUFFIX}`
    return importModule(await blobUrlFor(entry))
  }
}

/** No plugins at all — what a session without a reachable kernel offers. */
const EMPTY_SOURCE: PluginSource = {
  list: () => [],
  async import(name) {
    throw new Error(`no plugin named "${name}"`)
  },
}

/**
 * Resolve the UI-half source.
 *
 * The KERNEL is the authority on which plugins are installed: `/plugin-files`
 * reports the `.plugin.mjs` files the host actually found (its own config
 * directory, then the install's extras). A module bundled under `src/plugins/`
 * is only the BROWSER HALF of such a plugin — never an installation of its own.
 * Listing bundled names unconditionally is what put plugins nobody installed
 * into 设置 → 插件, so the two are no longer unioned.
 *
 * Bundling still matters where the browser half is needed: `remote-agent` draws
 * its panel from app components (`../components/...`), which only resolve in
 * the Vite graph. Installing it (copy its files into `~/.waw/tui/plugins`) makes
 * the kernel report it, and this source then serves the bundled module.
 */
export async function resolvePluginSource(): Promise<PluginSource> {
  const bundled = bundledSource()
  const bundledSet = new Set(bundled.list())
  const base = getTuiHostBase()
  const token = getTuiHostToken()
  const hostNames = await fetchHostPluginNames(base, token)

  if (!hostNames) return EMPTY_SOURCE

  const authenticatedCache = new Map<string, Promise<{ default?: PluginFactory }>>()

  return {
    list: () => [...hostNames],
    async import(name, fresh) {
      // Bundled: Vite graph resolves `../components/...` and `@tauri-apps/*`.
      if (bundledSet.has(name)) {
        return bundled.import(name, fresh)
      }
      // Shell-managed host: token-authenticated fetch + validated Blob ESM.
      if (token) {
        const cached = !fresh ? authenticatedCache.get(name) : undefined
        if (cached) return cached
        const loader = createAuthenticatedModuleLoader(base, token, {
          stamp: fresh ? Date.now() : hostModuleStamp,
        })
        const job = loader(name)
        if (!fresh) {
          authenticatedCache.set(name, job)
          job.catch(() => {
            if (authenticatedCache.get(name) === job) authenticatedCache.delete(name)
          })
        }
        return job
      }
      // Drop-in (~/.waw/tui/plugins) in browser dev: HTTP ESM so `./sibling.mjs`
      // resolves. Use absolute http URL when base is relative (`/tui-host`) so
      // the browser does not treat it as a Vite-analyzed bare specifier.
      const path = `${base}/plugin-modules/${name}${PLUGIN_SUFFIX}`
      const url =
        (path.startsWith('http') ? path : `${window.location.origin}${path}`) +
        `?t=${fresh ? Date.now() : hostModuleStamp}`
      return (await import(/* @vite-ignore */ url)) as { default?: PluginFactory }
    },
  }
}
