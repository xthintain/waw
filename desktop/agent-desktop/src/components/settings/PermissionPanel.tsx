import { useEffect, useState } from 'react'
import { tuiFetchPermissions, tuiSavePermissions } from '../../agent/tui-host-api'

function linesOf(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
}

/**
 * The only execution gate: rules the user typed.
 * Shell rules match a command line; tool rules match a tool name. Both use `*` globs.
 */
export function PermissionPanel() {
  const [shell, setShell] = useState('')
  const [tools, setTools] = useState('')
  const [note, setNote] = useState('读取中…')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    void (async () => {
      const data = await tuiFetchPermissions()
      if (!data) {
        setNote('TUI host 未连接，黑名单还不能保存')
        return
      }
      setShell(data.shellBlacklist.join('\n'))
      setTools(data.toolBlacklist.join('\n'))
      setNote('')
    })()
  }, [])

  async function save() {
    setBusy(true)
    const result = await tuiSavePermissions({
      shellBlacklist: linesOf(shell),
      toolBlacklist: linesOf(tools),
    })
    setBusy(false)
    setNote(result.ok ? '已保存' : (result.reason ?? '保存失败'))
  }

  return (
    <div className="perm-panel">
      <label className="perm-field">
        <span className="perm-field-title">
          <strong>Shell 命令黑名单</strong>
          <span className="settings-row-note">每行一条 glob 规则（留空则不额外拦截）</span>
        </span>
        <textarea
          className="perm-list"
          value={shell}
          spellCheck={false}
          placeholder={'rm -rf *\nsudo *'}
          onChange={(event) => setShell(event.target.value)}
        />
      </label>
      <label className="perm-field">
        <span className="perm-field-title">
          <strong>工具名黑名单</strong>
          <span className="settings-row-note">匹配完整工具名或通配符</span>
        </span>
        <textarea
          className="perm-list"
          value={tools}
          spellCheck={false}
          placeholder={'shell::exec\nbrowser_use'}
          onChange={(event) => setTools(event.target.value)}
        />
      </label>
      <div className="perm-actions">
        <button type="button" className="btn solid" disabled={busy} onClick={() => void save()}>
          保存黑名单
        </button>
        <span className="settings-row-note">{note}</span>
      </div>
    </div>
  )
}
