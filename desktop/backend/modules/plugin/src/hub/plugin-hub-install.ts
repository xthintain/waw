import { log } from './plugin-hub-log'
import { readPluginManifest } from './plugin-hub-manifest'
import type { PluginDiscoveryHit } from './plugin-hub.service'
import type { PluginHubService } from './plugin-hub.service'

import { randomUUID } from 'node:crypto'

import { cpSync, existsSync, readdirSync, rmSync, statSync } from 'node:fs'

import { join } from 'node:path'

import type {
  AgentInstallPluginRequest,
  InstallPluginRefRequest,
  InstallPluginRequest,
  ImportPluginsRequest,
  ImportPluginsResult,
  McpHubConfig,
  PluginHubEntry,
  PluginKind,
  PluginPackageConfig,
  ResolvePluginRefResult,
  SearchPluginRefResult,
  SkillHubConfig,
} from '@desktop/shared-types'

import { type StoredPluginHubEntry } from './plugin-hub-store'

import { mergeMcpEnv, resolvePluginRef } from './plugin-ref-resolver'

import { getPluginInstallRoot, installNpmPackage } from './plugin-local-install'

import { readGithubRepoFromInstall } from './npm-repository'

import { searchNpmPackages } from './npm-search'

import { searchGithubRepos } from './github-search'

import { searchClawhub } from './clawhub-search'

import { parsePluginImportContent } from './import/parse-plugin-import'

import { emitPluginsUpdated } from './plugin-event-bus'

import { readSkillFrontmatter } from './skill-meta'

import { classifyPackage } from './classify-package'

import { inspectStoredPlugin } from './plugin-runtime-lifecycle'

export async function discoverPlugins(
  svc: PluginHubService,
  opts: {
    q: string
    limit?: number
    loadId?: string
    loadRef?: string
    version?: string
    /**
     * 默认 auto = 已安装 + npm；github = 已安装 + GitHub 仓库；
     * clawhub = 已安装 + ClawHub skill（均不触发 npm）。
     */
    source?: 'auto' | 'npm' | 'github' | 'clawhub'
  },
): Promise<{
  query: string
  hits: PluginDiscoveryHit[]
  loaded?: PluginHubEntry
  evicted?: string
  rateLimited?: boolean
}> {
  const query = opts.q.trim()
  if (!query) throw new Error('q is required')
  const limit = Math.min(Math.max(1, opts.limit ?? 12), 30)
  const qLower = query.toLowerCase()
  const source = opts.source ?? 'auto'

  const installedHits: PluginDiscoveryHit[] = svc.store
    .load()
    .filter((e) => {
      const cfg = e.config as McpHubConfig & { path?: string; packageRef?: string }
      const hay = [e.name, e.description, cfg.packageRef, cfg.path, e.kind]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      return hay.includes(qLower)
    })
    .map((e) => ({
      source: 'installed' as const,
      id: e.id,
      name: e.name,
      kind: e.kind,
      description: e.description,
      packageRef: (e.config as { packageRef?: string }).packageRef,
      loaded: svc.isLoaded(e.id),
      useCount: svc.getUseCount(e.id),
      score: 1,
    }))

  const npmHits: PluginDiscoveryHit[] =
    source === 'github' || source === 'clawhub'
      ? []
      : (await searchNpmPackages(query, limit)).map((h) => ({
          source: 'npm' as const,
          name: h.name,
          packageRef: h.name,
          version: h.version,
          description: h.description,
          score: h.score,
          loaded: svc.store.load().some((e) => {
            const ref = (e.config as McpHubConfig).packageRef
            return ref === h.name && svc.isLoaded(e.id)
          }),
        }))

  let githubHits: PluginDiscoveryHit[] = []
  let rateLimited: boolean | undefined
  if (source === 'github') {
    // 发现场景用相关度而非 star 排序：star 排序会让 awesome-list 霸榜。
    const gh = await searchGithubRepos(query, { limit, sort: 'relevance' })
    rateLimited = gh.rateLimited
    githubHits = gh.hits.map((h) => ({
      source: 'github' as const,
      name: h.name,
      installRef: h.installRef,
      repoUrl: h.repoUrl,
      description: h.description,
      stars: h.stars,
      score: h.stars ?? 0,
    }))
  }

  let clawhubHits: PluginDiscoveryHit[] = []
  if (source === 'clawhub') {
    const claw = await searchClawhub(query, { limit })
    clawhubHits = claw.map((h) => ({
      source: 'clawhub' as const,
      name: h.name,
      kind: 'skill' as const,
      installRef: h.installRef,
      description: h.description,
      version: h.version,
      url: h.url,
      stars: h.stars,
      score: h.stars ?? 0,
    }))
  }

  const hits = [...installedHits, ...npmHits, ...githubHits, ...clawhubHits].slice(0, limit)

  let loaded: PluginHubEntry | undefined
  let evicted: string | undefined
  if (opts.loadId) {
    const r = await svc.loadPlugin(opts.loadId)
    loaded = r.entry
    evicted = r.evicted
  } else if (opts.loadRef) {
    const ref = opts.loadRef.trim()
    const existing = svc.store.load().find((e) => {
      const cfg = e.config as McpHubConfig
      return cfg.packageRef === ref || e.name === ref
    })
    if (existing) {
      const r = await svc.loadPlugin(existing.id)
      loaded = r.entry
      evicted = r.evicted
    } else {
      const installed = await svc.installFromRef({
        ref,
        version: opts.version,
      })
      loaded = installed
      evicted = undefined
    }
  }

  return { query, hits, loaded, evicted, ...(rateLimited ? { rateLimited } : {}) }
}

