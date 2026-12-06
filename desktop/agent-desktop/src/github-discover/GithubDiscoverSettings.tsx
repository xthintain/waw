/**
 * Settings section panel for GitHub Personal Access Token management and
 * live API quota verification.
 *
 * Raw tokens are sent directly to the loopback TUI host (`0600` file) and
 * never stored in browser localStorage or echoed back in plain text.
 */
import { useEffect, useState } from 'react'
import {
  tuiClearGithubToken,
  tuiFetchGithubToken,
  tuiSaveGithubToken,
  type TuiGithubRateLimitBucket,
  type TuiGithubTokenStatus,
} from '../agent/tui-host-api'
import { getCachedTokenStatus, publishTokenStatus, subscribeTokenStatus } from './discover-store'

function formatBucket(label: string, bucket?: TuiGithubRateLimitBucket): string {
  if (!bucket) return `${label}: —`
  return `${label}: ${bucket.remaining}/${bucket.limit}`
}

export function GithubDiscoverSettings() {
  const [status, setStatus] = useState<TuiGithubTokenStatus | null>(() => getCachedTokenStatus())
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    const unsub = subscribeTokenStatus(setStatus)
    let cancelled = false
    void tuiFetchGithubToken(true).then((res) => {
      if (cancelled) return
      if (res.ok) {
        publishTokenStatus(res.value)
        setError('')
      } else {
        setError(res.message)
      }
    })
    return () => {
      cancelled = true
      unsub()
    }
  }, [])

  async function refresh() {
    setBusy(true)
    setError('')
    setMessage('')
    const res = await tuiFetchGithubToken(true)
    setBusy(false)
    if (!res.ok) {
      setError(res.message)
      return
    }
    publishTokenStatus(res.value)
    setMessage(res.value.valid === false ? res.value.error || '令牌校验失败' : '已刷新配额状态')
  }

  async function save() {
    if (!draft.trim()) return
    setBusy(true)
    setError('')
    setMessage('')
    const res = await tuiSaveGithubToken(draft.trim())
    setBusy(false)
    if (!res.ok) {
      setError(res.message)
      return
    }
    setDraft('')
    publishTokenStatus(res.value)
    if (res.value.valid === false) {
      setError(res.value.error || '令牌已保存，但 GitHub 校验未通过')
    } else {
      setMessage(
        res.value.login
          ? `已保存并验证为 @${res.value.login}（已解锁代码检索与高配额）`
          : '已保存 GitHub 令牌',
      )
    }
  }

  async function clear() {
    setBusy(true)
    setError('')
    setMessage('')
    const res = await tuiClearGithubToken()
    setBusy(false)
    if (!res.ok) {
      setError(res.message)
      return
    }
    publishTokenStatus(res.value)
    setMessage('已清除本地保存的 GitHub 令牌')
  }

  const sourceLabel =
    status?.source === 'env'
      ? '环境变量 GITHUB_TOKEN'
      : status?.source === 'file'
        ? '本机加密权限文件 (0600)'
        : '未配置（匿名模式）'

  return (
    <div className="ghd-settings">
      <p className="ghd-settings-note">
        配置只读的 GitHub Personal Access Token（无需写权限）后，搜索配额从 10 次/分提升至 30
        次/分，核心 API 提升至 5,000 次/时，并自动启用 <code>/search/code</code> 直查{' '}
        <code>SKILL.md</code>、<code>package.json</code> 与插件清单；同时对「Skill 市场」生效。
      </p>

      <div className="ghd-settings-status">
        <span
          className={`ghd-badge ${
            status?.configured ? (status.valid === false ? 'is-warn' : 'is-ok') : 'is-muted'
          }`}
        >
          {status?.configured
            ? status.login
              ? `@${status.login} · ${status.tokenHint}`
              : status.tokenHint || '已配置'
            : '匿名模式'}
        </span>
        <span className="ghd-settings-source">{sourceLabel}</span>
      </div>

      {status?.rateLimit ? (
        <div className="ghd-quota-row">
          <span className="ghd-chip">{formatBucket('Core', status.rateLimit.core)}</span>
          <span className="ghd-chip">{formatBucket('Search', status.rateLimit.search)}</span>
          <span className="ghd-chip">{formatBucket('Code', status.rateLimit.codeSearch)}</span>
        </div>
      ) : null}

      <div className="ghd-token-form">
        <input
          type="password"
          className="theme-field ghd-token-input"
          value={draft}
          placeholder="粘贴 GitHub PAT（ghp_... 或 github_pat_...）"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && draft.trim() && !busy) void save()
          }}
        />
        <button
          type="button"
          className="ghd-btn ghd-btn-primary"
          disabled={busy || !draft.trim()}
          onClick={() => void save()}
        >
          {busy ? '验证中…' : '保存并验证'}
        </button>
        <button type="button" className="ghd-btn" disabled={busy} onClick={() => void refresh()}>
          刷新配额
        </button>
        {status?.hasFileToken ? (
          <button
            type="button"
            className="ghd-btn ghd-btn-danger"
            disabled={busy}
            onClick={() => void clear()}
          >
            清除
          </button>
        ) : null}
      </div>

      {status?.source === 'env' ? (
        <p className="ghd-settings-hint">
          当前由环境变量 <code>GITHUB_TOKEN</code> 优先生效；本地保存的令牌仅在取消环境变量后接管。
        </p>
      ) : null}
      {message ? <p className="ghd-settings-ok">{message}</p> : null}
      {error ? <p className="ghd-settings-err">{error}</p> : null}
    </div>
  )
}
