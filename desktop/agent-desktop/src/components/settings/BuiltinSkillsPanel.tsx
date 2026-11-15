import { useEffect, useMemo, useState } from 'react'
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

/** What the editor holds: the whole document, plus what the host last confirmed. */
type Draft = {
  id: string
  name: string
  draft: string
  saved: string
  baseText: string
  descriptionDefault?: string
}

type Busy = 'load' | 'save' | 'polish' | 'restore' | null

/**
 * The shipped skill books, editable in place.
 *
 * Why a page of its own rather than a row in 工具与权限: a book is prose the model
 * follows (steps, commands, caveats), not one sentence about when to call a
 * tool. So the editor is a document editor, and the thing it edits is a copy —
 * saving writes `.edited/SKILL.md` beside the shipped file, which is what lets a
 * program upgrade refresh the original without erasing the user's work.
 */
export function BuiltinSkillsPanel() {
  const [rows, setRows] = useState<TuiBuiltinSkillRow[]>([])
  const [query, setQuery] = useState('')
  const [note, setNote] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [busy, setBusy] = useState<Busy>(null)
  const [editNote, setEditNote] = useState<{ text: string; err?: boolean } | null>(null)

  async function refresh(): Promise<void> {
    setRows(await tuiFetchBuiltinSkills())
  }

  useEffect(() => {
    void (async () => {
      const ok = isTuiHostConnected() || (await probeTuiHost())
      if (!ok) {
        setNote('TUI host 未连接 — 请先 pnpm --filter @waw/tui host')
        setRows([])
        return
      }
      setNote('')
      await refresh()
    })()
  }, [])

  const filtered = useMemo(() => filterSkillRows(rows, query), [rows, query])
  const editedCount = useMemo(() => editedSkillCount(rows), [rows])

  // A book can be dozens of rows down the list; opening it must not leave the editor
  // (and its save row) below the fold. Keyed on the id, so typing does not yank
  // the panel on every keystroke.
  const editingId = draft?.id
  useEffect(() => {
    if (!editingId) return
    document.querySelector(`[data-skill-id="${editingId}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [editingId])

  async function open(id: string): Promise<void> {
    if (busy) return
    setBusy('load')
    setEditNote(null)
    const detail = await tuiFetchBuiltinSkill(id)
    setBusy(null)
    if (!detail) {
      setEditNote({ text: '读取失败：这本书可能已被移动或删除。', err: true })
      return
    }
    adopt(detail)
  }

  function adopt(detail: TuiBuiltinSkillDetail, edited = detail.text): void {
    setDraft({
      id: detail.id,
      name: detail.name,
      draft: edited,
      saved: detail.text,
      baseText: detail.baseText,
      ...(detail.descriptionDefault ? { descriptionDefault: detail.descriptionDefault } : {}),
    })
  }

  async function save(): Promise<void> {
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
        ? '已保存：正文下一轮 skill::read 就能读到，提示里的简介从下一轮对话生效。'
        : '已恢复内置版本。',
    })
    await refresh()
  }

  async function polish(): Promise<void> {
    const current = draft
    if (!current || busy || !canPolishSkill(current.draft)) return
    setBusy('polish')
    // Only the body goes to the provider; the frontmatter is re-attached by the
    // host, so a polish cannot rewrite the description the prompt index uses.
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

  const bytes = draft ? skillByteLength(draft.draft) : 0
  const tooBig = overSkillByteLimit(bytes)
  const dirty = draft ? skillDraftDirty(draft.draft, draft.saved) : false
  const editingVisible = draft ? isSkillVisible(draft.id, filtered) : true
  const editingRow = draft ? rows.find((row) => row.id === draft.id) : undefined

  return (
    <section className="settings-section bskill-panel">
      <div className="models-head">
        <div>
          <h3>内置 Skill</h3>
          <p className="settings-row-note">
            随程序发布的 {rows.length || '—'} 本 skill 书（`tui/skills/&lt;id&gt;/SKILL.md`）。
            这里改的是整份文档：保存写到书目录下的 <code>.edited/SKILL.md</code>，不改发布副本，
            所以恢复默认总是回到干净的原版，程序升级也不会抹掉你的修改。
          </p>
        </div>
      </div>

      <div className="models-box">
        <div className="models-box-head">
          <strong>技能书</strong>
          <span className="settings-row-note">
            {note ||
              `${filtered.length}/${rows.length} 本${editedCount > 0 ? ` · ${editedCount} 个已自定义` : ''}`}
          </span>
        </div>

        <div className="tools-toolbar">
          <div className="catalog-search tools-search">
            <svg
              className="catalog-search-icon"
              width="14"
              height="14"
              viewBox="0 0 14 14"
              aria-hidden
            >
              <circle cx="6" cy="6" r="4.25" fill="none" stroke="currentColor" strokeWidth="1.4" />
              <path
                d="M9.2 9.2 12 12"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
            </svg>
            <input
              className="theme-field catalog-search-input"
              type="search"
              value={query}
              placeholder="搜索 id、名称或简介…"
              aria-label="搜索内置 skill"
              onChange={(event) => setQuery(event.target.value)}
            />
            {query.trim() ? (
              <button
                type="button"
                className="catalog-search-clear"
                aria-label="清除搜索"
                onClick={() => setQuery('')}
              >
                清除
              </button>
            ) : null}
          </div>
        </div>

        {draft && !editingVisible ? (
          <div className="guide-orphan">
            <span>
              正在编辑 <code>{draft.id}</code>，当前搜索下不可见；草稿已保留。
            </span>
            <button type="button" className="btn ghost" onClick={() => setQuery('')}>
              清除筛选
            </button>
          </div>
        ) : null}

        {editNote ? (
          <p
            className={
              editNote.err ? 'settings-row-note guide-note err' : 'settings-row-note guide-note'
            }
          >
            {editNote.text}
          </p>
        ) : null}

        {note ? (
          <p className="settings-row-note models-empty">{note}</p>
        ) : filtered.length === 0 ? (
          <p className="settings-row-note models-empty">
            {rows.length === 0 ? '宿主没有返回内置 skill。' : '没有匹配的 skill。'}
          </p>
        ) : (
          <ul className="bskill-list">
            {filtered.map((row) => {
              const isEditing = draft?.id === row.id
              return (
                <li
                  key={row.id}
                  data-skill-id={row.id}
                  className={['bskill-row', isEditing ? 'editing' : ''].filter(Boolean).join(' ')}
                >
                  <div className="bskill-head">
                    <code className="bskill-id">{row.id}</code>
                    {skillBadges(row).map((badge) => (
                      <i
                        key={badge}
                        className={
                          badge === 'edited'
                            ? 'chip ok'
                            : badge === 'disabled'
                              ? 'chip'
                              : 'chip warn'
                        }
                      >
                        {SKILL_BADGE_LABELS[badge]}
                      </i>
                    ))}
                    {isEditing ? null : (
                      <span className="bskill-head-actions">
                        <button
                          type="button"
                          className="btn ghost guide-action"
                          disabled={busy !== null}
                          onClick={() => void open(row.id)}
                        >
                          {row.edited ? '编辑' : '打开'}
                        </button>
                      </span>
                    )}
                  </div>

                  <p className="bskill-desc">
                    {row.name}
                    {row.description ? ` — ${row.description}` : ''}
                  </p>
                  <p className="bskill-meta">
                    {row.files.length} 个文件 · {(row.bytes / 1024).toFixed(1)} KiB
                    {row.baseChanged ? ' · 内置版已更新，恢复默认会得到当前版本' : ''}
                  </p>

                  {isEditing && draft ? (
                    <div className="bskill-editor">
                      <textarea
                        className="theme-field bskill-editor-input"
                        value={draft.draft}
                        rows={16}
                        spellCheck={false}
                        aria-label={`${row.id} 的 SKILL.md`}
                        onChange={(event) => setDraft({ ...draft, draft: event.target.value })}
                      />
                      <div className="bskill-editor-actions">
                        <button
                          type="button"
                          className="btn solid"
                          disabled={busy !== null || !dirty || tooBig}
                          onClick={() => void save()}
                        >
                          {busy === 'save' ? '保存中…' : '保存'}
                        </button>
                        <button
                          type="button"
                          className="btn ghost"
                          disabled={busy !== null || !canPolishSkill(draft.draft)}
                          onClick={() => void polish()}
                        >
                          {busy === 'polish' ? '润色中…' : '润色'}
                        </button>
                        <button
                          type="button"
                          className="btn ghost"
                          disabled={busy !== null}
                          onClick={() => {
                            setDraft(null)
                            setEditNote(null)
                          }}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          className="btn ghost"
                          disabled={busy !== null || !editingRow?.edited}
                          onClick={() => void restore()}
                        >
                          {busy === 'restore' ? '恢复中…' : '恢复默认'}
                        </button>
                        <span className={tooBig ? 'bskill-count err' : 'bskill-count'}>
                          {bytes.toLocaleString()}/{SKILL_FILE_MAX_BYTES.toLocaleString()} 字节
                          {dirty ? ' · 未保存' : ''}
                        </span>
                      </div>
                      <p className="bskill-editor-hint">
                        整份 SKILL.md（frontmatter + 正文）。「润色」只把正文发给当前默认模型，
                        frontmatter 原样回贴，不自动保存。
                        {draft.descriptionDefault ? ` 内置简介：${draft.descriptionDefault}` : ''}
                      </p>
                      {tooBig ? (
                        <p className="settings-row-note guide-note err">
                          超过单本 256 KiB 上限，无法保存；请删减后再存。
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <p className="settings-row-note">
        用户自装的同名书、GitHub / ClawHub 书不在本页；开关仍在「插件」里（关闭的书照样可编辑，
        只是不进提示索引）。正文保存后 <code>skill::read</code> 立即读到。
      </p>
    </section>
  )
}
