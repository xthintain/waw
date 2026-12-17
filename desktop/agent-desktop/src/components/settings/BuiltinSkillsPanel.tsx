import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  isTuiHostConnected,
  probeTuiHost,
  tuiFetchBuiltinSkill,
  tuiFetchBuiltinSkills,
  tuiPolishBuiltinSkill,
  tuiRestoreBuiltinSkill,
  tuiSaveBuiltinSkill,
} from '../../agent/tui-host-api'
import type { TuiBuiltinSkillDetail, TuiBuiltinSkillRow } from '../../agent/tui-types'
import {
  canPolishSkill,
  editedSkillCount,
  filterSkillRows,
  isSkillVisible,
  overSkillByteLimit,
  SKILL_BADGE_LABELS,
  SKILL_FILE_MAX_BYTES,
  skillBadges,
  skillByteLength,
  skillDraftDirty,
} from '../../settings/skill-editor'

type Draft = {
  id: string
  name: string
  draft: string
  saved: string
  baseText: string
  descriptionDefault?: string
}

type Busy = 'load' | 'save' | 'polish' | 'restore' | null
type SkillFilter = 'all' | 'edited'

/**
 * 剥离简介开头重复出现的 `waw-xxx — ` / `name — ` 前缀，保持目录摘要清爽。
 */
function cleanSkillSummary(row: TuiBuiltinSkillRow): string {
  const raw = (row.description || '').trim()
  if (!raw) return row.name !== row.id ? row.name : '内置技能书'
  const prefixes = [row.id, row.name].filter(Boolean)
  for (const prefix of prefixes) {
    const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const stripped = raw.replace(new RegExp(`^${escaped}\\s*[—–\\-:]\\s*`, 'i'), '').trim()
    if (stripped && stripped !== raw) return stripped
  }
  return raw
}

/**
 * 内置 Skill：无外框左右分栏工作台（左 37% 目录浏览 / 右 63% 直写 SKILL.md 画布）。
 * 彻底消除列表内展开造成的跳滚，并支持 Ctrl+S 快捷保存与 2px 细容量线。
 */
