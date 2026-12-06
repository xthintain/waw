/**
 * Inline repository inspection drawer for the GitHub Discover pane.
 *
 * Shows README excerpt, detected SKILL.md paths, MCP launch commands, and
 * one-click actions (install Skill, register MCP server, open in built-in
 * browser, or copy install reference).
 */
import { useEffect, useState } from 'react'
import {
  tuiAddPluginServer,
  tuiInstallSkill,
  type TuiDiscoverHit,
  type TuiRepoInspectDetail,
} from '../agent/tui-host-api'
import { openBrowserPane } from '../browser/register'

function subdirOf(skillPath: string): string {
  return skillPath.replace(/(?:^|\/)SKILL\.md$/i, '').replace(/^\/+|\/+$/g, '')
}

export function DiscoverDetailDrawer({
  hit,
  detail,
  loading,
  error,
  onClose,
}: {
  hit: TuiDiscoverHit
  detail: TuiRepoInspectDetail | null
  loading: boolean
  error: string
  onClose: () => void
}) {
  const [selectedSubdir, setSelectedSubdir] = useState(hit.skillSubdir ?? '')
  const [busyAction, setBusyAction] = useState('')
  const [actionNote, setActionNote] = useState('')
  const [actionError, setActionError] = useState('')

  useEffect(() => {
    setSelectedSubdir(hit.skillSubdir ?? '')
    setActionNote('')
    setActionError('')
  }, [hit.fullName, hit.skillSubdir])

  useEffect(() => {
    if (!detail || detail.skillPaths.length === 0) return
    if (selectedSubdir) return
    setSelectedSubdir(subdirOf(detail.skillPaths[0]!))
  }, [detail, selectedSubdir])

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text)
      setActionError('')
      setActionNote(`已复制 ${label}`)
    } catch {
      setActionError('无法写入剪贴板')
    }
  }

  async function installSkillNow() {
    setBusyAction('skill')
    setActionNote('')
    setActionError('')
    const r = await tuiInstallSkill({
      source: 'github',
      ref: hit.fullName,
      ...(selectedSubdir ? { subdir: selectedSubdir } : {}),
    })
    setBusyAction('')
    if (!r.ok) {
      setActionError(r.message)
      return
    }
    setActionNote(`已安装 Skill「${r.value.name}」（id: ${r.value.id}）`)
  }

  async function addMcpServer(suggestion: { id?: string; command?: string; args?: string[] }) {
    if (!suggestion.command) return
    const id = suggestion.id || hit.repo.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')
    setBusyAction(`mcp:${id}`)
    setActionNote('')
    setActionError('')
    const r = await tuiAddPluginServer({
      id,
      name: hit.repo,
      transport: 'stdio',
      command: suggestion.command,
      args: suggestion.args,
      autoLoad: true,
    })
    setBusyAction('')
    if (!r.ok) {
      setActionError(r.reason || '添加 MCP 服务器失败')
      return
    }
    setActionNote(`已添加并激活 MCP「${id}」，模型可通过 tool::search 发现其工具`)
  }

  const skillPaths = detail?.skillPaths ?? hit.signals.skillPaths
  const mcpSuggestions = (detail?.installSuggestions ?? []).filter((s) => s.kind === 'mcp-stdio')

  return (
    <section className="ghd-detail" aria-label={`仓库详情 ${hit.fullName}`}>
      <header className="ghd-detail-head">
        <div className="ghd-detail-title-wrap">
          <strong className="ghd-detail-title">{hit.fullName}</strong>
          <span className="ghd-detail-meta">
            ★ {hit.stars.toLocaleString()}
            {hit.language ? ` · ${hit.language}` : ''}
            {hit.license ? ` · ${hit.license}` : ''}
          </span>
        </div>
        <button type="button" className="ghd-btn ghd-btn-ghost" onClick={onClose}>
          关闭
        </button>
      </header>

      <div className="ghd-detail-actions">
        <button
          type="button"
          className="ghd-btn ghd-btn-primary"
          onClick={() => openBrowserPane(hit.url)}
        >
          内置浏览器打开
        </button>
        <button
          type="button"
          className="ghd-btn"
          onClick={() => void copyText(hit.installRef, hit.installRef)}
        >
          复制引用
        </button>
        {skillPaths.length > 0 ? (
          <button
            type="button"
            className="ghd-btn ghd-btn-ok"
            disabled={busyAction !== ''}
            onClick={() => void installSkillNow()}
          >
            {busyAction === 'skill' ? '安装中…' : '一键安装 Skill'}
          </button>
        ) : null}
        {mcpSuggestions.slice(0, 1).map((s) => (
          <button
            key={s.label}
            type="button"
            className="ghd-btn ghd-btn-ok"
            disabled={busyAction !== ''}
            onClick={() => void addMcpServer(s)}
          >
            {busyAction.startsWith('mcp:') ? '添加中…' : '一键添加 MCP'}
          </button>
        ))}
      </div>

      {skillPaths.length > 1 ? (
        <div className="ghd-subdir-row">
          <label className="ghd-subdir-label" htmlFor="ghd-skill-subdir">
            选择 Skill 目录（共 {skillPaths.length} 个）：
          </label>
          <select
            id="ghd-skill-subdir"
            className="ghd-select"
            value={selectedSubdir}
            onChange={(e) => setSelectedSubdir(e.target.value)}
          >
            {skillPaths.map((p) => {
              const sub = subdirOf(p)
              return (
                <option key={p} value={sub}>
                  {sub || '(仓库根目录)'}
                </option>
              )
            })}
          </select>
        </div>
      ) : null}

      {actionNote ? <p className="ghd-action-ok">{actionNote}</p> : null}
      {actionError ? <p className="ghd-action-err">{actionError}</p> : null}

      {loading ? (
        <p className="ghd-detail-loading">正在读取 README、目录结构与安装配置…</p>
      ) : error ? (
        <p className="ghd-action-err">{error}</p>
      ) : detail ? (
        <div className="ghd-detail-body">
          {detail.mcpConfigs.length > 0 ? (
            <div className="ghd-detail-block">
              <div className="ghd-detail-label">检测到的 MCP 启动方式</div>
              <div className="ghd-code-list">
                {detail.mcpConfigs.map((cfg, idx) => {
                  const cmd = [cfg.command, ...(cfg.args ?? [])].filter(Boolean).join(' ')
                  return (
                    <div key={`${cfg.file}-${idx}`} className="ghd-code-row">
                      <code>{cmd || cfg.packageName || cfg.file}</code>
                      {cmd ? (
                        <button
                          type="button"
                          className="ghd-btn ghd-btn-xs"
                          onClick={() => void copyText(cmd, '启动命令')}
                        >
                          复制
                        </button>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            </div>
          ) : null}

          {detail.pluginFiles.length > 0 ? (
            <div className="ghd-detail-block">
              <div className="ghd-detail-label">检测到的插件文件</div>
              <div className="ghd-chip-row">
                {detail.pluginFiles.map((f) => (
                  <span key={f} className="ghd-chip">
                    {f}
                  </span>
                ))}
              </div>
            </div>
          ) : null}

          {detail.readmeExcerpt ? (
            <div className="ghd-detail-block">
              <div className="ghd-detail-label">README 摘要</div>
              <pre className="ghd-readme">{detail.readmeExcerpt}</pre>
            </div>
          ) : (
            <p className="ghd-detail-muted">该仓库未提供可读取的 README.md。</p>
          )}
        </div>
      ) : null}
    </section>
  )
}
