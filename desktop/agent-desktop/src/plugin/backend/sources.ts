import type { PluginFactory, PluginSource } from './loader'
import { nameOf, PLUGIN_SUFFIX } from './loader'
import { PLUGIN_API_CONTRACT } from './api'
import { getTuiHostBase, getTuiHostToken } from '../../agent/tui-host-api'
import { pushNotice } from '../../lib/app-notice'
import { logPlugin } from '../plugin-log-store'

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
  const t0 = Date.now()
  const hasToken = Boolean(token)
  try {
    const res = await fetchImpl(`${base}/plugin-files`, authInit(token))
    const contentType = (res.headers.get('content-type') ?? '').trim()
    if (!res.ok) {
      logPlugin({
        level: 'error',
        stage: 'fetch',
        message: `请求宿主插件列表失败 (HTTP ${res.status})`,
        detail: JSON.stringify({ base, hasToken, status: res.status, contentType }),
        durationMs: Date.now() - t0,
      })
      return null
    }
    // A token-authenticated session must see a JSON answer from the managed
    // host itself; a redirect or a foreign content type is a refusal.
    if (token) {
      if (!/^application\/json\b/i.test(contentType)) {
        logPlugin({
          level: 'error',
          stage: 'fetch',
          message: '请求宿主插件列表被拒绝 (non-json)',
          detail: JSON.stringify({
            base,
            hasToken,
            status: res.status,
            contentType,
            reason: 'non-json',
          }),
          durationMs: Date.now() - t0,
        })
        return null
      }
      if (res.url && !sameOrigin(res.url, base)) {
        logPlugin({
          level: 'error',
          stage: 'fetch',
          message: '请求宿主插件列表被拒绝 (foreign-origin)',
          detail: JSON.stringify({
            base,
            hasToken,
            status: res.status,
            contentType,
            resUrl: res.url,
            reason: 'foreign-origin',
          }),
          durationMs: Date.now() - t0,
        })
        return null
      }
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
      logPlugin({
        level: 'error',
        stage: 'resolve',
        message: '插件协议版本不匹配',
        detail: JSON.stringify({
          base,
          hasToken,
          hostContract: data.contract,
          desktopContract: PLUGIN_API_CONTRACT,
        }),
        durationMs: Date.now() - t0,
      })
      return null
    }
    const files = (data.files ?? []).map((f) => f.name).sort()
    logPlugin({
      level: 'info',
      stage: 'fetch',
      message: `获取宿主插件列表成功 (${files.length} 个)`,
      detail: JSON.stringify({
        base,
        hasToken,
        status: res.status,
        contentType,
        contract: data.contract,
        files,
      }),
      durationMs: Date.now() - t0,
    })
    return files
  } catch (err) {
    logPlugin({
      level: 'error',
      stage: 'fetch',
      message: `请求宿主插件列表异常: ${err instanceof Error ? err.message : String(err)}`,
      detail: JSON.stringify({
        base,
        hasToken,
        error: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : undefined,
      }),
      durationMs: Date.now() - t0,
    })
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
  const plugin = nameOf(file)
  const t0 = Date.now()
  const hasToken = Boolean(token)
  let res: Response
  try {
    res = await fetchImpl(
      `${base}/plugin-modules/${encodeURIComponent(file)}?t=${stamp}`,
      authInit(token),
    )
  } catch (err) {
    logPlugin({
      level: 'error',
      stage: 'fetch',
      plugin,
      message: `拉取插件模块异常: ${file}`,
      detail: JSON.stringify({
        file,
        base,
        hasToken,
        error: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : undefined,
      }),
      durationMs: Date.now() - t0,
    })
    throw err
  }
  const contentType = (res.headers.get('content-type') ?? '').trim()
  const originOk = res.url ? sameOrigin(res.url, base) : true
  if (!res.ok) {
    logPlugin({
      level: 'error',
      stage: 'fetch',
      plugin,
      message: `拉取插件模块失败 (HTTP ${res.status}): ${file}`,
      detail: JSON.stringify({
        file,
        hasToken,
        status: res.status,
        contentType,
        sameOrigin: originOk,
      }),
      durationMs: Date.now() - t0,
    })
    throw new Error(`plugin module "${file}" rejected by host (HTTP ${res.status})`)
  }
  if (token) {
    if (!isJavaScriptResponse(res)) {
      logPlugin({
        level: 'error',
        stage: 'fetch',
        plugin,
        message: `拉取插件模块被拒绝 (non-js): ${file}`,
        detail: JSON.stringify({
          file,
          hasToken,
          status: res.status,
          contentType,
          sameOrigin: originOk,
        }),
        durationMs: Date.now() - t0,
      })
      throw new Error(`plugin module "${file}" has unexpected content type`)
    }
    if (!originOk) {
      logPlugin({
        level: 'error',
        stage: 'fetch',
        plugin,
        message: `拉取插件模块被拒绝 (foreign-origin): ${file}`,
        detail: JSON.stringify({
          file,
          hasToken,
          status: res.status,
          contentType,
          sameOrigin: originOk,
        }),
        durationMs: Date.now() - t0,
      })
      throw new Error(`plugin module "${file}" came from a foreign origin`)
    }
  }
  let text: string
  try {
    text = await res.text()
  } catch (err) {
    logPlugin({
      level: 'error',
      stage: 'fetch',
      plugin,
      message: `读取插件模块响应体失败: ${file}`,
      detail: JSON.stringify({
        file,
        hasToken,
        status: res.status,
        contentType,
        sameOrigin: originOk,
        error: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : undefined,
      }),
      durationMs: Date.now() - t0,
    })
    throw err
  }
  logPlugin({
    level: 'debug',
    stage: 'fetch',
    plugin,
    message: `拉取插件模块成功: ${file} (${text.length}B)`,
    detail: JSON.stringify({
      file,
      hasToken,
      status: res.status,
      contentType,
      sameOrigin: originOk,
      bytes: text.length,
    }),
    durationMs: Date.now() - t0,
  })
  return text
}

