/**
 * Skill market: search GitHub / ClawHub, preview a book, install it.
 *
 * The host owns every network call and the installation itself; this panel only
 * decides what to ask for. A preview is always fetched before install so the
 * user sees the files, SKILL.md and (for a multi-book repository) which
 * subdirectory will be installed — `plugin::install` alone would guess.
 */
import { useEffect, useState } from 'react'
import { tuiInstallSkill, tuiResolveSkill, tuiSearchSkillMarket } from '../../agent/tui-bridge'
import type { TuiSkillMarketHit, TuiSkillPreview, TuiSkillSource } from '../../agent/tui-types'
import {
  canInstall,
  clampLimit,
  directRef,
  isGithubPreview,
  marketQueryReady,
  pickSubdir,
  previewSummary,
  previewTitle,
  subdirOptions,
} from '../../settings/skill-market'

const SOURCES: Array<{ id: TuiSkillSource; label: string }> = [
  { id: 'github', label: 'GitHub' },
  { id: 'clawhub', label: 'ClawHub' },
]

export function SkillMarketPanel({ onInstalled }: { onInstalled?: () => void }) {
  const [source, setSource] = useState<TuiSkillSource>('github')
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<TuiSkillMarketHit[]>([])
  const [searching, setSearching] = useState(false)
  const [error, setError] = useState('')
  const [rateLimited, setRateLimited] = useState(false)
  const [sourceErrors, setSourceErrors] = useState<string[]>([])

  const [selected, setSelected] = useState<TuiSkillMarketHit | null>(null)
  const [preview, setPreview] = useState<TuiSkillPreview | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [subdir, setSubdir] = useState('')
  const [installing, setInstalling] = useState(false)
  const [note, setNote] = useState('')

  // Debounced search: GitHub's anonymous search allows 10 requests a minute, so
  // every keystroke must not be a request. A query that is already a reference
  // is previewed directly instead — no quota spent, and it lands on that book.
  useEffect(() => {
    if (!marketQueryReady(query) || directRef(query, source)) {
      setHits([])
      setSourceErrors([])
      setRateLimited(false)
      setSearching(false)
      return
    }
    let cancelled = false
    setSearching(true)
    const timer = setTimeout(() => {
      void tuiSearchSkillMarket(query, [source], clampLimit(undefined)).then((r) => {
        if (cancelled) return
        setSearching(false)
        if (!r.ok) {
          setError(r.message)
          setHits([])
          return
        }
        setError('')
        setRateLimited(Boolean(r.value.rateLimited))
        setSourceErrors((r.value.errors ?? []).map((e) => `${e.source}: ${e.message}`))
        setHits(r.value.hits)
      })
    }, 450)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [query, source])

  useEffect(() => {
    setSelected(null)
    setPreview(null)
    setNote('')
  }, [source])

  async function choose(hit: TuiSkillMarketHit) {
    setSelected(hit)
    setPreview(null)
    setPreviewing(true)
    setError('')
    setNote('')
    const req =
      hit.source === 'github'
        ? { source: 'github' as const, ref: hit.installRef }
        : { source: 'clawhub' as const, ref: hit.installRef }
    const r = await tuiResolveSkill(req)
    setPreviewing(false)
    if (!r.ok) {
      setError(r.message)
      return
    }
    const next = r.value.preview
    setPreview(next)
    setName(next.name)
    setDescription(next.description ?? '')
    setSubdir(isGithubPreview(next) ? pickSubdir(next) : '')
  }

  async function install() {
    if (!selected || !preview) return
    setInstalling(true)
    setError('')
    setNote('')
    const req =
      selected.source === 'github'
        ? {
            source: 'github' as const,
            ref: selected.installRef,
            ...(subdir ? { subdir } : {}),
            ...(name.trim() ? { name: name.trim() } : {}),
            ...(description.trim() ? { description: description.trim() } : {}),
          }
        : {
            source: 'clawhub' as const,
            ref: selected.installRef,
            ...(name.trim() ? { name: name.trim() } : {}),
            ...(description.trim() ? { description: description.trim() } : {}),
          }
    const r = await tuiInstallSkill(req)
    setInstalling(false)
    if (!r.ok) {
      setError(r.message)
      return
    }
    setNote(`已安装 ${r.value.name}（${r.value.id}）→ ${r.value.installPath}`)
    onInstalled?.()
  }

  const githubPreview = preview && isGithubPreview(preview) ? preview : null
  const direct = marketQueryReady(query) ? directRef(query, source) : null

  return (
    <div className="skill-market">
      <div className="skill-market-tabs">
        {SOURCES.map((s) => (
          <button
            key={s.id}
            type="button"
            className={source === s.id ? 'skill-tab active' : 'skill-tab'}
            onClick={() => setSource(s.id)}
          >
            {s.label}
          </button>
        ))}
        <input
          className="theme-field skill-market-search"
          value={query}
          placeholder={
            source === 'github'
              ? '搜 GitHub 仓库（如 pdf、anthropic/skills）'
              : '搜 ClawHub skill（如 pdf）'
          }
          onChange={(e) => setQuery(e.target.value)}
        />
        {searching ? <span className="settings-row-note">搜索中…</span> : null}
      </div>

      {rateLimited ? (
        <p className="settings-row-note skill-warn">
          GitHub 搜索限速（未登录 10 次/分钟）——稍后再试，或设置 GITHUB_TOKEN 后重启宿主。
        </p>
      ) : null}
      {sourceErrors.map((line) => (
        <p key={line} className="settings-row-note skill-warn">
          {line}
        </p>
      ))}
      {error ? <p className="skill-error">{error}</p> : null}

      {direct ? (
        <button
          type="button"
          className={
            selected?.installRef === direct.installRef
              ? 'skill-hit skill-hit-direct active'
              : 'skill-hit skill-hit-direct'
          }
          onClick={() => void choose(direct)}
        >
          <span className="skill-hit-main">
            <span className="skill-hit-name">{direct.installRef}</span>
            <span className="settings-row-note">直接预览这个引用（不搜索）</span>
          </span>
        </button>
      ) : null}

      {hits.length > 0 ? (
        <div className="skill-hits">
          {hits.map((hit) => (
            <button
              key={`${hit.source}:${hit.installRef}`}
              type="button"
              className={selected?.installRef === hit.installRef ? 'skill-hit active' : 'skill-hit'}
              onClick={() => void choose(hit)}
            >
              <span className="skill-hit-main">
                <span className="skill-hit-name">{hit.name}</span>
                <span className="settings-row-note">{hit.installRef}</span>
              </span>
              <span className="settings-row-note">
                {hit.stars !== undefined ? `★ ${hit.stars}` : ''}
              </span>
            </button>
          ))}
        </div>
      ) : null}

      {previewing ? <p className="settings-row-note">读取预览…</p> : null}

      {preview ? (
        <div className="skill-preview">
          <div className="skill-preview-head">
            <span className="skill-hit-name">{previewTitle(preview)}</span>
            <span className="settings-row-note">{previewSummary(preview)}</span>
          </div>
          {'suspicious' in preview && preview.suspicious ? (
            <p className="skill-error">ClawHub 将此 skill 标记为可疑，已禁止安装。</p>
          ) : null}
          {preview.description ? <p className="skill-preview-desc">{preview.description}</p> : null}
          <p className="settings-row-note">
            文件：{preview.files.slice(0, 8).join(', ')}
            {preview.files.length > 8 ? ` … +${preview.files.length - 8}` : ''}
          </p>
          {githubPreview && subdirOptions(githubPreview).length > 1 ? (
            <label className="skill-field">
              <span>安装目录</span>
              <select
                className="theme-field"
                value={subdir}
                onChange={(e) => setSubdir(e.target.value)}
              >
                {subdirOptions(githubPreview).map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="skill-field">
            <span>名称</span>
            <input
              className="theme-field"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="默认取 SKILL.md 的 name"
            />
          </label>
          <label className="skill-field">
            <span>说明</span>
            <input
              className="theme-field"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="可选"
            />
          </label>
          {preview.skillMd ? (
            <details className="skill-preview-md">
              <summary>SKILL.md 预览</summary>
              <pre>{preview.skillMd}</pre>
            </details>
          ) : null}
          <div className="skill-actions">
            <button
              type="button"
              className="btn solid"
              disabled={!canInstall(preview, installing)}
              onClick={() => void install()}
            >
              {installing ? '安装中…' : '安装'}
            </button>
            <span className="settings-row-note">安装到 ~/.waw/tui/skills/&lt;id&gt;</span>
          </div>
          {note ? <p className="skill-note">{note}</p> : null}
        </div>
      ) : null}
    </div>
  )
}