export function BuiltinSkillsPanel() {
  const [rows, setRows] = useState<TuiBuiltinSkillRow[]>([])
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<SkillFilter>('all')
  const [note, setNote] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [busy, setBusy] = useState<Busy>(null)
  const [editNote, setEditNote] = useState<{ text: string; err?: boolean } | null>(null)
  const autoOpenedRef = useRef(false)

  const adopt = useCallback((detail: TuiBuiltinSkillDetail, edited = detail.text): void => {
    setDraft({
      id: detail.id,
      name: detail.name,
      draft: edited,
      saved: detail.text,
      baseText: detail.baseText,
      ...(detail.descriptionDefault ? { descriptionDefault: detail.descriptionDefault } : {}),
    })
  }, [])

  const open = useCallback(
    async (id: string): Promise<void> => {
      setBusy('load')
      setEditNote(null)
      const detail = await tuiFetchBuiltinSkill(id)
      setBusy(null)
      if (!detail) {
        setEditNote({ text: '读取失败：这本书可能已被移动或删除。', err: true })
        return
      }
      adopt(detail)
    },
    [adopt],
  )

  const refresh = useCallback(async (): Promise<TuiBuiltinSkillRow[]> => {
    const next = await tuiFetchBuiltinSkills()
    setRows(next)
    return next
  }, [])

  useEffect(() => {
    void (async () => {
      const ok = isTuiHostConnected() || (await probeTuiHost())
      if (!ok) {
        setNote('TUI host 未连接 — 请先 pnpm --filter @waw/tui host')
        setRows([])
        return
      }
      setNote('')
      const next = await refresh()
      if (!autoOpenedRef.current && next.length > 0) {
        autoOpenedRef.current = true
        void open(next[0]!.id)
      }
    })()
  }, [open, refresh])

  const filteredByQuery = useMemo(() => filterSkillRows(rows, query), [rows, query])
  const filtered = useMemo(
    () => (filter === 'edited' ? filteredByQuery.filter((r) => r.edited) : filteredByQuery),
    [filteredByQuery, filter],
  )
  const editedCount = useMemo(() => editedSkillCount(rows), [rows])

  const bytes = draft ? skillByteLength(draft.draft) : 0
  const tooBig = overSkillByteLimit(bytes)
  const dirty = draft ? skillDraftDirty(draft.draft, draft.saved) : false
  const editingVisible = draft ? isSkillVisible(draft.id, filtered) : true
  const editingRow = draft ? rows.find((row) => row.id === draft.id) : undefined

  const save = useCallback(async (): Promise<void> => {
    const current = draft
    if (!current || busy) return
    setBusy('save')
    const res = await tuiSaveBuiltinSkill(current.id, current.draft)
    setBusy(null)
    if (!res.ok || !res.skill) {
      setEditNote({ text: res.message || '保存失败', err: true })
      return
    }
    adopt(res.skill)
    setEditNote({
      text: res.skill.edited
        ? '已保存：正文下一轮 skill::read 生效，简介从下一轮对话生效。'
        : '已恢复内置版本。',
    })
    await refresh()
  }, [adopt, busy, draft, refresh])

  async function polish(): Promise<void> {
    const current = draft
    if (!current || busy || !canPolishSkill(current.draft)) return
    setBusy('polish')
    const res = await tuiPolishBuiltinSkill({ id: current.id, text: current.draft })
    setBusy(null)
    if (!res.ok || typeof res.text !== 'string') {
      setEditNote({ text: res.message || '润色失败', err: true })
      return
    }
    setDraft({ ...current, draft: res.text })
    setEditNote({
      text: [
        res.truncated ? '润色结果过长，已截断。' : '已替换草稿，记得保存。',
        res.strippedFrontmatter ? '模型回贴的 frontmatter 已丢弃，原文保留。' : '',
        res.hasFrontmatter === false ? '草稿没有 frontmatter，简介仍用内置值。' : '',
      ]
        .filter(Boolean)
        .join(''),
    })
  }

  async function restore(): Promise<void> {
    const current = draft
    if (!current || busy) return
    setBusy('restore')
    const res = await tuiRestoreBuiltinSkill(current.id)
    setBusy(null)
    if (!res.ok || !res.skill) {
      setEditNote({ text: res.message || '恢复默认失败', err: true })
      return
    }
    adopt(res.skill)
    setEditNote({ text: '已恢复内置版本；下次程序升级会随新版本更新。' })
    await refresh()
  }

  const lineCount = useMemo(
    () => (draft ? Math.max(12, draft.draft.split('\n').length) : 12),
    [draft],
  )
  const capacityPct = Math.min(100, (bytes / SKILL_FILE_MAX_BYTES) * 100)

  return (
    <section className="settings-section bskill-panel">
      <header className="models-head bskill-top-head">
        <div className="models-head-inline">
          <h3>内置 Skill</h3>
          <span className="settings-row-note">
            {note ||
              `${rows.length} 本技能书${editedCount > 0 ? ` · ${editedCount} 个已自定义` : ''}`}
          </span>
        </div>
        <span className="settings-row-note bskill-upgrade-hint">
          编辑自动写入本地副本，程序升级不覆盖
        </span>
      </header>

      {note ? (
        <p className="settings-row-note models-empty">{note}</p>
      ) : (
        <div className="bskill-split">
          <div className="bskill-sidebar">
            <div className="bskill-filter-bar">
              <label className="inline-search bskill-inline-search">
                <svg width="13" height="13" viewBox="0 0 14 14" aria-hidden>
                  <circle
                    cx="6"
                    cy="6"
                    r="4.25"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.4"
                  />
                  <path
                    d="M9.2 9.2 12 12"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                  />
                </svg>
                <input
                  type="search"
                  value={query}
                  placeholder="搜索技能书…"
                  aria-label="搜索内置 skill"
                  onChange={(event) => setQuery(event.target.value)}
                />
                {query.trim() ? (
                  <button
                    type="button"
                    className="inline-search-clear"
                    aria-label="清除搜索"
                    onClick={() => setQuery('')}
                  >
                    ×
                  </button>
                ) : null}
              </label>

              <div className="underline-tabs bskill-tabs" role="tablist" aria-label="技能书筛选">
                <button
                  type="button"
                  role="tab"
                  aria-selected={filter === 'all'}
                  className={filter === 'all' ? 'underline-tab on' : 'underline-tab'}
                  onClick={() => setFilter('all')}
                >
                  全部 <span>{rows.length}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={filter === 'edited'}
                  className={filter === 'edited' ? 'underline-tab on' : 'underline-tab'}
                  onClick={() => setFilter('edited')}
                >
                  已自定义 <span>{editedCount}</span>
                </button>
              </div>
            </div>

            {draft && !editingVisible ? (
              <div className="guide-orphan">
                <span>
                  正在编辑 <code>{draft.id}</code>，当前筛选下不可见。
                </span>
                <button
                  type="button"
                  className="text-action accent"
                  onClick={() => {
                    setQuery('')
                    setFilter('all')
                  }}
                >
                  清除筛选
                </button>
              </div>
            ) : null}

            {filtered.length === 0 ? (
              <p className="settings-row-note models-empty">
                {rows.length === 0 ? '宿主没有返回内置 skill。' : '没有匹配的 skill。'}
              </p>
            ) : (
              <ul className="bskill-list">
                {filtered.map((row) => {
                  const selected = draft?.id === row.id
                  const badges = skillBadges(row)
                  return (
                    <li
                      key={row.id}
                      data-skill-id={row.id}
                      className={selected ? 'bskill-row on' : 'bskill-row'}
                    >
                      <button
                        type="button"
                        className="bskill-row-btn"
                        aria-current={selected ? 'true' : undefined}
                        disabled={busy === 'load'}
                        onClick={() => {
                          if (!selected) void open(row.id)
                        }}
                      >
                        <div className="bskill-head">
                          <code className="bskill-id">{row.id}</code>
                          {badges.map((badge) => (
                            <span
                              key={badge}
                              className={
                                badge === 'edited'
                                  ? 'bskill-badge warn'
                                  : badge === 'disabled'
                                    ? 'bskill-badge muted'
                                    : 'bskill-badge warn'
                              }
                            >
                              · {badge === 'edited' ? '已自定义' : SKILL_BADGE_LABELS[badge]}
                            </span>
                          ))}
                          <span className="bskill-size">{(row.bytes / 1024).toFixed(1)} KiB</span>
                        </div>
                        <p className="bskill-desc">{cleanSkillSummary(row)}</p>
                        <p className="bskill-meta">
                          {row.files.length} 个文件 · {row.edited ? '本地副本生效中' : '内置版本'}
                        </p>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>

          <div className="bskill-canvas">
            {draft ? (
              <>
                <div className="bskill-doc-head">
                  <div className="bskill-doc-title">
                    <code className="bskill-doc-id">{draft.id}</code>
                    <span className="bskill-doc-file">/ SKILL.md</span>
                  </div>
                  <div className="bskill-doc-actions">
                    <button
                      type="button"
                      className="text-action accent"
                      disabled={busy !== null || !canPolishSkill(draft.draft)}
                      onClick={() => void polish()}
                    >
                      {busy === 'polish' ? '润色中…' : '✦ AI 润色'}
                    </button>
                    <button
                      type="button"
                      className="text-action muted"
                      disabled={busy !== null || !editingRow?.edited}
                      onClick={() => void restore()}
                    >
                      {busy === 'restore' ? '恢复中…' : '恢复默认'}
                    </button>
                    <button
                      type="button"
                      className="btn solid bskill-save-btn"
                      disabled={busy !== null || !dirty || tooBig}
                      onClick={() => void save()}
                    >
                      {busy === 'save' ? '保存中…' : '保存'}
                    </button>
                  </div>
                </div>

                <div className="bskill-cap-row">
                  <span className={tooBig ? 'bskill-cap-text err' : 'bskill-cap-text'}>
                    容量 {(bytes / 1024).toFixed(1)} / {Math.round(SKILL_FILE_MAX_BYTES / 1024)} KiB
                    {dirty ? ' · 未保存' : ' · 下一轮 skill::read 即生效'}
                  </span>
                </div>
                <div className="bskill-cap-line" aria-hidden>
                  <span
                    className={tooBig ? 'bskill-cap-fill err' : 'bskill-cap-fill'}
                    style={{ width: `${Math.max(2, capacityPct)}%` }}
                  />
                </div>

                {editNote ? (
                  <p
                    className={
                      editNote.err
                        ? 'settings-row-note guide-note err'
                        : 'settings-row-note guide-note'
                    }
                  >
                    {editNote.text}
                  </p>
                ) : null}

                {tooBig ? (
                  <p className="settings-row-note guide-note err">
                    超过单本 {Math.round(SKILL_FILE_MAX_BYTES / 1024)} KiB
                    上限，无法保存；请删减后再存。
                  </p>
                ) : null}

                <div className="bskill-editor-surface">
                  <div className="bskill-gutter" aria-hidden>
                    {Array.from({ length: lineCount }, (_, idx) => (
                      <span key={idx}>{idx + 1}</span>
                    ))}
                  </div>
                  <textarea
                    className="bskill-editor-input"
                    value={draft.draft}
                    rows={Math.max(16, Math.min(28, lineCount))}
                    spellCheck={false}
                    aria-label={`${draft.id} 的 SKILL.md`}
                    onKeyDown={(event) => {
                      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
                        event.preventDefault()
                        if (!busy && dirty && !tooBig) void save()
                      }
                    }}
                    onChange={(event) => setDraft({ ...draft, draft: event.target.value })}
                  />
                </div>

                <p className="bskill-editor-hint">
                  Ctrl+S 保存 · AI 润色仅优化正文，保留 frontmatter 简介
                </p>
              </>
            ) : (
              <div className="bskill-empty-canvas">
                <p className="settings-row-note">
                  {busy === 'load' ? '正在读取技能书…' : '在左侧选择一本技能书查看或编辑 SKILL.md'}
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