function resolveRelativeModule(from: string, spec: string): string {
  const clean = spec.split(/[?#]/)[0] ?? ''
  if (!clean.startsWith('./')) {
    logPlugin({
      level: 'error',
      stage: 'resolve',
      plugin: nameOf(from),
      message: `插件相对导入越界: ${spec}`,
      detail: JSON.stringify({ from, spec, reason: 'outside-dir' }),
    })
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
    logPlugin({
      level: 'error',
      stage: 'resolve',
      plugin: nameOf(from),
      message: `插件相对导入非法: ${spec}`,
      detail: JSON.stringify({ from, spec, target, reason: 'invalid-sibling' }),
    })
    throw new Error(`plugin module "${from}" imports invalid sibling: ${spec}`)
  }
  logPlugin({
    level: 'debug',
    stage: 'resolve',
    plugin: nameOf(from),
    message: `解析相对依赖: ${spec} -> ${target}`,
    detail: JSON.stringify({ from, spec, target }),
  })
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
    const t0 = Date.now()
    const url = await blobUrlFor(entry)
    const blobMs = Date.now() - t0
    const tImport = Date.now()
    try {
      const mod = await importModule(url)
      const importMs = Date.now() - tImport
      logPlugin({
        level: 'debug',
        stage: 'import',
        plugin: name,
        message: `Blob 模块导入成功: ${entry}`,
        detail: JSON.stringify({
          file: entry,
          strategy: 'authenticated-blob',
          blobMs,
          importMs,
        }),
        durationMs: Date.now() - t0,
      })
      return mod
    } catch (err) {
      logPlugin({
        level: 'error',
        stage: 'import',
        plugin: name,
        message: `Blob 模块导入失败: ${entry}`,
        detail: JSON.stringify({
          file: entry,
          strategy: 'authenticated-blob',
          blobMs,
          error: err instanceof Error ? err.message : String(err),
          stack: err instanceof Error ? err.stack : undefined,
        }),
        durationMs: Date.now() - tImport,
      })
      throw err
    }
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
  const bundledList = bundled.list()
  const bundledSet = new Set(bundledList)
  const base = getTuiHostBase()
  const token = getTuiHostToken()
  const hasToken = Boolean(token)
  const hostNames = await fetchHostPluginNames(base, token)

  if (!hostNames) {
    logPlugin({
      level: 'warn',
      stage: 'discover',
      message: '宿主插件列表不可用，退回 EMPTY_SOURCE（所有 UI 插件将缺失）',
      detail: JSON.stringify({ base, hasToken, bundled: bundledList }),
    })
    return EMPTY_SOURCE
  }

  logPlugin({
    level: 'info',
    stage: 'discover',
    message: `解析插件源完成 (宿主 ${hostNames.length} 个，内置 ${bundledList.length} 个)`,
    detail: JSON.stringify({ base, hasToken, hostNames, bundled: bundledList }),
  })

  const authenticatedCache = new Map<string, Promise<{ default?: PluginFactory }>>()

  return {
    list: () => [...hostNames],
    async import(name, fresh) {
      // Bundled: Vite graph resolves `../components/...` and `@tauri-apps/*`.
      if (bundledSet.has(name)) {
        logPlugin({
          level: 'debug',
          stage: 'resolve',
          plugin: name,
          message: `命中内置插件源: ${name}`,
          detail: JSON.stringify({
            strategy: 'bundled',
            fresh,
            path: `/src/plugins/${name}${PLUGIN_SUFFIX}`,
          }),
        })
        return bundled.import(name, fresh)
      }
      // Shell-managed host: token-authenticated fetch + validated Blob ESM.
      if (token) {
        const cached = !fresh ? authenticatedCache.get(name) : undefined
        logPlugin({
          level: 'debug',
          stage: 'resolve',
          plugin: name,
          message: cached ? `命中鉴权 Blob 缓存: ${name}` : `使用鉴权 Blob 加载: ${name}`,
          detail: JSON.stringify({
            strategy: 'authenticated-blob',
            fresh,
            cached: Boolean(cached),
          }),
        })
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
      logPlugin({
        level: 'debug',
        stage: 'resolve',
        plugin: name,
        message: `使用 HTTP ESM 加载: ${name}`,
        detail: JSON.stringify({ strategy: 'http-esm', fresh, url }),
      })
      const t0 = Date.now()
      try {
        const mod = (await import(/* @vite-ignore */ url)) as { default?: PluginFactory }
        logPlugin({
          level: 'debug',
          stage: 'import',
          plugin: name,
          message: `HTTP ESM 导入成功: ${name}`,
          detail: JSON.stringify({ strategy: 'http-esm', fresh, url }),
          durationMs: Date.now() - t0,
        })
        return mod
      } catch (err) {
        logPlugin({
          level: 'error',
          stage: 'import',
          plugin: name,
          message: `HTTP ESM 导入失败: ${name}`,
          detail: JSON.stringify({
            strategy: 'http-esm',
            fresh,
            url,
            error: err instanceof Error ? err.message : String(err),
            stack: err instanceof Error ? err.stack : undefined,
          }),
          durationMs: Date.now() - t0,
        })
        throw err
      }
    },
  }
}
