import { useEffect, useState } from 'react'
import type {
  InstallPluginRequest,
  McpHubConfig,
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

export function InstallDialog({ onClose, onSaved }: InstallDialogProps) {
  const [mode, setMode] = useState<'ref' | 'manual'>('ref')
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

  return (
    <PluginDialog title="安装插件" onClose={onClose}>
      <div className="mb-3 flex gap-2 text-sm">
        <button
          type="button"
          className={
            mode === 'ref' ? 'rounded bg-gray-200 px-3 py-1' : 'rounded px-3 py-1 text-gray-600'
          }
          onClick={() => setMode('ref')}
        >
          npm 安装
        </button>
        <button
          type="button"
          className={
            mode === 'manual' ? 'rounded bg-gray-200 px-3 py-1' : 'rounded px-3 py-1 text-gray-600'
          }
          onClick={() => setMode('manual')}
        >
          手动配置
        </button>
      </div>

      {mode === 'ref' ? (
        <>
          <p className="mb-2 text-xs text-gray-500">
            输入关键词模糊搜索相似 npm 包（如 browser、mcp），或直接填写完整包名
          </p>
          <label className="mb-2 block text-sm">
            npm 包名 / 搜索
            <input
              className="mt-1 w-full rounded border px-2 py-1 font-mono text-xs"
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
            <div className="mb-2 max-h-44 overflow-y-auto rounded border border-gray-200 bg-white text-xs shadow-sm">
              {searching && <p className="px-2 py-2 text-sky-700">正在搜索相似插件…</p>}
              {searchErr && !searching && <p className="px-2 py-2 text-red-600">{searchErr}</p>}
              {!searching &&
                searchHits.map((hit) => (
                  <button
                    key={hit.name}
                    type="button"
                    className="flex w-full flex-col items-start gap-0.5 border-t border-gray-100 px-2 py-2 text-left hover:bg-sky-50"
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
                className="mt-1 w-full rounded border px-2 py-1 font-mono text-xs"
                value={version}
                onChange={(event) => setVersion(event.target.value)}
              />
            </label>
            <button
              type="button"
              className="mt-5 shrink-0 rounded border px-2 py-1 text-sm"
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
              className="mt-1 w-full rounded border px-2 py-1"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className="mb-2 block text-sm">
            说明（可选）
            <input
              className="mt-1 w-full rounded border px-2 py-1"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </label>
          <label className="mb-2 block text-sm">
            env（JSON，可选）
            <textarea
              className="mt-1 w-full rounded border px-2 py-1 font-mono text-xs"
              rows={2}
              value={envJson}
              onChange={(event) => setEnvJson(event.target.value)}
            />
          </label>
        </>
      ) : (
        <>
          <label className="mb-2 block text-sm">
            类型
            <select
              className="mt-1 w-full rounded border px-2 py-1"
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
              className="mt-1 w-full rounded border px-2 py-1"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className="mb-2 block text-sm">
            说明（可选）
            <input
              className="mt-1 w-full rounded border px-2 py-1"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </label>
          {kind === 'mcp' && <McpConfigForm value={mcp} onChange={setMcp} />}
          {kind === 'skill' && <SkillConfigForm value={skill} onChange={setSkill} />}
          {kind === 'plugin' && <PluginConfigForm value={plugin} onChange={setPlugin} />}
        </>
      )}

      {err && <p className="mt-2 text-sm text-red-600">{err}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" className="rounded border px-3 py-1 text-sm" onClick={onClose}>
          取消
        </button>
        <button
          type="button"
          disabled={saving || (mode === 'ref' ? !ref.trim() : !name.trim())}
          className="rounded bg-gray-900 px-3 py-1 text-sm text-white disabled:opacity-50"
          onClick={() => void (mode === 'ref' ? submitRef() : submitManual())}
        >
          {saving ? '安装中…' : '安装'}
        </button>
      </div>
    </PluginDialog>
  )
}