export async function install(
  svc: PluginHubService,
  body: InstallPluginRequest,
): Promise<PluginHubEntry> {
  svc.assertConfig(body.kind, body.config)
  if (svc.store.findByName(body.name)) {
    throw new Error(`plugin name already exists: ${body.name}`)
  }
  if (
    body.name === '内置工具' ||
    body.name === 'SyntaxGuard（语法自动检查）' ||
    body.name === 'LineCountGuard（行数守卫）'
  ) {
    throw new Error('reserved plugin name')
  }

  const now = new Date().toISOString()
  let config = body.config
  const id = randomUUID()

  if (body.kind === 'mcp') {
    const mcp = body.config as McpHubConfig
    if (mcp.installSource === 'npm' && mcp.packageRef) {
      const installed = await installNpmPackage({
        entryId: id,
        packageName: mcp.packageRef,
        version: mcp.version,
      })
      const githubRepo = readGithubRepoFromInstall(installed.installPath, mcp.packageRef)
      config = {
        ...mcp,
        installPath: installed.installPath,
        resolvedVersion: installed.resolvedVersion,
        command: installed.command,
        args: installed.args,
        ...(githubRepo ? { githubRepo } : {}),
      }
    }
  }

  const stored: StoredPluginHubEntry = {
    id,
    kind: body.kind,
    name: body.name,
    description: body.description,
    config,
    installedAt: now,
    updatedAt: now,
  }
  svc.store.upsert(stored)

  if (body.kind !== 'mcp') {
    const inspected = inspectStoredPlugin(stored)
    svc.runtime.set(stored.id, {
      status: inspected.ok ? 'installed' : 'error',
      statusMessage: inspected.message,
    })
  } else {
    const inspected = inspectStoredPlugin(stored)
    svc.runtime.set(stored.id, {
      status: inspected.ok ? 'installed' : 'error',
      statusMessage: inspected.message,
    })
  }

  emitPluginsUpdated('install')
  return svc.toHubEntry(svc.store.findById(id) ?? stored)
}

/**
 * 以宿主目录为单位整体复制为"书"条目：cp -r <sourcePath> → data/plugins/<name>，
 * 扫描 skills/ 子目录收集子 skill 元数据，登记为一个 kind=skill 的书籍条目。
 */
