import { useCallback, useEffect, useState } from 'react'
import type { ShellPolicySettings, WorkspaceSettings } from '@waw/shared-types'
import { ModelsHub } from '../components/models/ModelsHub'
import { formatApiError, settingsApi } from '../services/api'

type SettingsTab = 'workspace' | 'models'

function linesToList(text: string): string[] {
  return text
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
}

function listToLines(list: string[]): string {
  return list.join('\n')
}

export function SettingsPage() {
  const [tab, setTab] = useState<SettingsTab>('workspace')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)
  const [workspaceRoot, setWorkspaceRoot] = useState('')
  const [whitelistText, setWhitelistText] = useState('')
  const [blacklistText, setBlacklistText] = useState('')
  const [allowCustomCwd, setAllowCustomCwd] = useState(false)
  const [updatedAt, setUpdatedAt] = useState<string | null>(null)

  const applySettings = useCallback((s: WorkspaceSettings) => {
    setWorkspaceRoot(s.workspaceRoot)
    setWhitelistText(listToLines(s.shell.whitelist))
    setBlacklistText(listToLines(s.shell.blacklist))
    setAllowCustomCwd(s.shell.allowCustomCwd)
    setUpdatedAt(s.updatedAt)
  }, [])

  const reload = useCallback(async () => {
    setLoading(true)
    setErr(null)
    try {
      applySettings(await settingsApi.get())
    } catch (e) {
      setErr(formatApiError(e))
    } finally {
      setLoading(false)
    }
  }, [applySettings])

  useEffect(() => {
    void reload()
  }, [reload])

  async function save(): Promise<void> {
    setSaving(true)
    setErr(null)
    setOk(null)
    try {
      const shell: ShellPolicySettings = {
        whitelist: linesToList(whitelistText),
        blacklist: linesToList(blacklistText),
        allowCustomCwd,
      }
      const next = await settingsApi.update({ workspaceRoot, shell })
      applySettings(next)
      setOk('已保存')
    } catch (e) {
      setErr(formatApiError(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="mx-auto max-w-5xl">
      <div className="mb-4">
        <h2 className="text-xl font-semibold">设置</h2>
        <p className="mt-1 text-sm text-gray-500">
          工作区路径、Shell 权限分层与模型配置（全局一份，作用于本机 agent-service）
        </p>
      </div>

      <div className="mb-4 flex flex-wrap gap-2 text-sm">
        {(
          [
            { id: 'workspace' as const, label: '工作区与权限' },
            { id: 'models' as const, label: '模型' },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={
              tab === t.id
                ? 'rounded bg-gray-900 px-3 py-1.5 text-white'
                : 'rounded bg-gray-100 px-3 py-1.5 text-gray-700 hover:bg-gray-200'
            }
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'models' ? (
        <ModelsHub />
      ) : (
        <div className="space-y-5 rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
          {loading ? <p className="text-sm text-gray-500">加载中…</p> : null}
          {err ? <p className="text-sm text-red-600">{err}</p> : null}
          {ok ? <p className="text-sm text-emerald-700">{ok}</p> : null}

          <label className="block text-sm">
            <span className="mb-1 block font-medium text-gray-800">工作区根目录</span>
            <input
              className="w-full rounded-lg border border-gray-200 px-3 py-2 font-mono text-sm outline-none focus:border-gray-400"
              value={workspaceRoot}
              onChange={(e) => setWorkspaceRoot(e.target.value)}
              disabled={loading || saving}
              placeholder="/path/to/workspace"
            />
            <span className="mt-1 block text-xs text-gray-500">
              shell_exec / Git 信息默认落在此目录；当前生效路径以上方为准。
            </span>
          </label>

          <div className="rounded-lg border border-amber-100 bg-amber-50/80 px-3 py-2 text-xs text-amber-950/80">
            <p className="font-medium">Shell 权限分层（方案 C）</p>
            <ul className="mt-1 list-disc pl-4 leading-5">
              <li>黑名单命中 → 弹窗请求越权批准；拒绝则不执行</li>
              <li>白名单非空 → 还必须命中白名单（不可越权）</li>
              <li>白名单为空 → 仅黑名单触发审批（默认放行）</li>
              <li>规则为整行 glob，`*` 通配，一行一条</li>
            </ul>
          </div>

          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={allowCustomCwd}
              onChange={(e) => setAllowCustomCwd(e.target.checked)}
              disabled={loading || saving}
            />
            <span>允许 shell_exec 使用工作区内的自定义 cwd（仍不可越出根目录）</span>
          </label>

          <div className="grid gap-4 md:grid-cols-2">
            <label className="block text-sm">
              <span className="mb-1 block font-medium text-gray-800">白名单</span>
              <textarea
                className="h-48 w-full rounded-lg border border-gray-200 px-3 py-2 font-mono text-xs outline-none focus:border-gray-400"
                value={whitelistText}
                onChange={(e) => setWhitelistText(e.target.value)}
                disabled={loading || saving}
                placeholder={'git *\nls *\npwd'}
              />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-medium text-gray-800">黑名单</span>
              <textarea
                className="h-48 w-full rounded-lg border border-gray-200 px-3 py-2 font-mono text-xs outline-none focus:border-gray-400"
                value={blacklistText}
                onChange={(e) => setBlacklistText(e.target.value)}
                disabled={loading || saving}
                placeholder={'sudo *\nrm -rf *'}
              />
            </label>
          </div>

          <div className="flex items-center justify-between gap-3">
            <p className="text-xs text-gray-400">
              {updatedAt ? `上次更新：${new Date(updatedAt).toLocaleString()}` : null}
            </p>
            <button
              type="button"
              className="rounded bg-gray-900 px-4 py-2 text-sm text-white disabled:opacity-50"
              disabled={loading || saving}
              onClick={() => void save()}
            >
              {saving ? '保存中…' : '保存设置'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
