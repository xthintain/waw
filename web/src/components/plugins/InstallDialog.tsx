import { useEffect, useState } from 'react'
import type {
  ImportPluginsResult,
  InstallPluginRequest,
  McpHubConfig,
  PluginImportSource,
  PluginKind,
  PluginPackageConfig,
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

type InstallMode = 'ref' | 'manual' | 'import'

export function InstallDialog({ onClose, onSaved }: InstallDialogProps) {
  const [mode, setMode] = useState<InstallMode>('ref')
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
    mode === 'ref'
      ? Boolean(ref.trim())
      : mode === 'manual'
        ? Boolean(name.trim())
        : Boolean(importContent.trim())

  return (
    <PluginDialog title="安装插件" onClose={onClose}>
      <div className="mb-3 flex flex-wrap gap-2 text-sm">
        {modeBtn('ref', 'npm 安装')}
        {modeBtn('manual', '手动配置')}
        {modeBtn('import', '导入配置')}
      </div>

      {mode === 'ref' ? (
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
          取消
        </button>
        <button
          type="button"
          disabled={saving || !canSubmit}
          className="ui-btn-primary"
          onClick={() =>
            void (mode === 'ref'
              ? submitRef()
              : mode === 'manual'
                ? submitManual()
                : submitImport())
          }
        >
          {saving ? '处理中…' : mode === 'import' ? '导入' : '安装'}
        </button>
      </div>
    </PluginDialog>
  )
}