export async function installHostDir(
  svc: PluginHubService,
  body: {
    name: string
    sourcePath: string
    description?: string
  },
): Promise<PluginHubEntry> {
  const name = body.name.trim()
  if (!name) throw new Error('name is required')
  if (!body.sourcePath.trim()) throw new Error('sourcePath is required')
  if (svc.store.findByName(name)) {
    throw new Error(`plugin name already exists: ${name}`)
  }
  if (name === '内置工具') throw new Error('reserved plugin name')

  const source = body.sourcePath.trim()
  if (!existsSync(source)) throw new Error(`source path not found: ${source}`)
  if (!statSync(source).isDirectory()) throw new Error(`source is not a directory: ${source}`)

  const root = getPluginInstallRoot()
  const installPath = join(root, name)
  // 删除已存在目标（幂等），再整体复制
  if (existsSync(installPath)) rmSync(installPath, { recursive: true, force: true })
  cpSync(source, installPath, { recursive: true })

  // 收集 skills/ 子目录元数据
  const skillsDir = join(installPath, 'skills')
  const skills: NonNullable<SkillHubConfig['skills']> = []
  if (existsSync(skillsDir)) {
    for (const e of readdirSync(skillsDir)) {
      if (e.startsWith('_') || e.startsWith('.')) continue // 忽略 _archived 等
      const p = join(skillsDir, e)
      if (!statSync(p).isDirectory()) continue
      const meta = readSkillFrontmatter(join(p, 'SKILL.md'))
      skills.push({ name: e, path: join('skills', e), description: meta?.description })
    }
  }

  // 检测 plugin manifest（.claude-plugin/plugin.json 或 plugin.json / plugins.json）→ 归类 plugin
  const manifest = readPluginManifest(installPath)
  const kind: PluginKind = manifest ? 'plugin' : 'skill'
  const displayName = manifest?.name?.trim() || name
  const displayDesc =
    manifest?.description?.trim() || body.description || `skill 宿主目录（${source}）`

  const now = new Date().toISOString()
  const id = randomUUID()
  const config: SkillHubConfig = {
    path: installPath,
    host: 'claude',
    root: source,
    installPath,
    skills,
  }
  const stored: StoredPluginHubEntry = {
    id,
    kind,
    name: displayName,
    description: displayDesc,
    config,
    installedAt: now,
    updatedAt: now,
  }
  svc.store.upsert(stored)
  const inspected = inspectStoredPlugin(stored)
  svc.runtime.set(stored.id, {
    status: inspected.ok ? 'installed' : 'error',
    statusMessage: inspected.message,
  })
  emitPluginsUpdated('install')
  log.info(
    { id, name: displayName, kind, source, installPath, skillCount: skills.length },
    'skill host dir installed',
  )
  return svc.toHubEntry(stored)
}

export function resolveRef(
  _svc: PluginHubService,
  ref: string,
  version?: string,
): ResolvePluginRefResult {
  return resolvePluginRef(ref, version)
}

export async function searchRef(
  _svc: PluginHubService,
  q: string,
  limit?: number,
): Promise<SearchPluginRefResult> {
  const query = q.trim()
  if (!query) throw new Error('q is required')
  const hits = await searchNpmPackages(query, limit)
  log.info({ query, count: hits.length }, 'plugin hub npm search')
  return { query, hits }
}

