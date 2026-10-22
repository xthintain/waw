import { useEffect, useMemo, useState } from 'react'
import {
  applyHostToProfile,
  patchSshRemoteProfile,
  setSshPassphrase,
  useSshRemote,
  type SshConfigHost,
  type SshRemoteProfile,
} from '../../settings/ssh-remote'
import { remoteHomeDir } from '../../shell/ssh-discover'

/**
 * Settings → Remote Agent — DSH-style host list first, then credentials / default root.
 * Creating a project lives in RemoteProjectDialog (toolbar「远程」).
 */
export function SshRemotePanel() {
  const { profile, passphrase, discover, refresh } = useSshRemote()
  const [draft, setDraft] = useState<SshRemoteProfile>(profile)
  const [secret, setSecret] = useState(passphrase)
  const [query, setQuery] = useState('')
  const [testing, setTesting] = useState<string | null>(null)
  const [testResults, setTestResults] = useState<
    Record<string, { ok: boolean; detail: string; ms?: number }>
  >({})
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const hosts = discover?.hosts ?? []
  const keys = discover?.keys ?? []

  useEffect(() => {
    setDraft((current) => {
      if (current.sshConfigHost || current.host) return current
      if (!profile.sshConfigHost && !profile.host) return current
      return { ...profile }
    })
  }, [profile])

  useEffect(() => {
    setSecret(passphrase)
  }, [passphrase])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return hosts
    return hosts.filter(
      (h) =>
        h.alias.toLowerCase().includes(q) ||
        (h.hostName ?? '').toLowerCase().includes(q) ||
        (h.user ?? '').toLowerCase().includes(q),
    )
  }, [hosts, query])

  function selectHost(host: SshConfigHost) {
    setDraft((current) => {
      const next = { ...current, authKind: 'sshConfig' as const }
      applyHostToProfile(next, host)
      patchSshRemoteProfile(next)
      return next
    })
    setNote(`已选中 ${host.alias}`)
    setError('')
  }

  function updateRoot(value: string) {
    setDraft((current) => {
      const next = { ...current, remoteWorkspaceRoot: value }
      patchSshRemoteProfile(next)
      return next
    })
  }

  function onSecretChange(value: string) {
    setSecret(value)
    setSshPassphrase(value)
    setNote(value ? '口令已自动保存' : '口令已清除')
  }

  async function testHost(host: SshConfigHost) {
    setTesting(host.alias)
    setError('')
    setNote('')
    const started = performance.now()
    try {
      const home = await remoteHomeDir(host.alias, secret)
      const ms = Math.round(performance.now() - started)
      setTestResults((prev) => ({
        ...prev,
        [host.alias]: { ok: true, detail: home, ms },
      }))
      setNote(`${host.alias} 连通 · ${ms}ms · 家目录 ${home}`)
      if (
        !draft.remoteWorkspaceRoot.startsWith('/') ||
        draft.remoteWorkspaceRoot === '/tmp/waw-remote-ws'
      ) {
        updateRoot(home)
      }
      selectHost(host)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setTestResults((prev) => ({
        ...prev,
        [host.alias]: { ok: false, detail: message },
      }))
      setError(`${host.alias}：${message}`)
    } finally {
      setTesting(null)
    }
  }

  const usingDemo =
    discover?.warnings?.some((w) => /演示|demo/i.test(w)) === true && hosts.length <= 1
  const warnings = discover?.warnings ?? []

  return (
    <div className="ssh-form remote-settings">
      <div className="ssh-form-head">
        <div className="settings-section-copy">
          <h3>Remote Agent</h3>
          <p className="settings-row-note">
            管理本机 <code>~/.ssh/config</code> 主机与口令。创建远程项目请点工具栏「远程」。
          </p>
        </div>
        <button type="button" className="btn ghost" onClick={() => void refresh()}>
          重新扫描
        </button>
      </div>

      <p className="ssh-form-count">
        {discover
          ? `${hosts.length} 台主机 · ${keys.length} 把私钥${discover.configPath ? ` · ${discover.configPath}` : ''}`
          : '正在读取 ~/.ssh …'}
      </p>

      {usingDemo ? (
        <p className="ssh-banner ssh-banner-info">
          当前是演示数据。请确认 tui-host 已启动，再点「重新扫描」。
        </p>
      ) : null}

      {warnings.length ? (
        <ul className="ssh-warn-list">
          {warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      ) : null}

      <div className="remote-toolbar">
        <input
          className="theme-field"
          value={query}
          placeholder="搜索主机…"
          aria-label="搜索主机"
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>

      <div className="remote-host-table" role="table" aria-label="SSH 主机">
        <div className="remote-host-thead" role="row">
          <span>别名</span>
          <span>连接</span>
          <span>状态</span>
          <span>操作</span>
        </div>
        {filtered.length === 0 ? (
          <p className="remote-empty">没有主机。检查 ~/.ssh/config 或点重新扫描。</p>
        ) : (
          filtered.map((host) => {
            const selected = draft.sshConfigHost === host.alias
            const user = host.user ? `${host.user}@` : ''
            const name = host.hostName || host.alias
            const port = host.port && host.port !== 22 ? `:${host.port}` : ''
            const test = testResults[host.alias]
            return (
              <div
                key={host.alias}
                role="row"
                className={selected ? 'remote-host-tr on' : 'remote-host-tr'}
              >
                <button
                  type="button"
                  className="remote-host-pick"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => selectHost(host)}
                >
                  <strong>{host.alias}</strong>
                </button>
                <code className="remote-host-endpoint">
                  {user}
                  {name}
                  {port}
                </code>
                <span>
                  {test ? (
                    <span
                      className="remote-host-test"
                      data-status={test.ok ? 'ok' : 'fail'}
                      title={test.detail}
                    >
                      {test.ok ? (test.ms != null ? `${test.ms}ms` : 'OK') : '失败'}
                    </span>
                  ) : host.verified ? (
                    <i className="chip ok">已验证</i>
                  ) : (
                    <i className="chip">未测</i>
                  )}
                </span>
                <span className="remote-host-ops">
                  <button
                    type="button"
                    className="btn ghost"
                    disabled={testing === host.alias}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => void testHost(host)}
                  >
                    {testing === host.alias ? '…' : '测试'}
                  </button>
                  <button
                    type="button"
                    className={selected ? 'btn ghost on' : 'btn ghost'}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => selectHost(host)}
                  >
                    {selected ? '当前' : '选用'}
                  </button>
                </span>
              </div>
            )
          })
        )}
      </div>

      <div className="ssh-field">
        <span className="ssh-field-label">默认项目根</span>
        <span className="ssh-field-hint">新建远程项目时预填；也可在创建流程里浏览修改</span>
        <input
          className="theme-field wide"
          value={draft.remoteWorkspaceRoot}
          placeholder="/home/oem/ws"
          aria-label="默认项目根"
          onChange={(event) => updateRoot(event.target.value)}
        />
      </div>

      <div className="ssh-field">
        <span className="ssh-field-label">私钥口令</span>
        <span className="ssh-field-hint">加密私钥需要；自动写入本机数据库并同步到 SSH 宿主</span>
        <input
          className="theme-field wide"
          type="password"
          autoComplete="off"
          value={secret}
          placeholder="未设置"
          aria-label="口令"
          onChange={(event) => onSecretChange(event.target.value)}
        />
      </div>

      {note ? <p className="ssh-form-note">{note}</p> : null}
      {error ? <p className="form-error">{error}</p> : null}
    </div>
  )
}
