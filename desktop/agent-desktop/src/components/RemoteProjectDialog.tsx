import { useEffect, useMemo, useState } from 'react'
import {
  tuiFetchSessions,
  tuiPatchSessionMeta,
  tuiSetWorkspace,
  tuiUpsertProject,
} from '../agent/tui-host-api'
import {
  applyHostToProfile,
  ensureSshDiscover,
  getSshPassphrase,
  patchSshRemoteProfile,
  setSshPassphrase,
  useSshRemote,
  type SshConfigHost,
} from '../settings/ssh-remote'
import { remoteHomeDir } from '../shell/ssh-discover'
import { useDesktop } from '../store'
import { FolderBrowser } from './FolderBrowser'
import { ThemeSelect } from './settings/ThemeSelect'

type Step = 'host' | 'workspace' | 'confirm'

function hostLine(host: SshConfigHost): string {
  const user = host.user ? `${host.user}@` : ''
  const name = host.hostName || host.alias
  const port = host.port && host.port !== 22 ? `:${host.port}` : ''
  return `${user}${name}${port}`
}

/**
 * DSH-style remote project flow:
 *   1. pick a ~/.ssh/config host (or add manual)
 *   2. browse / enter remote workspace root
 *   3. name + create project
 */
export function RemoteProjectDialog() {
  const { dispatch, state } = useDesktop()
  const { discover, passphrase, refresh } = useSshRemote()
  const hosts = discover?.hosts ?? []
  const [step, setStep] = useState<Step>('host')
  const [query, setQuery] = useState('')
  const [alias, setAlias] = useState('')
  const [manual, setManual] = useState(false)
  const [manualHost, setManualHost] = useState('')
  const [manualUser, setManualUser] = useState('')
  const [manualPort, setManualPort] = useState('22')
  const [root, setRoot] = useState('')
  const [name, setName] = useState('')
  const [secret, setSecret] = useState(passphrase)
  const [browsing, setBrowsing] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testNote, setTestNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    void ensureSshDiscover()
  }, [])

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

  const selected = hosts.find((h) => h.alias === alias) ?? null
  const sshHost = manual ? manualHost.trim() : alias

  function pickHost(host: SshConfigHost) {
    setManual(false)
    setAlias(host.alias)
    setName(host.alias)
    setTestNote('')
    setError('')
    const next = { ...applyHostDraft(host) }
    patchSshRemoteProfile(next)
  }

  function applyHostDraft(host: SshConfigHost) {
    const draft = {
      name: host.alias,
      authKind: 'sshConfig' as const,
      sshConfigHost: host.alias,
      host: host.hostName ?? '',
      port: host.port ? String(host.port) : '22',
      user: host.user ?? '',
      privateKeyPath: host.identityFile ?? '',
      remoteWorkspaceRoot: root || '/tmp/waw-remote-ws',
    }
    applyHostToProfile(draft, host)
    return draft
  }

  async function testSelected() {
    const host = sshHost
    if (!host) {
      setError('请先选择或填写一台主机')
      return
    }
    setTesting(true)
    setTestNote('')
    setError('')
    try {
      if (secret !== passphrase) setSshPassphrase(secret)
      const home = await remoteHomeDir(host, secret || getSshPassphrase())
      setTestNote(`连通正常 · 远端家目录 ${home}`)
      if (!root) setRoot(home)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setTesting(false)
    }
  }

  async function create() {
    const host = sshHost
    const workspace = root.trim()
    if (!host) {
      setError('请选择 SSH 主机')
      return
    }
    if (!workspace.startsWith('/')) {
      setError('工作区须为远端绝对路径，例如 /home/oem/ws')
      return
    }
    setBusy(true)
    setError('')
    try {
      if (secret !== passphrase) setSshPassphrase(secret)
      const id = `ra-${Date.now().toString(36)}`
      const location = `ssh://${host}${workspace}`
      const project = {
        id,
        name: (name.trim() || host).slice(0, 64),
        kind: 'remote' as const,
        location,
        pinned: false,
        archived: false,
        createdAt: Date.now(),
      }
      patchSshRemoteProfile({
        name: project.name,
        authKind: manual ? 'privateKey' : 'sshConfig',
        sshConfigHost: manual ? '' : alias,
        host: manual ? manualHost.trim() : selected?.hostName || '',
        port: manual ? manualPort : selected?.port ? String(selected.port) : '22',
        user: manual ? manualUser : selected?.user || '',
        remoteWorkspaceRoot: workspace,
      })
      const saved = await tuiUpsertProject(project)
      if (!saved.ok) throw new Error(saved.message ?? '无法保存项目')
      const activeId = state.activeSessionId
      const bound = await tuiSetWorkspace(activeId, location)
      if (!bound.ok) throw new Error(bound.message ?? '无法绑定远程工作区')
      // The conversation must ALSO join the project. The host binding alone is
      // not enough: every later turn re-derives the workspace from the session's
      // project, so a bound-but-unassigned chat would see 默认项目 (no location)
      // and clear the remote root on its next message — the chat then silently
      // runs on this machine instead of the one the user just picked.
      dispatch({ type: 'session-project', sessionId: activeId, projectId: project.id })
      // Only a session that already exists on the host can carry the assignment
      // there; a brand-new chat gets it when /new-session allocates its id.
      const onHost = await tuiFetchSessions()
      if (onHost.some((row) => row.id === activeId)) {
        await tuiPatchSessionMeta(activeId, { projectId: project.id })
      }
      window.dispatchEvent(new CustomEvent('waw-desktop-project', { detail: project }))
      dispatch({ type: 'dialog', dialog: null })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  if (browsing && sshHost) {
    return (
      <FolderBrowser
        sshHost={sshHost}
        initialPath={root.startsWith('/') ? root : ''}
        onCancel={() => setBrowsing(false)}
        onSelect={(selectedPath) => {
          setRoot(selectedPath)
          setBrowsing(false)
          setStep('confirm')
          setError('')
        }}
      />
    )
  }

  return (
    <div className="remote-dialog">
      <header className="remote-dialog-head">
        <div>
          <h2 id="desk-dialog-title">远程项目</h2>
          <p className="remote-dialog-sub">
            选一台 <code>~/.ssh/config</code> 主机，再指定远端工作区目录
          </p>
        </div>
        <button type="button" className="btn ghost" onClick={() => void refresh()}>
          重新扫描
        </button>
      </header>

      <nav className="remote-steps" aria-label="步骤">
        {(
          [
            { id: 'host', label: '1 主机' },
            { id: 'workspace', label: '2 工作区' },
            { id: 'confirm', label: '3 确认' },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            className={step === item.id ? 'on' : undefined}
            disabled={item.id !== 'host' && !sshHost}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setStep(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>

      {step === 'host' ? (
        <div className="remote-step-body">
          <div className="remote-toolbar">
            <input
              className="theme-field"
              value={query}
              placeholder="搜索别名 / 主机 / 用户"
              aria-label="搜索主机"
              onChange={(event) => setQuery(event.target.value)}
            />
            <button
              type="button"
              className="btn ghost"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                setManual((v) => !v)
                setError('')
              }}
            >
              {manual ? '用 config' : '手动添加'}
            </button>
          </div>

          {manual ? (
            <div className="remote-manual">
              <label>
                主机
                <input
                  className="theme-field wide"
                  value={manualHost}
                  placeholder="example.com"
                  onChange={(event) => setManualHost(event.target.value)}
                />
              </label>
              <div className="ssh-field-row">
                <label>
                  用户
                  <input
                    className="theme-field wide"
                    value={manualUser}
                    placeholder="oem"
                    onChange={(event) => setManualUser(event.target.value)}
                  />
                </label>
                <label>
                  端口
                  <input
                    className="theme-field wide"
                    value={manualPort}
                    placeholder="22"
                    onChange={(event) => setManualPort(event.target.value)}
                  />
                </label>
              </div>
            </div>
          ) : (
            <div className="remote-host-list" role="listbox" aria-label="SSH 主机">
              {discover == null ? <p className="remote-empty">正在读取 ~/.ssh …</p> : null}
              {discover && filtered.length === 0 ? (
                <p className="remote-empty">没有匹配的主机。可点「手动添加」或检查 SSH config。</p>
              ) : null}
              {filtered.map((host) => {
                const on = alias === host.alias
                return (
                  <button
                    key={host.alias}
                    type="button"
                    role="option"
                    aria-selected={on}
                    className={on ? 'remote-host-row on' : 'remote-host-row'}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => pickHost(host)}
                  >
                    <span className="remote-host-main">
                      <strong>{host.alias}</strong>
                      <span className="remote-host-line">{hostLine(host)}</span>
                    </span>
                    <span className="remote-host-side">
                      {host.verified ? (
                        <i className="chip ok">已验证</i>
                      ) : (
                        <i className="chip">未测</i>
                      )}
                    </span>
                  </button>
                )
              })}
            </div>
          )}

          <label className="remote-pass">
            私钥口令（加密 key 需要；自动保存）
            <input
              className="theme-field wide"
              type="password"
              autoComplete="off"
              value={secret}
              placeholder="未设置"
              onChange={(event) => {
                setSecret(event.target.value)
                setSshPassphrase(event.target.value)
              }}
            />
          </label>

          {testNote ? <p className="remote-note ok">{testNote}</p> : null}
          {error ? <p className="form-error">{error}</p> : null}

          <div className="modal-actions">
            <button
              type="button"
              className="btn ghost"
              onClick={() => dispatch({ type: 'dialog', dialog: null })}
            >
              取消
            </button>
            <button
              type="button"
              className="btn ghost"
              disabled={!sshHost || testing}
              onClick={() => void testSelected()}
            >
              {testing ? '测试中…' : '测试连接'}
            </button>
            <button
              type="button"
              className="btn solid"
              disabled={!sshHost}
              onClick={() => {
                setStep('workspace')
                setError('')
              }}
            >
              下一步
            </button>
          </div>
        </div>
      ) : null}

      {step === 'workspace' ? (
        <div className="remote-step-body">
          <p className="remote-dialog-sub">
            主机 <code>{sshHost}</code>
            {selected ? ` · ${hostLine(selected)}` : null}
          </p>
          <label className="remote-pass">
            远端工作区根
            <div className="remote-path-row">
              <input
                className="theme-field wide"
                value={root}
                placeholder="/home/oem/ws"
                onChange={(event) => setRoot(event.target.value)}
              />
              <button
                type="button"
                className="btn ghost"
                disabled={!sshHost}
                onClick={() => setBrowsing(true)}
              >
                浏览
              </button>
            </div>
          </label>
          {error ? <p className="form-error">{error}</p> : null}
          <div className="modal-actions">
            <button type="button" className="btn ghost" onClick={() => setStep('host')}>
              上一步
            </button>
            <button
              type="button"
              className="btn solid"
              disabled={!root.trim().startsWith('/')}
              onClick={() => {
                setStep('confirm')
                setError('')
              }}
            >
              下一步
            </button>
          </div>
        </div>
      ) : null}

      {step === 'confirm' ? (
        <div className="remote-step-body">
          <label className="remote-pass">
            项目显示名
            <input
              className="theme-field wide"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <dl className="remote-summary">
            <div>
              <dt>主机</dt>
              <dd>
                <code>{sshHost}</code>
              </dd>
            </div>
            <div>
              <dt>工作区</dt>
              <dd>
                <code>{root}</code>
              </dd>
            </div>
            <div>
              <dt>位置</dt>
              <dd>
                <code>{`ssh://${sshHost}${root}`}</code>
              </dd>
            </div>
          </dl>
          {keysHint(discover?.keys?.length ?? 0, secret)}
          {error ? <p className="form-error">{error}</p> : null}
          <div className="modal-actions">
            <button type="button" className="btn ghost" onClick={() => setStep('workspace')}>
              上一步
            </button>
            <button
              type="button"
              className="btn solid"
              disabled={busy}
              onClick={() => void create()}
            >
              {busy ? '创建中…' : '创建远程项目'}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

function keysHint(keyCount: number, secret: string) {
  if (keyCount === 0) return null
  if (secret) return <p className="remote-note">已配置口令，加密私钥可自动解锁。</p>
  return (
    <p className="remote-note">
      若私钥加密，请在「主机」步骤填写口令，否则远端探测会 Permission denied。
    </p>
  )
}

/** Compact host picker for settings (no project create). */
export function RemoteHostSelect({
  value,
  onChange,
}: {
  value: string
  onChange: (alias: string) => void
}) {
  const { discover } = useSshRemote()
  const hosts = discover?.hosts ?? []
  if (hosts.length === 0) {
    return (
      <input
        className="theme-field wide"
        value={value}
        placeholder="myserver"
        aria-label="SSH Host"
        onChange={(event) => onChange(event.target.value)}
      />
    )
  }
  return (
    <ThemeSelect
      value={value}
      ariaLabel="SSH Host"
      options={hosts.map((h) => ({
        value: h.alias,
        label: h.verified ? `${h.alias} · 已验证` : h.alias,
      }))}
      onChange={onChange}
    />
  )
}
