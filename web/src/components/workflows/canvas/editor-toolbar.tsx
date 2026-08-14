export type EditorToolbarProps = {
  mode: 'create' | 'edit'
  name: string
  description: string
  sessionId: string
  sessions: Array<{ id: string; title: string }>
  busy: boolean
  runActive: boolean
  jsonOpen?: boolean
  onChangeName: (v: string) => void
  onChangeDescription: (v: string) => void
  onChangeSessionId: (v: string) => void
  onBack: () => void
  onValidate: () => void
  onRun: () => void
  onCancelRun: () => void
  onSave: () => void
  onToggleJson: () => void
}

export function EditorToolbar({
  mode,
  name,
  description,
  sessionId,
  sessions,
  busy,
  runActive,
  jsonOpen = false,
  onChangeName,
  onChangeDescription,
  onChangeSessionId,
  onBack,
  onValidate,
  onRun,
  onCancelRun,
  onSave,
  onToggleJson,
}: EditorToolbarProps): JSX.Element {
  const disabled = busy || runActive

  return (
    <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--color-line)] bg-[var(--color-surface)] px-3 py-2">
      <button type="button" className="ui-btn-ghost shrink-0" onClick={onBack}>
        ← 返回
      </button>

      <span className="hidden shrink-0 text-xs font-medium text-[var(--color-ink-muted)] sm:inline">
        {mode === 'create' ? '新建模板' : '编辑模板'}
      </span>

      <input
        type="text"
        className="ui-field min-w-[8rem] max-w-[14rem] flex-1 !py-1.5 text-sm"
        value={name}
        onChange={(e) => onChangeName(e.target.value)}
        disabled={disabled}
        placeholder="模板名称"
        aria-label="模板名称"
      />

      <input
        type="text"
        className="ui-field min-w-[10rem] max-w-[18rem] flex-[1.5] !py-1.5 text-sm"
        value={description}
        onChange={(e) => onChangeDescription(e.target.value)}
        disabled={disabled}
        placeholder="说明（可选）"
        aria-label="模板说明"
      />

      <div className="flex min-w-[12rem] flex-1 flex-wrap items-center gap-1.5">
        <select
          className="ui-select ui-select--compact w-auto min-w-[9rem] max-w-[14rem]"
          value={sessions.some((s) => s.id === sessionId) ? sessionId : ''}
          onChange={(e) => onChangeSessionId(e.target.value)}
          disabled={disabled}
          aria-label="运行会话"
        >
          <option value="">选择会话…</option>
          {sessions.map((s) => (
            <option key={s.id} value={s.id}>
              {s.title} ({s.id.slice(0, 8)}…)
            </option>
          ))}
        </select>
        <input
          type="text"
          className="ui-field min-w-[8rem] flex-1 !py-1.5 font-mono text-xs"
          value={sessionId}
          onChange={(e) => onChangeSessionId(e.target.value)}
          disabled={disabled}
          placeholder="或粘贴 sessionId"
          aria-label="会话 ID"
        />
      </div>

      <div className="ml-auto flex shrink-0 flex-wrap items-center gap-1.5">
        <button type="button" className="ui-btn-ghost" disabled={disabled} onClick={onValidate}>
          校验
        </button>
        <button type="button" className="ui-btn-primary" disabled={disabled} onClick={onRun}>
          运行
        </button>
        {runActive ? (
          <button type="button" className="ui-btn-danger" disabled={busy} onClick={onCancelRun}>
            取消
          </button>
        ) : null}
        <button type="button" className="ui-btn-primary" disabled={disabled} onClick={onSave}>
          保存
        </button>
        <button
          type="button"
          className={jsonOpen ? 'ui-btn-primary' : 'ui-btn-ghost'}
          aria-pressed={jsonOpen}
          onClick={onToggleJson}
        >
          高级 JSON
        </button>
      </div>
    </header>
  )
}
