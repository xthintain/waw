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
      setNote('空名单表示全部直接执行')
    })()
  }, [])

  async function save() {
    setBusy(true)
    const result = await tuiSavePermissions({
      shellBlacklist: linesOf(shell),
      toolBlacklist: linesOf(tools),
    })
    setBusy(false)
    setNote(result.ok ? '已保存，下一轮工具调用生效' : (result.reason ?? '保存失败'))
  }

  return (
    <div className="perm-panel">
      <p className="settings-row-note">
        模型可以调用全部已注册工具。只有写在下面的 shell 命令或工具名会先询问。一行一条，`*`
        为通配。
      </p>
      <label className="perm-field">
        <span>Shell 命令黑名单</span>
        <textarea
          className="perm-list"
          value={shell}
          spellCheck={false}
          placeholder={'rm -rf *\nsudo *'}
          onChange={(event) => setShell(event.target.value)}
        />
      </label>
      <label className="perm-field">
        <span>工具名黑名单</span>
        <textarea
          className="perm-list"
          value={tools}
          spellCheck={false}
          placeholder={'shell::exec\nbrowser_use'}
          onChange={(event) => setTools(event.target.value)}
        />
      </label>
      <div className="perm-actions">
        <button type="button" className="btn" disabled={busy} onClick={() => void save()}>
          保存黑名单
        </button>
        <span className="settings-row-note">{note}</span>
      </div>
    </div>
  )
}
