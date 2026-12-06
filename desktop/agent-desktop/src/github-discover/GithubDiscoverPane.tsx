/**
 * Built-in GitHub ecosystem discovery pane (rendered in both the standard-mode
 * right side pane and the focus-mode stage surface).
 *
 * Highlights the fuzzy search engine's query intelligence (auto-corrections,
 * CN<->EN expansions, parallel lanes, match reasons) and gives one-click
 * inspection, Skill installation, MCP registration, and built-in browser view.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  tuiFetchGithubToken,
  tuiInspectGithubRepo,
  tuiSaveGithubToken,
  tuiSearchGithubDiscover,
  type TuiDetectedKind,
  type TuiDiscoverHit,
  type TuiDiscoverKind,
  type TuiDiscoverSearchResult,
  type TuiGithubTokenStatus,
  type TuiRepoInspectDetail,
} from '../agent/tui-host-api'
import { openBrowserPane } from '../browser/register'
import { UiSlot } from '../plugin/UiSlot'
import {
  consumePendingDiscoverRequest,
  defaultDiscoverKind,
  getCachedTokenStatus,
  publishTokenStatus,
  subscribeDiscoverRequest,
  subscribeTokenStatus,
} from './discover-store'
import { DiscoverDetailDrawer } from './DiscoverDetailDrawer'

const KINDS: ReadonlyArray<{ id: TuiDiscoverKind; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'skill', label: 'Skill' },
  { id: 'mcp', label: 'MCP' },
  { id: 'plugin', label: '插件' },
  { id: 'project', label: '项目' },
]

const LANGUAGES: ReadonlyArray<{ id: string; label: string }> = [
  { id: '', label: '全部语言' },
  { id: 'TypeScript', label: 'TypeScript' },
  { id: 'Python', label: 'Python' },
  { id: 'Rust', label: 'Rust' },
  { id: 'Go', label: 'Go' },
]

const KIND_LABELS: Record<TuiDetectedKind, string> = {
  skill: 'Skill',
  mcp: 'MCP',
  plugin: '插件',
  project: '项目',
}

const EXAMPLE_QUERIES: ReadonlyArray<{ label: string; query: string; kind: TuiDiscoverKind }> = [
  { label: '数据库 MCP', query: '数据库 mcp', kind: 'mcp' },
  { label: '拼写纠错 playwrigt', query: 'playwrigt mcp', kind: 'mcp' },
  { label: 'PDF Skill', query: 'pdf', kind: 'skill' },
  { label: '浏览器自动化', query: '浏览器自动化', kind: 'all' },
  { label: '飞书 MCP', query: '飞书', kind: 'mcp' },
]

function formatStars(n: number): string {
  if (n >= 10_000) return `${(n / 1000).toFixed(1)}k`
  if (n >= 1_000) return `${(n / 1000).toFixed(1)}k`
  return String(n)
}

function formatDate(iso: string): string {
  if (!iso) return ''
  return iso.slice(0, 10)
}

export function GithubDiscoverPane({ location }: { location: 'side' | 'stage' }) {
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<TuiDiscoverKind>(() => defaultDiscoverKind())
  const [language, setLanguage] = useState('')
  const [searching, setSearching] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<TuiDiscoverSearchResult | null>(null)

  const [tokenStatus, setTokenStatus] = useState<TuiGithubTokenStatus | null>(() =>
    getCachedTokenStatus(),
  )
  const [showQuickToken, setShowQuickToken] = useState(false)
  const [tokenDraft, setTokenDraft] = useState('')
  const [savingToken, setSavingToken] = useState(false)
  const [tokenError, setTokenError] = useState('')

  const [selectedHit, setSelectedHit] = useState<TuiDiscoverHit | null>(null)
  const [detail, setDetail] = useState<TuiRepoInspectDetail | null>(null)
  const [inspecting, setInspecting] = useState(false)
  const [inspectError, setInspectError] = useState('')

  const searchSeq = useRef(0)
  const inspectSeq = useRef(0)

  const runSearch = useCallback(
    async (nextQuery: string, nextKind: TuiDiscoverKind, nextLang: string, refresh = false) => {
      const trimmed = nextQuery.trim()
      if (!trimmed) {
        setResult(null)
        setError('')
        return
      }
      const seq = searchSeq.current + 1
      searchSeq.current = seq
      setSearching(true)
      setError('')

      const reply = await tuiSearchGithubDiscover({
        query: trimmed,
        kind: nextKind,
        language: nextLang || undefined,
        limit: location === 'stage' ? 18 : 12,
        refresh,
      })
      if (searchSeq.current !== seq) return
      setSearching(false)
      if (!reply.ok) {
        setError(reply.message)
        return
      }
      setResult(reply.value)
    },
    [location],
  )

  // Hydrate token status once on mount and stay synced with Settings.
  useEffect(() => {
    const unsub = subscribeTokenStatus(setTokenStatus)
    let cancelled = false
    void tuiFetchGithubToken(false).then((res) => {
      if (!cancelled && res.ok) publishTokenStatus(res.value)
    })
    return () => {
      cancelled = true
      unsub()
    }
  }, [])

  // Handle `/discover <query>` handoffs both before and after mount.
  useEffect(() => {
    const apply = (req: { query: string; kind?: TuiDiscoverKind }) => {
      const nextKind = req.kind ?? kind
      if (req.kind) setKind(req.kind)
      if (req.query) {
        setQuery(req.query)
        void runSearch(req.query, nextKind, language)
      }
    }
    const pending = consumePendingDiscoverRequest()
    if (pending) apply(pending)
    return subscribeDiscoverRequest(apply)
  }, [kind, language, runSearch])

  async function inspectHit(hit: TuiDiscoverHit) {
    if (selectedHit?.fullName === hit.fullName && detail && !inspectError) {
      setSelectedHit(null)
      setDetail(null)
      return
    }
    const seq = inspectSeq.current + 1
    inspectSeq.current = seq
    setSelectedHit(hit)
    setDetail(null)
    setInspectError('')
    setInspecting(true)
    const reply = await tuiInspectGithubRepo({
      repo: hit.fullName,
      subdir: hit.skillSubdir,
      includeReadme: true,
    })
    if (inspectSeq.current !== seq) return
    setInspecting(false)
    if (!reply.ok) {
      setInspectError(reply.message)
      return
    }
    setDetail(reply.value)
  }

  async function saveQuickToken() {
    if (!tokenDraft.trim()) return
    setSavingToken(true)
    setTokenError('')
    const res = await tuiSaveGithubToken(tokenDraft.trim())
    setSavingToken(false)
    if (!res.ok) {
      setTokenError(res.message)
      return
    }
    setTokenDraft('')
    publishTokenStatus(res.value)
    if (res.value.valid === false) {
      setTokenError(res.value.error || '令牌校验失败')
      return
    }
    setShowQuickToken(false)
    if (query.trim()) void runSearch(query, kind, language, true)
  }

  function handleKindChange(nextKind: TuiDiscoverKind) {
    setKind(nextKind)
    if (query.trim()) void runSearch(query, nextKind, language)
  }

  function handleLanguageChange(nextLang: string) {
    setLanguage(nextLang)
    if (query.trim()) void runSearch(query, kind, nextLang)
  }

  const content = (
    <div className={`ghd-pane ${location === 'stage' ? 'is-stage' : 'is-side'}`}>
      <header className="ghd-head">
        <form
          className="ghd-search-bar"
          onSubmit={(e) => {
            e.preventDefault()
            void runSearch(query, kind, language)
          }}
        >
          <input
            type="search"
            className="ghd-search-input"
            value={query}
            placeholder="搜 GitHub Skill / MCP / 插件 / 项目（支持中文与模糊拼写）"
            aria-label="搜索 GitHub 生态"
            onChange={(e) => setQuery(e.target.value)}
          />
          <button
            type="submit"
            className="ghd-btn ghd-btn-primary"
            disabled={searching || !query.trim()}
          >
            {searching ? '检索中…' : '搜索'}
          </button>
          <button
            type="button"
            className={`ghd-token-pill ${tokenStatus?.configured ? 'is-ok' : 'is-warn'}`}
            title={
              tokenStatus?.configured
                ? `已启用 GitHub Token（${tokenStatus.tokenHint}），点击快速更换`
                : '配置 GitHub Token 解锁代码检索与高配额'
            }
            onClick={() => setShowQuickToken((v) => !v)}
          >
            {tokenStatus?.configured
              ? tokenStatus.login
                ? `@${tokenStatus.login}`
                : 'Token 已启用'
              : '配置 Token'}
          </button>
        </form>

        {showQuickToken ? (
          <div className="ghd-quick-token">
            <input
              type="password"
              className="ghd-search-input"
              value={tokenDraft}
              placeholder="粘贴只读 GitHub PAT（ghp_... / github_pat_...），仅存于本机 0600 文件"
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setTokenDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && tokenDraft.trim() && !savingToken) {
                  void saveQuickToken()
                }
              }}
            />
            <button
              type="button"
              className="ghd-btn ghd-btn-primary"
              disabled={savingToken || !tokenDraft.trim()}
              onClick={() => void saveQuickToken()}
            >
              {savingToken ? '验证中…' : '保存'}
            </button>
            <button
              type="button"
              className="ghd-btn ghd-btn-ghost"
              onClick={() => setShowQuickToken(false)}
            >
              收起
            </button>
            {tokenError ? <p className="ghd-action-err ghd-full-row">{tokenError}</p> : null}
          </div>
        ) : null}

        <div className="ghd-filter-row">
          <div className="ghd-tabs" role="tablist" aria-label="生态分类">
            {KINDS.map((k) => (
              <button
                key={k.id}
                type="button"
                role="tab"
                aria-selected={kind === k.id}
                className={`ghd-tab ${kind === k.id ? 'is-active' : ''}`}
                onClick={() => handleKindChange(k.id)}
              >
                {k.label}
              </button>
            ))}
          </div>
          <select
            className="ghd-select ghd-lang-select"
            aria-label="语言筛选"
            value={language}
            onChange={(e) => handleLanguageChange(e.target.value)}
          >
            {LANGUAGES.map((l) => (
              <option key={l.id || 'all'} value={l.id}>
                {l.label}
              </option>
            ))}
          </select>
        </div>
      </header>

      {result ? (
        <div className="ghd-intel">
          <span>
            {result.hits.length} 条结果 · {result.elapsedMs}ms
            {result.cached ? '（缓存）' : ''} ·{' '}
            {result.authMode === 'token' ? 'Token 多路+代码检索' : '匿名模式'}
            {result.rateLimit
              ? ` · 余 ${result.rateLimit.remaining}/${result.rateLimit.limit}`
              : ''}
          </span>
          {result.corrections.map((c) => (
            <span key={`${c.from}-${c.to}`} className="ghd-intel-tag">
              已纠错: {c.from} → {c.to}
            </span>
          ))}
          {result.translations.map((t) => (
            <span key={t.from} className="ghd-intel-tag">
              中英扩展: {t.from} → {t.to.slice(0, 2).join('/')}
            </span>
          ))}
          <button
            type="button"
            className="ghd-link-btn"
            disabled={searching}
            onClick={() => void runSearch(query, kind, language, true)}
          >
            强制刷新
          </button>
        </div>
      ) : null}

      {result?.warnings.map((w) => (
        <div key={w} className="ghd-warning">
          {w}
        </div>
      ))}
      {error ? <div className="ghd-error">{error}</div> : null}

      <div className={`ghd-body ${selectedHit && location === 'stage' ? 'has-split' : ''}`}>
        <div className="ghd-results">
          {!result && !searching ? (
            <div className="ghd-empty">
              <p className="ghd-empty-title">GitHub 生态模糊发现</p>
              <p className="ghd-empty-sub">
                针对 GitHub 原生搜索痛点优化：自动中英概念扩展、拼写容错、多路并行召回（配令牌解锁{' '}
                <code>SKILL.md</code> / MCP 代码直检）与高星噪声压制。
              </p>
              <div className="ghd-examples">
                {EXAMPLE_QUERIES.map((ex) => (
                  <button
                    key={ex.label}
                    type="button"
                    className="ghd-example-chip"
                    onClick={() => {
                      setQuery(ex.query)
                      setKind(ex.kind)
                      void runSearch(ex.query, ex.kind, language)
                    }}
                  >
                    {ex.label}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {result && result.hits.length === 0 && !searching ? (
            <div className="ghd-empty">
              <p className="ghd-empty-title">未找到匹配结果</p>
              <p className="ghd-empty-sub">
                试试切换为「全部」分类、缩短关键词，或配置 GitHub Token 启用代码级检索。
              </p>
            </div>
          ) : null}

          {result?.hits.map((hit) => {
            const active = selectedHit?.fullName === hit.fullName
            return (
              <article
                key={hit.fullName}
                className={`ghd-card ${active ? 'is-selected' : ''}`}
                onClick={() => void inspectHit(hit)}
              >
                <div className="ghd-card-top">
                  <span className={`ghd-kind is-${hit.kind}`}>{KIND_LABELS[hit.kind]}</span>
                  <span className="ghd-card-name">{hit.fullName}</span>
                  <span className="ghd-score" title="本地多维模糊匹配相关度">
                    {hit.score}%
                  </span>
                </div>

                {hit.description ? (
                  <p className="ghd-card-desc">{hit.description}</p>
                ) : (
                  <p className="ghd-card-desc is-muted">（无简介）</p>
                )}

                <div className="ghd-card-foot">
                  <div className="ghd-card-stats">
                    <span>★ {formatStars(hit.stars)}</span>
                    {hit.language ? <span>{hit.language}</span> : null}
                    {hit.updatedAt ? <span>{formatDate(hit.updatedAt)}</span> : null}
                  </div>
                  <div className="ghd-card-reasons">
                    {hit.matchReasons.map((r) => (
                      <span key={r} className="ghd-reason-chip">
                        {r}
                      </span>
                    ))}
                  </div>
                  <div className="ghd-card-actions" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      className="ghd-btn ghd-btn-xs"
                      onClick={() => void inspectHit(hit)}
                    >
                      {active ? '收起' : '详情'}
                    </button>
                    <button
                      type="button"
                      className="ghd-btn ghd-btn-xs"
                      onClick={() => openBrowserPane(hit.url)}
                    >
                      浏览
                    </button>
                  </div>
                </div>
              </article>
            )
          })}
        </div>

        {selectedHit ? (
          <DiscoverDetailDrawer
            hit={selectedHit}
            detail={detail}
            loading={inspecting}
            error={inspectError}
            onClose={() => {
              setSelectedHit(null)
              setDetail(null)
            }}
          />
        ) : null}
      </div>
    </div>
  )

  return location === 'side' ? (
    <UiSlot id="chat.side-pane.github-discover">{content}</UiSlot>
  ) : (
    <UiSlot id="stage.github-discover">{content}</UiSlot>
  )
}
