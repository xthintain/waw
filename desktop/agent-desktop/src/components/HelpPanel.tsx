import { useEffect } from 'react'
import { helpGroups } from '../lib/help-groups'
import { useDesktop } from '../store'

/**
 * `/help` draws the command list in a panel instead of pasting it into the
 * conversation. The transcript keeps only the command the person typed; this
 * surface is where the list belongs, and it stays open while they read it.
 */
export function HelpPanel() {
  const { dispatch } = useDesktop()
  const close = () => dispatch({ type: 'dialog', dialog: null })

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dispatch({ type: 'dialog', dialog: null })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [dispatch])

  return (
    <div className="help-panel">
      <header className="help-head">
        <div>
          <h2 id="desk-dialog-title">斜杠命令</h2>
          <p className="help-sub">输入 / 后可用方向键选择；命令只发送命令本身，展开说明留给模型</p>
        </div>
        <button type="button" className="help-close" aria-label="关闭" onClick={close}>
          ×
        </button>
      </header>

      <div className="help-body">
        {helpGroups().map((group) => (
          <section className="help-group" key={group.id}>
            <h3>{group.title}</h3>
            <ul>
              {group.commands.map((command) => (
                <li key={command.name}>
                  <code className="help-usage">{command.usage}</code>
                  <span className="help-desc">{command.description}</span>
                  {command.argsRequired ? <span className="help-required">需要参数</span> : null}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>

      <footer className="help-foot">
        <span>
          资源面板：<code>$</code> 前缀（skills / mcps / plugins）
        </span>
        <span className="help-hint">Esc 关闭</span>
      </footer>
    </div>
  )
}
