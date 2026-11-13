import { useMemo } from 'react'
import type { ToolCard } from '../../types'
import { buildToolResultView, failureNextStep, failureReason } from '../../lib/tool-result-view'
import { DiagnosticsResult } from './DiagnosticsResult'
import { FileListResult } from './FileListResult'
import { InstallResult } from './InstallResult'
import { MemoryGraphResult } from './MemoryGraphResult'
import { ResultFailure } from './ResultFailure'
import { SearchResults } from './SearchResults'
import { ShellResult } from './ShellResult'

/**
 * 工具卡里「结果」区域的唯一入口（Phase 1/C2）。
 *
 * 三种卡形态共用：`variant` 只决定**兜底**排版的类名（beats 用 `.b-out`，
 * web/line 用 `.tool-pre`），结构化视图本身不随形态变化——切换样式不该换掉
 * 用户读到的事实。
 *
 * 形状不匹配（长输出被截断、旧宿主返回纯文本）时退回原文，绝不在卡片上
 * 显示半个解析结果。
 */
export function ToolResultView({ tool, variant }: { tool: ToolCard; variant: 'beats' | 'plain' }) {
  // Parsing the result is the only work here; the tool card re-renders on
  // unrelated store ticks (task updates), so key the parse on its input.
  const view = useMemo(() => buildToolResultView(tool), [tool.name, tool.status, tool.result])

  switch (view.kind) {
    case 'shell':
      return <ShellResult view={view.view} />
    case 'search':
      return <SearchResults view={view.view} />
    case 'diagnostics':
      return <DiagnosticsResult view={view.view} />
    case 'install':
      return <InstallResult view={view.view} />
    case 'file-list':
      return <FileListResult view={view.view} />
    case 'memory-graph':
      return <MemoryGraphResult view={view.view} />
    case 'raw':
      if (!view.text.trim()) {
        return (
          <p className="tv-empty">
            {view.failed
              ? '工具失败但没有返回内容。'
              : '工具没有返回内容（可能只是一次状态更新）。'}
          </p>
        )
      }
      if (view.failed) {
        return (
          <div className="tv tv-raw-fail">
            <ResultFailure reason={failureReason(view.text)} next={failureNextStep(tool.name)} />
            <details className="tv-raw">
              <summary>原始输出</summary>
              <pre className="tv-pre">{view.text}</pre>
            </details>
          </div>
        )
      }
      return variant === 'beats' ? (
        <pre className="b-out">{view.text}</pre>
      ) : (
        <pre className="tool-pre">{view.text}</pre>
      )
  }
}