export async function installFromRef(
  svc: PluginHubService,
  body: InstallPluginRefRequest,
): Promise<PluginHubEntry> {
  const resolved = resolvePluginRef(body.ref, body.version)
  const name = body.name?.trim() || resolved.suggestedName
  if (svc.store.findByName(name)) {
    throw new Error(`plugin name already exists: ${name}`)
  }
  // 预生成 id，先本地安装 npm 包，再按目录结构自动分类（skill / mcp / plugin）
  const id = randomUUID()
  const description =
    body.description ??
    `从 npm 本地安装：${resolved.packageName}${resolved.version ? `@${resolved.version}` : ''}`
  const mcpConfig = mergeMcpEnv(resolved.mcpConfig, body.env)
  // mcp 走原安装；非 mcp 的 skill/plugin 先装包看结构
  if (mcpConfig.installSource === 'npm' && mcpConfig.packageRef) {
    const installed = await installNpmPackage({
      entryId: id,
      packageName: mcpConfig.packageRef,
      version: mcpConfig.version,
    })
    const classified = classifyPackage(installed.installPath)
    const githubRepo = readGithubRepoFromInstall(installed.installPath, mcpConfig.packageRef)
    const repoField = githubRepo ? { githubRepo } : {}
    if (classified.kind === 'skill') {
      // 装成 skill：登记目录 + 绑定多 md
      return svc.install({
        kind: 'skill',
        name,
        description,
        config: {
          path: installed.installPath,
          files: classified.skillFiles,
          ...repoField,
        } as SkillHubConfig,
      })
    }
    if (classified.kind === 'plugin') {
      return svc.install({
        kind: 'plugin',
        name,
        description,
        config: {
          packageRef: mcpConfig.packageRef,
          version: mcpConfig.version,
          source: 'npm',
          ...repoField,
        } as PluginPackageConfig,
      })
    }
    // mcp：沿用原安装
    return svc.install({
      kind: 'mcp',
      name,
      description,
      config: {
        ...mcpConfig,
        installPath: installed.installPath,
        resolvedVersion: installed.resolvedVersion,
        command: installed.command,
        args: installed.args,
        ...repoField,
      },
    })
  }
  // 非 npm 来源（如手动）维持 mcp
  return svc.install({
    kind: 'mcp',
    name,
    description,
    config: mcpConfig,
  })
}

export async function agentInstall(
  svc: PluginHubService,
  body: AgentInstallPluginRequest,
): Promise<PluginHubEntry> {
  log.info({ ref: body.ref, requestedBy: body.requestedBy ?? 'agent' }, 'plugin hub agent install')
  return svc.installFromRef(body)
}

/**
 * 从 Claude (.mcp.json / mcpServers) 或 Codex ([mcp_servers.*]) 配置导入 stdio MCP。
 * HTTP/SSE 等写入 skipped；同名策略由 onExists 控制。
 */
export async function importFromConfig(
  svc: PluginHubService,
  body: ImportPluginsRequest,
): Promise<ImportPluginsResult> {
  const { detectedSource, candidates } = parsePluginImportContent(
    body.content,
    body.source ?? 'auto',
  )
  const onExists = body.onExists ?? 'skip'
  const installed: PluginHubEntry[] = []
  const skipped: ImportPluginsResult['skipped'] = []
  const errors: ImportPluginsResult['errors'] = []

  for (const c of candidates) {
    if (!c.ok) {
      skipped.push({ name: c.name, reason: c.reason })
      continue
    }
    const existing = svc.store.findByName(c.request.name)
    if (existing) {
      if (onExists === 'skip') {
        skipped.push({ name: c.request.name, reason: 'already installed' })
        continue
      }
      if (onExists === 'error') {
        errors.push({ name: c.request.name, message: 'plugin name already exists' })
        continue
      }
      try {
        await svc.remove(existing.id)
      } catch (err) {
        errors.push({
          name: c.request.name,
          message: err instanceof Error ? err.message : String(err),
        })
        continue
      }
    }
    try {
      const entry = await svc.install(c.request)
      installed.push(entry)
    } catch (err) {
      errors.push({
        name: c.request.name,
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }

  log.info(
    {
      source: detectedSource,
      installed: installed.length,
      skipped: skipped.length,
      errors: errors.length,
    },
    'plugin hub import from config',
  )
  if (installed.length > 0 || skipped.length > 0 || errors.length > 0) {
    emitPluginsUpdated('import')
  }
  return { detectedSource, installed, skipped, errors }
}
