import { useCallback, useEffect, useState } from 'react'
import type { CreateRemoteTargetRequest, RemoteTarget } from '@waw/shared-types'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { formatApiError, remoteTargetsApi } from '../../services/api'

type Row = RemoteTarget & { status: string; hostname?: string; lastError?: string }

export function RemoteTargetsPanel() {
  const [rows, setRows] = useState<Row[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [pendingDelete, setPendingDelete] = useState<Row | null>(null)
  const [name, setName] = useState('本机远端')
  const [authKind, setAuthKind] = useState<'local' | 'sshConfig' | 'privateKey' | 'agentWs'>(
    'local',
  )
  const [host, setHost] = useState('')
  const [port, setPort] = useState('22')
  const [user, setUser] = useState('')
  const [sshConfigHost, setSshConfigHost] = useState('')
  const [privateKeyPath, setPrivateKeyPath] = useState('~/.ssh/id_ed25519')
  const [agentId, setAgentId] = useState('')
  const [remoteRoot, setRemoteRoot] = useState('/tmp/waw-remote-ws')

  const reload = useCallback(async () => {
    setLoading(true)
    setErr(null)
    try {
      setRows(await remoteTargetsApi.list())
    } catch (e) {
      setErr(formatApiError(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  async function create(): Promise<void> {
    setBusy(true)
    setErr(null)
    try {
      const body: CreateRemoteTargetRequest = {
        name: name.trim() || 'remote',
        remoteWorkspaceRoot: remoteRoot.trim(),
        auth:
          authKind === 'local'
            ? { kind: 'local' }
            : authKind === 'sshConfig'
              ? { kind: 'sshConfig', sshConfigHost: sshConfigHost.trim() }
              : authKind === 'agentWs'
                ? { kind: 'agentWs', agentId: agentId.trim() }
                : { kind: 'privateKey', privateKeyPath: privateKeyPath.trim() },
      }
      if (authKind === 'privateKey') {
        body.host = host.trim()
        body.user = user.trim() || undefined
        const p = Number(port)
        if (Number.isFinite(p) && p > 0) body.port = p
      }
      if (authKind === 'agentWs') {
        body.host = agentId.trim() || undefined
      }
      await remoteTargetsApi.create(body)
      await reload()
    } catch (e) {
      setErr(formatApiError(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-gray-500">
        SSH 远程目标（类 VS Code Remote）。绑定到会话后，<code className="text-xs">shell_exec</code>{' '}
        在远端执行；Models Hub 仍在本机。开发可用「本机管道」auth。
      </p>
      {err && (
        <p className="text-sm text-red-600" role="alert">
          {err}
        </p>
      )}

      <div className="rounded-lg border border-gray-200 bg-white p-3">
        <h3 className="mb-2 text-sm font-medium text-gray-800">新建目标</h3>
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="text-xs">
            名称
            <input
              className="ui-field mt-0.5"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="text-xs">
            远端工作区根
            <input
              className="ui-field mt-0.5 font-mono"
              value={remoteRoot}
              onChange={(e) => setRemoteRoot(e.target.value)}
            />
          </label>
          <label className="text-xs">
            鉴权
            <select
              className="ui-field mt-0.5"
              value={authKind}
              onChange={(e) => setAuthKind(e.target.value as typeof authKind)}
            >
              <option value="local">本机管道（开发）</option>
              <option value="agentWs">预装 Agent（WS 逆向）</option>
              <option value="sshConfig">SSH config Host</option>
              <option value="privateKey">主机 + 私钥路径</option>
            </select>
          </label>
          {authKind === 'agentWs' && (
            <label className="text-xs">
              agentId
              <input
                className="ui-field mt-0.5 font-mono"
                value={agentId}
                onChange={(e) => setAgentId(e.target.value)}
                placeholder="pod-a / vm-1"
              />
            </label>
          )}
          {authKind === 'sshConfig' && (
            <label className="text-xs">
              Host 别名
              <input
                className="ui-field mt-0.5 font-mono"
                value={sshConfigHost}
                onChange={(e) => setSshConfigHost(e.target.value)}
                placeholder="myserver"
              />
            </label>
          )}
          {authKind === 'privateKey' && (
            <>
              <label className="text-xs">
                host
                <input
                  className="ui-field mt-0.5 font-mono"
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                />
              </label>
              <label className="text-xs">
                user
                <input
                  className="ui-field mt-0.5 font-mono"
                  value={user}
                  onChange={(e) => setUser(e.target.value)}
                />
              </label>
              <label className="text-xs">
                port
                <input
                  className="ui-field mt-0.5 font-mono"
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                />
              </label>
              <label className="text-xs">
                私钥路径
                <input
                  className="ui-field mt-0.5 font-mono"
                  value={privateKeyPath}
                  onChange={(e) => setPrivateKeyPath(e.target.value)}
                />
              </label>
            </>
          )}
        </div>
        <button
          type="button"
          className="ui-btn-primary mt-3"
          disabled={busy}
          onClick={() => void create()}
        >
          添加
        </button>
      </div>

      {loading ? (
        <p className="text-sm text-gray-400">加载中…</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-gray-400">暂无远程目标</p>
      ) : (
        <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200 bg-white">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
              <div className="min-w-0 flex-1">
                <div className="font-medium text-gray-900">{r.name}</div>
                <div className="truncate font-mono text-xs text-gray-500">
                  {r.auth.kind} · {r.remoteWorkspaceRoot}
                  {r.hostname ? ` · ${r.hostname}` : ''} · {r.status}
                </div>
                {r.lastError && <div className="truncate text-xs text-red-600">{r.lastError}</div>}
              </div>
              <button
                type="button"
                className="ui-btn-ghost !px-2 !py-1 text-xs"
                disabled={busy}
                onClick={() =>
                  void (async () => {
                    setBusy(true)
                    try {
                      await remoteTargetsApi.test(r.id)
                      await reload()
                    } catch (e) {
                      setErr(formatApiError(e))
                    } finally {
                      setBusy(false)
                    }
                  })()
                }
              >
                测试
              </button>
              <button
                type="button"
                className="ui-btn-danger !px-2 !py-1 text-xs"
                disabled={busy}
                onClick={() => setPendingDelete(r)}
              >
                删除
              </button>
            </li>
          ))}
        </ul>
      )}

      <ConfirmDialog
        open={pendingDelete != null}
        title="删除远程目标"
        message={pendingDelete ? `删除「${pendingDelete.name}」？` : ''}
        confirmLabel="删除"
        danger
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          const id = pendingDelete?.id
          setPendingDelete(null)
          if (!id) return
          void (async () => {
            setBusy(true)
            try {
              await remoteTargetsApi.remove(id)
              await reload()
            } catch (e) {
              setErr(formatApiError(e))
            } finally {
              setBusy(false)
            }
          })()
        }}
      />
    </div>
  )
}
