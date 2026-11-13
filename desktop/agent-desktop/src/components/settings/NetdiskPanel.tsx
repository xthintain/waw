/**
 * 百度网盘登录：应用凭据、扫码二维码、项目的同步状态。
 *
 * 二维码来自百度的设备码流程：这里只展示 `auth.begin` 给出的图片，并让
 * store 按 `interval` 轮询。图片加载失败（百度没给 URL、被墙、热链被拒）时
 * 退回「打开授权页 + 输入授权码」——扫码不是唯一路径，不能让一张裂图挡住登录。
 *
 * 凭据只写本机 `~/.waw/tui/bdy/config.json`；面板显示的是脱敏尾号，输入框
 * 不会回填已保存的值。
 */
import { useEffect, useState, useSyncExternalStore } from 'react'
import {
  beginNetdiskLogin,
  bindProject,
  cancelNetdiskLogin,
  getNetdiskState,
  getNetdiskVersion,
  loadProjects,
  pullFromRemote,
  refreshNetdisk,
  saveNetdiskCredentials,
  subscribeNetdisk,
  syncNow,
  verifyRemote,
} from '../../agent/netdisk-store'
import type { TuiPullBranchAction, TuiPullReport, TuiRemoteProject } from '../../agent/tui-types'
import { hasLocalWorkspace } from '../../lib/project-kind'
import { useNow } from '../../lib/use-now'
import { formatExactWhen } from '../../sidebar/arrange'
import { useDesktop } from '../../store'

function clockLeft(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1_000))
  const minutes = Math.floor(total / 60)
  return `${minutes}:${String(total % 60).padStart(2, '0')}`
}

const PULL_ACTION: Record<TuiPullBranchAction, string> = {
  new: '新增',
  fast_forward: '快进',
  up_to_date: '已是最新',
  diverged: '分叉，已另存',
}

function remoteUpdated(remote: TuiRemoteProject): string {
  const latest = Math.max(0, ...remote.branches.map((branch) => branch.updatedAtMs ?? 0))
  return latest > 0 ? `更新于 ${formatExactWhen(latest)}` : ''
}

