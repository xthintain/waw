// Q72 前端可观测：错误边界捕获渲染期未捕获异常，落日志 + 上报后端，避免"白屏/卡死却无任何线索"。
import { Component, type ErrorInfo, type ReactNode } from 'react'
import { createLogger, getLogContext } from './logger'

const log = createLogger('ErrorBoundary')

interface Props {
  children: ReactNode
}

interface State {
  error: Error | null
}

export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    // 带当前上下文（用户/请求/会话）一起上报，便于跨边界定位
    log.error('未捕获渲染异常', {
      err: error.message,
      stack: error.stack,
      componentStack: info.componentStack,
      ...getLogContext(),
    })
  }

  override render(): ReactNode {
    if (this.state.error) {
      return (
        <div className="flex h-screen items-center justify-center bg-gray-50 p-4">
          <div className="w-96 space-y-3 rounded-lg border bg-white p-6 shadow-sm">
            <h1 className="text-lg font-semibold text-red-600">页面出错了</h1>
            <p className="text-sm text-gray-700">{this.state.error.message}</p>
            <p className="text-xs text-gray-400">详细信息已记录到日志（module=ErrorBoundary）。</p>
            <button
              onClick={() => location.reload()}
              className="rounded bg-gray-900 px-3 py-1 text-sm text-white"
            >
              刷新重试
            </button>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}
