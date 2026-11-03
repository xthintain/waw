import { useEffect, useState } from 'react'
import type {
  ImportPluginsResult,
  InstallPluginRequest,
  MarketSearchHit,
  McpHubConfig,
  PluginImportSource,
  PluginKind,
  PluginPackageConfig,
  ResolveClawhubRefResult,
  ResolveGithubRefResult,
  ResolvePluginRefResult,
  SearchPluginRefHit,
  SkillHubConfig,
} from '@waw/shared-types'
import { pluginHubApi } from '../../services/api'
import { EMPTY_MCP, EMPTY_PLUGIN, EMPTY_SKILL } from './pluginConstants'
import { McpConfigForm } from './McpConfigForm'
import { PluginConfigForm } from './PluginConfigForm'
import { PluginDialog } from './PluginDialog'
import { SkillConfigForm } from './SkillConfigForm'

interface InstallDialogProps {
  onClose: () => void
  onSaved: (installedId?: string) => void | Promise<void>
}

type InstallMode = 'market' | 'ref' | 'github' | 'clawhub' | 'manual' | 'import'

const SOURCE_LABEL: Record<MarketSearchHit['source'], string> = {
  npm: 'npm',
  github: 'GitHub',
  'mcp-registry': 'MCP Registry',
  clawhub: 'ClawHub',
}