function PullReportTable({ report }: { report: TuiPullReport }) {
  return (
    <div className="netdisk-branch-report">
      <p className="settings-row-note">
        拉取结果：{report.branches.length} 个分支，导入 {report.nodesImported} 个快照
      </p>
      <table className="netdisk-branch-table">
        <thead>
          <tr>
            <th>分支</th>
            <th>结果</th>
            <th>新增</th>
          </tr>
        </thead>
        <tbody>
          {report.branches.map((branch) => (
            <tr key={branch.ref}>
              <td>
                <code>{branch.ref}</code>
              </td>
              <td>
                {PULL_ACTION[branch.action]}
                {branch.keptAs ? (
                  <code className="netdisk-branch-kept">{branch.keptAs}</code>
                ) : null}
              </td>
              <td>{branch.importedNodes}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {report.warnings.length > 0 ? (
        <ul className="netdisk-branch-warnings">
          {report.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

export function NetdiskPanel() {
  const { state } = useDesktop()
  useSyncExternalStore(subscribeNetdisk, getNetdiskVersion, getNetdiskVersion)
  const now = useNow(1_000)
  const netdisk = getNetdiskState()
  const status = netdisk.status

  const session = state.sessions.find((item) => item.id === state.activeSessionId)
  const project = state.projects.find((item) => item.id === session?.projectId) ?? null
  const location = project && hasLocalWorkspace(project) ? project.location : ''

  const [appKey, setAppKey] = useState('')
  const [secretKey, setSecretKey] = useState('')
  const [qrFailed, setQrFailed] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)

  // Opening the section (or switching projects) re-reads the account state.
  useEffect(() => {
    setPickerOpen(false)
    void refreshNetdisk(location)
  }, [location])

  // A new device code gets a fresh <img>; a previous load failure must not
  // leak onto it.
  const deviceCode = netdisk.device?.deviceCode ?? ''
  useEffect(() => {
    setQrFailed(false)
  }, [deviceCode])

  const device = netdisk.device
  const hasApp = Boolean(status?.hasApp)
  const envApp = status?.appSource === 'env'
  const qrUrl = device?.qrcodeUrl ?? ''
  const showQr = Boolean(device) && qrUrl.startsWith('https://') && !qrFailed
  const canSave = appKey.trim().length > 0 && secretKey.trim().length > 0 && !netdisk.saving
  const sync = status?.sync
  const canOperate = Boolean(sync) && netdisk.busy === null
  const target = { location, ...(project ? { treeProjectId: project.id } : {}) }
  const pullReport = netdisk.pullReport
  const verifyReport = netdisk.verifyReport

  return (
    <section className="settings-section netdisk-panel">
      <header className="settings-section-head">
        <div className="settings-section-copy">
          <h3>百度网盘</h3>
          <p className="settings-row-note">
            快照先存在本机；登录百度网盘后，快照会在后台同步到网盘的「我的应用数据 /
            baiduyunStorage」。项目按稳定 ID 对齐，换机器后可从这里绑定并拉取。
          </p>
        </div>
      </header>

      <h4 className="settings-subhead">应用凭据</h4>
      <p className="settings-hint">
        需要百度开发者应用的 AppKey 与 SecretKey。它们只保存在本机
        `~/.waw/tui/bdy/config.json`（仅本人可读），不会上传，也不会写进日志。
      </p>
      {status?.hasApp ? (
        <p className="settings-row-note netdisk-saved">
          已保存：AppKey {status.appKeyHint} · SecretKey {status.secretKeyHint}
          {envApp ? '（来自环境变量，设置里的输入不会生效）' : ''}
        </p>
      ) : null}
      <div className="netdisk-fields">
        <label>
          <span>AppKey</span>
          <input
            className="theme-field"
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder={envApp ? '由环境变量提供' : '百度开发者应用的 AppKey'}
            value={appKey}
            disabled={envApp || netdisk.saving}
            onChange={(event) => setAppKey(event.target.value)}
          />
        </label>
        <label>
          <span>SecretKey</span>
          <input
            className="theme-field"
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder={envApp ? '由环境变量提供' : '百度开发者应用的 SecretKey'}
            value={secretKey}
            disabled={envApp || netdisk.saving}
            onChange={(event) => setSecretKey(event.target.value)}
          />
        </label>
      </div>
      <div className="netdisk-actions">
        <button
          type="button"
          className="btn solid"
          disabled={!canSave || envApp}
          onClick={() => {
            void saveNetdiskCredentials(appKey, secretKey).then((ok) => {
              if (ok) {
                setAppKey('')
                setSecretKey('')
              }
            })
          }}
        >
          {netdisk.saving ? '保存中…' : '保存凭据'}
        </button>
      </div>

      <h4 className="settings-subhead">登录</h4>
      {/* The device card wins over the logged-in row: 「重新登录」 while a token is
          still valid starts a login, and that login must show its QR code. */}
      {device ? (
        <div className="netdisk-login">
          {showQr ? (
            <div className="netdisk-qr">
              <img
                src={qrUrl}
                alt="百度网盘登录二维码"
                width={160}
                height={160}
                referrerPolicy="no-referrer"
                onError={() => setQrFailed(true)}
              />
            </div>
          ) : null}
          <div className="netdisk-code">
            <p className="settings-row-note">
              {qrFailed || !qrUrl.startsWith('https://')
                ? '二维码图片暂不可用，请改用下面的授权码：'
                : '用百度 App 扫码；也可以手动打开授权页。'}
            </p>
            {device.verificationUrl ? (
              <a
                className="netdisk-link"
                href={device.verificationUrl}
                target="_blank"
                rel="noreferrer"
              >
                {device.verificationUrl}
              </a>
            ) : null}
            {device.userCode ? (
              <p className="netdisk-code-value" aria-label="授权码">
                {device.userCode}
              </p>
            ) : null}
            <p className="netdisk-status">
              <span aria-live="polite">{netdisk.message}</span>
              <span className="netdisk-clock">剩余 {clockLeft(device.expiresAt - now)}</span>
            </p>
            <div className="netdisk-actions">
              <button
                type="button"
                className="btn ghost"
                onClick={() => void beginNetdiskLogin(location)}
              >
                刷新二维码
              </button>
              <button type="button" className="btn ghost" onClick={cancelNetdiskLogin}>
                收起
              </button>
            </div>
          </div>
        </div>
      ) : status?.token.valid ? (
        <>
          <div className="netdisk-row">
            <span className="netdisk-status">
              <i className="dot on" aria-hidden />
              已登录
            </span>
            <span className="settings-row-note">
              凭据有效期
              {status.token.expiresAt
                ? `至 ${formatExactWhen(Date.parse(status.token.expiresAt))}`
                : '为 30 天'}
            </span>
            <button
              type="button"
              className="btn ghost"
              disabled={!hasApp || netdisk.pollState === 'waiting'}
              onClick={() => void beginNetdiskLogin(location)}
            >
              重新登录
            </button>
          </div>
          {netdisk.message ? <p className="settings-row-note">{netdisk.message}</p> : null}
        </>
      ) : (
        <>
          <div className="netdisk-row">
            <span className="netdisk-status">
              <i className="dot" aria-hidden />
              {netdisk.pollState === 'done' ? '已登录' : '未登录'}
            </span>
            <button
              type="button"
              className="btn solid"
              disabled={!hasApp || netdisk.pollState === 'waiting' || status?.available === false}
              onClick={() => void beginNetdiskLogin(location)}
            >
              {netdisk.pollState === 'waiting' ? '生成中…' : '生成登录二维码'}
            </button>
          </div>
          {netdisk.message ? <p className="settings-row-note">{netdisk.message}</p> : null}
          {!hasApp ? (
            <p className="settings-hint">
              先填写上面的 AppKey / SecretKey：二维码要用它向百度换取授权码。
            </p>
          ) : null}
        </>
      )}
      {netdisk.error ? <p className="settings-error">{netdisk.error}</p> : null}
      {status && !status.available && status.message ? (
        <p className="settings-error">{status.message}</p>
      ) : null}

      <h4 className="settings-subhead">项目同步</h4>
      {sync ? (
        <>
          <div className="netdisk-bind-row">
            <span className="netdisk-status">
              <i className={sync.project?.bound ? 'dot on' : 'dot'} aria-hidden />
              {sync.project?.bound
                ? `已绑定「${sync.project.name || '未命名项目'}」`
                : '未绑定远端项目'}
            </span>
            {sync.project?.bound ? (
              <code className="netdisk-bind-id">{sync.project.projectId.slice(0, 8)}</code>
            ) : null}
            <button
              type="button"
              className="btn ghost"
              disabled={!canOperate}
              onClick={() => {
                const next = !pickerOpen
                setPickerOpen(next)
                if (next) void loadProjects(location)
              }}
            >
              {pickerOpen ? '收起列表' : '选择远端项目'}
            </button>
          </div>
          {pickerOpen ? (
            <ul className="netdisk-bind-list" aria-label="远端项目">
              {netdisk.projectsLoading ? (
                <li className="netdisk-bind-note">正在读取网盘项目…</li>
              ) : null}
              {!netdisk.projectsLoading && netdisk.remoteProjects.length === 0 ? (
                <li className="netdisk-bind-note">
                  网盘里还没有项目：第一次同步会自动创建，并绑定到当前项目。
                </li>
              ) : null}
              {netdisk.remoteProjects.map((remote) => {
                const updated = remoteUpdated(remote)
                return (
                  <li key={remote.remoteRoot}>
                    <button
                      type="button"
                      className="netdisk-bind-item"
                      disabled={!canOperate}
                      onClick={() => {
                        void bindProject({
                          location,
                          ...(project ? { treeProjectId: project.id } : {}),
                          ...(remote.projectId
                            ? { projectId: remote.projectId }
                            : { remoteRoot: remote.remoteRoot }),
                          name: remote.name || remote.dirName,
                        }).then((ok) => {
                          if (ok) setPickerOpen(false)
                        })
                      }}
                    >
                      <span className="netdisk-bind-name">{remote.name || remote.dirName}</span>
                      <span className="netdisk-bind-meta">
                        {remote.projectId
                          ? remote.projectId.slice(0, 8)
                          : '旧仓库 · 将补建项目身份'}
                        {` · ${remote.branches.length} 个分支`}
                        {updated ? ` · ${updated}` : ''}
                      </span>
                      {remote.bound ? <span className="netdisk-bind-tag">已绑定</span> : null}
                    </button>
                  </li>
                )
              })}
            </ul>
          ) : null}
          <dl className="netdisk-facts">
            <dt>固定目录</dt>
            <dd>
              {sync.appRoot}（网盘里是 {sync.userVisibleRoot}）
            </dd>
            <dt>远端项目</dt>
            <dd>{sync.remoteRoot}</dd>
            <dt>待上传</dt>
            <dd>{sync.pending > 0 ? `${sync.pending} 个快照在本地暂存` : '没有待上传的快照'}</dd>
          </dl>
          <div className="netdisk-actions">
            <button
              type="button"
              className="btn solid"
              disabled={!canOperate}
              onClick={() => void syncNow(target)}
            >
              {netdisk.busy === 'sync' ? '同步中…' : '立即同步'}
            </button>
            <button
              type="button"
              className="btn ghost"
              disabled={!canOperate}
              onClick={() => void pullFromRemote(target)}
            >
              {netdisk.busy === 'pull' ? '拉取中…' : '从网盘拉取'}
            </button>
            <button
              type="button"
              className="btn ghost"
              disabled={!canOperate}
              onClick={() => void verifyRemote(target)}
            >
              {netdisk.busy === 'verify' ? '校验中…' : '校验'}
            </button>
            {netdisk.busy === 'bind' ? <span className="netdisk-status">正在绑定…</span> : null}
          </div>
          {netdisk.bindError ? <p className="settings-error">{netdisk.bindError}</p> : null}
          {pullReport ? <PullReportTable report={pullReport} /> : null}
          {verifyReport ? (
            <p className="settings-row-note netdisk-verify-line">
              校验：已同步 {verifyReport.synced} · 本地领先 {verifyReport.ahead} · 远端领先{' '}
              {verifyReport.behind} · 分叉 {verifyReport.diverged} · 仅本地 {verifyReport.localOnly}{' '}
              · 仅远端 {verifyReport.remoteOnly}
              {verifyReport.pending > 0 ? ` · 待上传 ${verifyReport.pending}` : ''}
            </p>
          ) : null}
        </>
      ) : (
        <p className="settings-hint">
          {status?.needsProject
            ? '在侧栏打开一个本地项目后，这里会显示它的网盘同步状态；扫码登录本身不需要项目。'
            : (status?.note ?? '正在读取同步状态…')}
        </p>
      )}
      {sync?.exception ? (
        <p className="settings-row-note">网盘凭据已过期，重新登录后暂存快照会自动继续上传。</p>
      ) : null}
    </section>
  )
}