export function InstallDialog({ onClose, onSaved }: InstallDialogProps) {
  const [mode, setMode] = useState<InstallMode>('market')
  const [ref, setRef] = useState('')
  const [version, setVersion] = useState('')
  const [envJson, setEnvJson] = useState('{}')
  const [preview, setPreview] = useState<ResolvePluginRefResult | null>(null)
  const [searchHits, setSearchHits] = useState<SearchPluginRefHit[]>([])
  const [searching, setSearching] = useState(false)
  const [searchErr, setSearchErr] = useState<string | null>(null)
  const [kind, setKind] = useState<PluginKind>('mcp')
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [mcp, setMcp] = useState<McpHubConfig>({ ...EMPTY_MCP })
  const [skill, setSkill] = useState<SkillHubConfig>({ ...EMPTY_SKILL })
  const [plugin, setPlugin] = useState<PluginPackageConfig>({ ...EMPTY_PLUGIN })
  const [importContent, setImportContent] = useState('')
  const [importSource, setImportSource] = useState<PluginImportSource>('auto')
  const [importResult, setImportResult] = useState<ImportPluginsResult | null>(null)
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [marketQuery, setMarketQuery] = useState('')
  const [marketHits, setMarketHits] = useState<MarketSearchHit[]>([])
  const [marketSearching, setMarketSearching] = useState(false)
  const [marketErr, setMarketErr] = useState<string | null>(null)
  const [marketRateLimited, setMarketRateLimited] = useState(false)
  const [marketNotice, setMarketNotice] = useState<string | null>(null)
  const [githubRef, setGithubRef] = useState('')
  const [githubSubdir, setGithubSubdir] = useState('')
  const [githubPreview, setGithubPreview] = useState<ResolveGithubRefResult | null>(null)
  const [githubLoading, setGithubLoading] = useState(false)
  const [clawhubRef, setClawhubRef] = useState('')
  const [clawhubPreview, setClawhubPreview] = useState<ResolveClawhubRefResult | null>(null)
  const [clawhubLoading, setClawhubLoading] = useState(false)

  // npm 模糊查询：输入防抖
  useEffect(() => {
    if (mode !== 'ref') return
    const query = ref.trim()
    if (query.length < 2) {
      setSearchHits([])
      setSearchErr(null)
      setSearching(false)
      return
    }

    let cancelled = false
    const timer = window.setTimeout(() => {
      setSearching(true)
      setSearchErr(null)
      void pluginHubApi
        .searchRef({ q: query, limit: 8 })
        .then((result) => {
          if (!cancelled) setSearchHits(result.hits)
        })
        .catch((error) => {
          if (!cancelled) {
            setSearchHits([])
            setSearchErr(error instanceof Error ? error.message : String(error))
          }
        })
        .finally(() => {
          if (!cancelled) setSearching(false)
        })
    }, 320)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [ref, mode])

  // 市场聚合搜索（npm / GitHub / MCP Registry / ClawHub）：GitHub 限速，防抖更保守。
  useEffect(() => {
    if (mode !== 'market') return
    const query = marketQuery.trim()
    if (query.length < 2) {
      setMarketHits([])
      setMarketErr(null)
      setMarketSearching(false)
      setMarketRateLimited(false)
      return
    }

    let cancelled = false
    const timer = window.setTimeout(() => {
      setMarketSearching(true)
      setMarketErr(null)
      setMarketNotice(null)
      void pluginHubApi
        .searchMarket({ q: query, limit: 10 })
        .then((result) => {
          if (cancelled) return
          setMarketHits(result.hits)
          setMarketRateLimited(Boolean(result.rateLimited))
          if (result.errors?.length) {
            setMarketErr(
              result.errors.map((e) => `${SOURCE_LABEL[e.source]}: ${e.message}`).join('；'),
            )
          }
        })
        .catch((error) => {
          if (!cancelled) {
            setMarketHits([])
            setMarketErr(error instanceof Error ? error.message : String(error))
          }
        })
        .finally(() => {
          if (!cancelled) setMarketSearching(false)
        })
    }, 450)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [marketQuery, mode])

  const pickMarketHit = (hit: MarketSearchHit) => {
    const npmInstallable =
      hit.source === 'npm' || (hit.source === 'mcp-registry' && hit.meta?.installable === true)
    if (npmInstallable) {
      setRef(hit.installRef)
      setVersion(hit.version && hit.version !== 'latest' ? hit.version : '')
      if (hit.description) setDescription(hit.description)
      setPreview(null)
      setMarketNotice(null)
      setMode('ref')
      return
    }
    if (hit.source === 'github') {
      setMarketNotice(null)
      setGithubRef(hit.installRef)
      setGithubSubdir('')
      setGithubPreview(null)
      setMode('github')
      void loadGithubPreview(hit.installRef)
      return
    }
    if (hit.source === 'clawhub') {
      setMarketNotice(null)
      setClawhubRef(`clawhub:${hit.installRef}`)
      setClawhubPreview(null)
      setMode('clawhub')
      void loadClawhubPreview(`clawhub:${hit.installRef}`)
      return
    }
  }

  /** ClawHub 预览：ZIP 文件清单 + SKILL.md 摘要 + 官方元数据。 */
  const loadClawhubPreview = async (raw: string, version?: string) => {
    const query = raw.trim()
    if (!query) return
    setClawhubLoading(true)
    setErr(null)
    try {
      const result = await pluginHubApi.resolveClawhub({
        ref: query,
        version: version?.trim() || undefined,
      })
      setClawhubPreview(result)
      setDescription((prev) =>
        prev.trim() ? prev : (result.preview.description ?? '').slice(0, 200),
      )
    } catch (error) {
      setClawhubPreview(null)
      setErr(error instanceof Error ? error.message : String(error))
    } finally {
      setClawhubLoading(false)
    }
  }

  const submitClawhub = async () => {
    if (!clawhubPreview) return
    setSaving(true)
    setErr(null)
    try {
      const entry = await pluginHubApi.installClawhub({
        ref: clawhubRef.trim(),
        name: name.trim() || undefined,
        description: description.trim() || undefined,
      })
      await onSaved(entry.id)
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }

  /** GitHub 预览：仓库元数据 + SKILL.md 候选 + 深度 ≤2 子目录。 */
  const loadGithubPreview = async (raw: string, subdir?: string) => {
    const query = raw.trim()
    if (!query) return
    setGithubLoading(true)
    setErr(null)
    try {
      const result = await pluginHubApi.resolveGithub({
        ref: query,
        subdir: subdir?.trim() || undefined,
      })
      setGithubPreview(result)
      setGithubSubdir(result.subdir ?? '')
      setDescription((prev) =>
        prev.trim() ? prev : (result.preview.description ?? '').slice(0, 200),
      )
    } catch (error) {
      setGithubPreview(null)
      setErr(error instanceof Error ? error.message : String(error))
    } finally {
      setGithubLoading(false)
    }
  }

  const submitGithub = async () => {
    if (!githubPreview) return
    setSaving(true)
    setErr(null)
    try {
      const entry = await pluginHubApi.installGithub({
        ref: githubRef.trim(),
        subdir: githubSubdir.trim() || undefined,
        name: name.trim() || undefined,
        description: description.trim() || undefined,
      })
      await onSaved(entry.id)
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }

  const parseEnv = (): Record<string, string> | undefined => {
    try {
      const parsed = JSON.parse(envJson) as Record<string, string>
      return Object.keys(parsed).length > 0 ? parsed : undefined
    } catch {
      return undefined
    }
  }

  const pickHit = (hit: SearchPluginRefHit) => {
    setRef(hit.name)
    setVersion(hit.version && hit.version !== 'latest' ? hit.version : '')
    if (hit.description) setDescription(hit.description)
    setPreview(null)
    setSearchHits([])
    setSearchErr(null)
  }

  const runPreview = async () => {
    if (!ref.trim()) return
    setErr(null)
    try {
      const result = await pluginHubApi.resolveRef({
        ref: ref.trim(),
        version: version.trim() || undefined,
      })
      setPreview(result)
      if (!name.trim()) setName(result.suggestedName)
    } catch (error) {
      setPreview(null)
      setErr(error instanceof Error ? error.message : String(error))
    }
  }

  const submitRef = async () => {
    setSaving(true)
    setErr(null)
    try {
      const entry = await pluginHubApi.installRef({
        ref: ref.trim(),
        name: name.trim() || undefined,
        version: version.trim() || undefined,
        description: description.trim() || undefined,
        env: parseEnv(),
      })
      await onSaved(entry.id)
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }

  const submitManual = async () => {
    setSaving(true)
    setErr(null)
    const config =
      kind === 'mcp'
        ? { ...mcp, installSource: 'manual' as const }
        : kind === 'skill'
          ? skill
          : plugin
    const body: InstallPluginRequest = {
      kind,
      name,
      description: description || undefined,
      config,
    }

    try {
      const entry = await pluginHubApi.install(body)
      await onSaved(entry.id)
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }

  const onImportFile = async (file: File | undefined) => {
    if (!file) return
    setErr(null)
    try {
      const text = await file.text()
      setImportContent(text)
      setImportResult(null)
      const lower = file.name.toLowerCase()
      if (lower.endsWith('.toml') || lower.includes('config.toml')) setImportSource('codex')
      else if (lower.endsWith('.json') || lower.includes('mcp')) setImportSource('claude')
      else setImportSource('auto')
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error))
    }
  }

  const submitImport = async () => {
    setSaving(true)
    setErr(null)
    setImportResult(null)
    try {
      const result = await pluginHubApi.importConfig({
        content: importContent,
        source: importSource,
        onExists: 'skip',
      })
      setImportResult(result)
      if (result.installed.length > 0) {
        await onSaved(result.installed[0]?.id)
      } else if (result.errors.length > 0 && result.skipped.length === 0) {
        setErr(result.errors.map((e) => e.message).join('; '))
      }
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }

  const modeBtn = (id: InstallMode, label: string) => (
    <button
      type="button"
      className={mode === id ? 'rounded bg-gray-200 px-3 py-1' : 'rounded px-3 py-1 text-gray-600'}
      onClick={() => {
        setMode(id)
        setErr(null)
        setImportResult(null)
      }}
    >
      {label}
    </button>
  )

  const canSubmit =
    mode === 'market'
      ? false
      : mode === 'ref'
        ? Boolean(ref.trim())
        : mode === 'github'
          ? Boolean(githubPreview && githubRef.trim())
          : mode === 'clawhub'
            ? Boolean(clawhubPreview && clawhubRef.trim() && !clawhubPreview.preview.suspicious)
            : mode === 'manual'
              ? Boolean(name.trim())
              : Boolean(importContent.trim())

  return (
    <PluginDialog title="安装插件" onClose={onClose}>
      <div className="mb-3 flex flex-wrap gap-2 text-sm">
        {modeBtn('market', '市场搜索')}
        {modeBtn('ref', 'npm 安装')}
        {modeBtn('github', 'GitHub 安装')}
        {modeBtn('clawhub', 'ClawHub 安装')}
        {modeBtn('manual', '手动配置')}
        {modeBtn('import', '导入配置')}
      </div>

      {mode === 'market' ? (
        <>
          <p className="mb-2 text-xs text-gray-500">
            并行搜索 npm、GitHub 全仓库、官方 MCP Registry 与 ClawHub skill。GitHub
            支持完整搜索语法（如 <code>topic:mcp-server</code>、<code>stars:&gt;100</code>、
            <code>repo:owner/name</code>）。
          </p>
          <label className="mb-2 block text-sm">
            搜索
            <input
              className="ui-field mt-1"
              placeholder="pdf / topic:mcp-server / stars:>500"
              value={marketQuery}
              onChange={(event) => setMarketQuery(event.target.value)}
              autoComplete="off"
            />
          </label>
          {marketRateLimited && (
            <p className="mb-2 text-xs text-amber-700">
              GitHub 匿名限速已触发，结果可能不完整；配置 GITHUB_TOKEN 可提升配额。
            </p>
          )}
          {(marketSearching || marketErr || marketHits.length > 0) && (
            <div className="ui-card mb-2 max-h-64 overflow-y-auto text-xs">
              {marketSearching && <p className="px-2 py-2 text-orange-700">正在搜索市场…</p>}
              {marketErr && !marketSearching && (
                <p className="px-2 py-2 text-red-600">{marketErr}</p>
              )}
              {!marketSearching &&
                marketHits.map((hit) => (
                  <button
                    key={`${hit.source}:${hit.installRef}`}
                    type="button"
                    className="flex w-full flex-col items-start gap-0.5 border-t border-gray-100 px-2 py-2 text-left hover:bg-orange-50"
                    onClick={() => pickMarketHit(hit)}
                  >
                    <span className="flex w-full items-center gap-2">
                      <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[10px] text-gray-600">
                        {SOURCE_LABEL[hit.source]}
                      </span>
                      <span className="truncate font-mono text-[11px] text-gray-900">
                        {hit.name}
                      </span>
                      {typeof hit.stars === 'number' && (
                        <span className="ml-auto shrink-0 text-[10px] text-gray-400">
                          ★ {hit.stars}
                        </span>
                      )}
                    </span>
                    <span className="line-clamp-2 text-[11px] text-gray-500">
                      {hit.description || '无描述'}
                      {hit.version ? ` · v${hit.version}` : ''}
                      {hit.meta?.transport ? ` · ${hit.meta.transport}` : ''}
                    </span>
                  </button>
                ))}
              {!marketSearching &&
                !marketErr &&
                marketHits.length === 0 &&
                marketQuery.trim().length >= 2 && (
                  <p className="px-2 py-2 text-gray-400">未找到匹配条目</p>
                )}
            </div>
          )}
          {marketNotice && <p className="mb-2 text-xs text-gray-600">{marketNotice}</p>}
          <p className="text-xs text-gray-400">
            点击 npm 包或 Registry 的 npm 条目继续走 npm 安装；点击 GitHub 仓库或 ClawHub skill
            进入预览后按 skill 书 / plugin 书安装。
          </p>
        </>
      ) : mode === 'ref' ? (
        <>
          <p className="mb-2 text-xs text-gray-500">
            输入关键词模糊搜索相似 npm 包（如 browser、mcp），或直接填写完整包名
          </p>
          <label className="mb-2 block text-sm">
            npm 包名 / 搜索
            <input
              className="ui-field mt-1 font-mono text-xs"
              placeholder="browser-use / mcp"
              value={ref}
              onChange={(event) => {
                setRef(event.target.value)
                setPreview(null)
              }}
              autoComplete="off"
            />
          </label>
          {(searching || searchErr || searchHits.length > 0) && (
            <div className="ui-card mb-2 max-h-44 overflow-y-auto text-xs">
              {searching && <p className="px-2 py-2 text-orange-700">正在搜索相似插件…</p>}
              {searchErr && !searching && <p className="px-2 py-2 text-red-600">{searchErr}</p>}
              {!searching &&
                searchHits.map((hit) => (
                  <button
                    key={hit.name}
                    type="button"
                    className="flex w-full flex-col items-start gap-0.5 border-t border-gray-100 px-2 py-2 text-left hover:bg-orange-50"
                    onClick={() => pickHit(hit)}
                  >
                    <span className="font-mono text-[11px] text-gray-900">{hit.name}</span>
                    <span className="line-clamp-2 text-[11px] text-gray-500">
                      {hit.description || '无描述'} · v{hit.version}
                    </span>
                  </button>
                ))}
              {!searching && !searchErr && searchHits.length === 0 && ref.trim().length >= 2 && (
                <p className="px-2 py-2 text-gray-400">未找到相似包</p>
              )}
            </div>
          )}
          <div className="mb-2 flex gap-2">
            <label className="block flex-1 text-sm">
              版本（可选）
              <input
                className="ui-field mt-1 font-mono text-xs"
                value={version}
                onChange={(event) => setVersion(event.target.value)}
              />
            </label>
            <button
              type="button"
              className="ui-btn-ghost mt-5 shrink-0"
              onClick={() => void runPreview()}
            >
              解析预览
            </button>
          </div>
          {preview && (
            <div className="mb-2 rounded bg-gray-50 p-2 text-xs text-gray-600">
              本地安装：npm install --prefix data/plugins/[id] {preview.installSpec}
            </div>
          )}
          <label className="mb-2 block text-sm">
            名称（可选，默认自动推导）
            <input
              className="ui-field mt-1"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className="mb-2 block text-sm">
            说明（可选）
            <input
              className="ui-field mt-1"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </label>
          <label className="mb-2 block text-sm">
            env（JSON，可选）
            <textarea
              className="ui-field mt-1 font-mono text-xs"
              rows={2}
              value={envJson}
              onChange={(event) => setEnvJson(event.target.value)}
            />
          </label>
        </>
      ) : mode === 'github' ? (
        <>
          <p className="mb-2 text-xs text-gray-500">
            支持 <code>owner/repo</code>、<code>owner/repo@branch</code>、
            <code>owner/repo/subdir</code> 与完整 GitHub URL。下载 tarball 后按目录自动识别 skill 书
            / plugin 书；纯 MCP server 仓库请改用 npm 包名安装（不执行仓库内构建）。
          </p>
          <div className="mb-2 flex gap-2">
            <label className="block flex-1 text-sm">
              GitHub 引用
              <input
                className="ui-field mt-1 font-mono text-xs"
                placeholder="anthropics/skills/skills/pdf"
                value={githubRef}
                onChange={(event) => {
                  setGithubRef(event.target.value)
                  setGithubPreview(null)
                }}
                autoComplete="off"
              />
            </label>
            <button
              type="button"
              className="ui-btn-ghost mt-5 shrink-0"
              disabled={githubLoading || !githubRef.trim()}
              onClick={() => void loadGithubPreview(githubRef, githubSubdir)}
            >
              {githubLoading ? '解析中…' : '解析预览'}
            </button>
          </div>
          {githubPreview && (
            <div className="ui-card mb-2 max-h-64 overflow-y-auto p-2 text-xs">
              <p className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-[11px] text-gray-900">
                  {githubPreview.preview.fullName}
                </span>
                <span className="text-gray-400">★ {githubPreview.preview.stars}</span>
                {githubPreview.preview.license && (
                  <span className="text-gray-400">{githubPreview.preview.license}</span>
                )}
                {githubPreview.preview.language && (
                  <span className="text-gray-400">{githubPreview.preview.language}</span>
                )}
                <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[10px] text-gray-600">
                  {githubPreview.preview.defaultBranch}
                </span>
              </p>
              {githubPreview.preview.description && (
                <p className="mt-1 line-clamp-2 text-[11px] text-gray-500">
                  {githubPreview.preview.description}
                </p>
              )}
              <p className="mt-2 text-gray-600">
                SKILL.md 候选 {githubPreview.preview.skillCandidates.length}
                {githubSubdir ? ` · 书根 ${githubSubdir}` : ' · 书根为仓库根'}
              </p>
              <div className="mt-1 flex flex-wrap gap-1">
                <button
                  type="button"
                  className={
                    githubSubdir === ''
                      ? 'rounded bg-orange-100 px-2 py-0.5 text-[10px] text-orange-800'
                      : 'rounded bg-gray-100 px-2 py-0.5 text-[10px] text-gray-600'
                  }
                  onClick={() => setGithubSubdir('')}
                >
                  仓库根
                </button>
                {githubPreview.preview.skillCandidates.map((candidate) => (
                  <button
                    key={candidate.skillMd}
                    type="button"
                    title={candidate.description}
                    className={
                      githubSubdir === candidate.dir
                        ? 'rounded bg-orange-100 px-2 py-0.5 text-[10px] text-orange-800'
                        : 'rounded bg-gray-100 px-2 py-0.5 text-[10px] text-gray-600'
                    }
                    onClick={() => setGithubSubdir(candidate.dir)}
                  >
                    {candidate.name || candidate.dir || '(仓库根)'}
                  </button>
                ))}
              </div>
              {githubPreview.preview.subdirs.length > 0 && (
                <label className="mt-2 block text-[11px] text-gray-500">
                  或选择子目录
                  <select
                    className="ui-select mt-1 text-xs"
                    value={githubSubdir}
                    onChange={(event) => setGithubSubdir(event.target.value)}
                  >
                    <option value="">仓库根</option>
                    {githubPreview.preview.subdirs.map((dir) => (
                      <option key={dir.dir} value={dir.dir}>
                        {dir.dir}
                        {dir.hasSkills ? ' · 含 SKILL.md' : ''}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {githubPreview.preview.readme && (
                <details className="mt-2">
                  <summary className="cursor-pointer text-[11px] text-gray-500">
                    README（截断）
                  </summary>
                  <pre className="mt-1 max-h-32 overflow-y-auto whitespace-pre-wrap text-[10px] text-gray-500">
                    {githubPreview.preview.readme}
                  </pre>
                </details>
              )}
            </div>
          )}
          <label className="mb-2 block text-sm">
            名称（可选，默认取插件名或目录名）
            <input
              className="ui-field mt-1"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className="mb-2 block text-sm">
            说明（可选）
            <input
              className="ui-field mt-1"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </label>
        </>
      ) : mode === 'clawhub' ? (
        <>
          <p className="mb-2 text-xs text-gray-500">
            支持 <code>clawhub:owner/slug</code>、<code>owner/slug</code> 与 ClawHub 条目
            URL。下载官方 ZIP 后安全解压并登记为 skill 书，不执行包内脚本；被 ClawHub 标记为可疑的
            skill 会拒绝安装。
          </p>
          <div className="mb-2 flex gap-2">
            <label className="block flex-1 text-sm">
              ClawHub 引用
              <input
                className="ui-field mt-1 font-mono text-xs"
                placeholder="clawhub:awspace/pdf"
                value={clawhubRef}
                onChange={(event) => {
                  setClawhubRef(event.target.value)
                  setClawhubPreview(null)
                }}
                autoComplete="off"
              />
            </label>
            <button
              type="button"
              className="ui-btn-ghost mt-5 shrink-0"
              disabled={clawhubLoading || !clawhubRef.trim()}
              onClick={() => void loadClawhubPreview(clawhubRef)}
            >
              {clawhubLoading ? '解析中…' : '解析预览'}
            </button>
          </div>
          {clawhubPreview && (
            <div className="ui-card mb-2 max-h-64 overflow-y-auto p-2 text-xs">
              <p className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-[11px] text-gray-900">
                  {clawhubPreview.installRef}
                </span>
                <span className="text-gray-400">{clawhubPreview.preview.name}</span>
                {clawhubPreview.preview.version && (
                  <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[10px] text-gray-600">
                    v{clawhubPreview.preview.version}
                  </span>
                )}
                {typeof clawhubPreview.preview.downloads === 'number' && (
                  <span className="text-gray-400">↓ {clawhubPreview.preview.downloads}</span>
                )}
                {typeof clawhubPreview.preview.stars === 'number' && (
                  <span className="text-gray-400">★ {clawhubPreview.preview.stars}</span>
                )}
              </p>
              {clawhubPreview.preview.description && (
                <p className="mt-1 line-clamp-3 text-[11px] text-gray-500">
                  {clawhubPreview.preview.description}
                </p>
              )}
              {clawhubPreview.preview.suspicious && (
                <p className="mt-1 text-[11px] text-red-600">
                  ClawHub 将该 skill 标记为可疑，安装会被拒绝。
                </p>
              )}
              <p className="mt-2 text-gray-600">
                文件 {clawhubPreview.preview.files.length} 个
                {clawhubPreview.preview.publishedAt
                  ? ` · 发布 ${clawhubPreview.preview.publishedAt.slice(0, 10)}`
                  : ''}
              </p>
              <details className="mt-1">
                <summary className="cursor-pointer text-[11px] text-gray-500">文件清单</summary>
                <ul className="mt-1 max-h-24 overflow-y-auto font-mono text-[10px] text-gray-500">
                  {clawhubPreview.preview.files.slice(0, 40).map((file) => (
                    <li key={file}>{file}</li>
                  ))}
                  {clawhubPreview.preview.files.length > 40 && (
                    <li>… 其余 {clawhubPreview.preview.files.length - 40} 个</li>
                  )}
                </ul>
              </details>
              {clawhubPreview.preview.skillMd && (
                <details className="mt-2">
                  <summary className="cursor-pointer text-[11px] text-gray-500">
                    SKILL.md（截断）
                  </summary>
                  <pre className="mt-1 max-h-32 overflow-y-auto whitespace-pre-wrap text-[10px] text-gray-500">
                    {clawhubPreview.preview.skillMd}
                  </pre>
                </details>
              )}
            </div>
          )}
          <label className="mb-2 block text-sm">
            名称（可选，默认取 SKILL.md 的 name）
            <input
              className="ui-field mt-1"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className="mb-2 block text-sm">
            说明（可选）
            <input
              className="ui-field mt-1"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </label>
        </>
      ) : mode === 'manual' ? (
        <>
          <label className="mb-2 block text-sm">
            类型
            <select
              className="ui-select mt-1"
              value={kind}
              onChange={(event) => setKind(event.target.value as PluginKind)}
            >
              <option value="mcp">MCP Server</option>
              <option value="skill">Skill</option>
              <option value="plugin">Plugin 包</option>
            </select>
          </label>
          <label className="mb-2 block text-sm">
            名称
            <input
              className="ui-field mt-1"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className="mb-2 block text-sm">
            说明（可选）
            <input
              className="ui-field mt-1"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </label>
          {kind === 'mcp' && <McpConfigForm value={mcp} onChange={setMcp} />}
          {kind === 'skill' && <SkillConfigForm value={skill} onChange={setSkill} />}
          {kind === 'plugin' && <PluginConfigForm value={plugin} onChange={setPlugin} />}
        </>
      ) : (
        <>
          <p className="mb-2 text-xs text-gray-500">
            粘贴或上传 Claude <code>.mcp.json</code>（mcpServers）或 Codex <code>config.toml</code>
            （[mcp_servers.*]）。仅导入 stdio MCP；HTTP/SSE 会跳过。
          </p>
          <label className="mb-2 block text-sm">
            格式
            <select
              className="ui-select mt-1"
              value={importSource}
              onChange={(event) => setImportSource(event.target.value as PluginImportSource)}
            >
              <option value="auto">自动识别</option>
              <option value="claude">Claude JSON</option>
              <option value="codex">Codex TOML</option>
            </select>
          </label>
          <label className="mb-2 block text-sm">
            上传文件
            <input
              className="mt-1 block w-full text-xs"
              type="file"
              accept=".json,.toml,.txt,application/json,text/plain"
              onChange={(event) => void onImportFile(event.target.files?.[0])}
            />
          </label>
          <label className="mb-2 block text-sm">
            配置文本
            <textarea
              className="ui-field mt-1 font-mono text-xs"
              rows={10}
              placeholder={`{\n  "mcpServers": {\n    "example": {\n      "command": "npx",\n      "args": ["-y", "@modelcontextprotocol/server-memory"]\n    }\n  }\n}`}
              value={importContent}
              onChange={(event) => {
                setImportContent(event.target.value)
                setImportResult(null)
              }}
            />
          </label>
          {importResult && (
            <div className="mb-2 max-h-40 overflow-y-auto rounded bg-gray-50 p-2 text-xs text-gray-700">
              <p>
                识别为 <strong>{importResult.detectedSource}</strong> · 安装{' '}
                {importResult.installed.length} · 跳过 {importResult.skipped.length} · 错误{' '}
                {importResult.errors.length}
              </p>
              {importResult.installed.map((e) => (
                <p key={e.id} className="text-green-700">
                  + {e.name} ({e.status})
                </p>
              ))}
              {importResult.skipped.map((s) => (
                <p key={`${s.name}-${s.reason}`} className="text-amber-700">
                  ~ {s.name}: {s.reason}
                </p>
              ))}
              {importResult.errors.map((e, i) => (
                <p key={`${e.name ?? 'err'}-${i}`} className="text-red-600">
                  ! {e.name ? `${e.name}: ` : ''}
                  {e.message}
                </p>
              ))}
            </div>
          )}
        </>
      )}

      {err && <p className="mt-2 text-sm text-red-600">{err}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" className="ui-btn-ghost" onClick={onClose}>
          {mode === 'market' ? '关闭' : '取消'}
        </button>
        {mode !== 'market' && (
          <button
            type="button"
            disabled={saving || !canSubmit}
            className="ui-btn-primary"
            onClick={() =>
              void (mode === 'ref'
                ? submitRef()
                : mode === 'github'
                  ? submitGithub()
                  : mode === 'clawhub'
                    ? submitClawhub()
                    : mode === 'manual'
                      ? submitManual()
                      : submitImport())
            }
          >
            {saving ? '处理中…' : mode === 'import' ? '导入' : '安装'}
          </button>
        )}
      </div>
    </PluginDialog>
  )
}
