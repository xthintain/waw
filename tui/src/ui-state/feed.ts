import type { StreamBlock } from './model.js'

/**
 * Stub feed — the ONLY in-repo data source right now. The real service feed is
 * deferred ("与 service 连接时再去设计接口"), so the frontend renders from this
 * static demo session. Swap this for the service stream when the contract lands.
 */
export function demoBlocks(): StreamBlock[] {
  return [
    { kind: 'user', text: '部署当前服务' },
    { kind: 'open', label: 'agent' },
    { kind: 'thinking', text: '先确认进程数与健康端点，再灰度重启三台网关。' },
    { kind: 'tool', name: 'shell::ls', status: 'run', duration: '2s', note: '列出工作区根目录' },
    {
      kind: 'tool',
      name: 'shell::ls',
      status: 'done',
      duration: '420ms',
      note: '列目录',
      output: 'docs/ services/ web/ tui/ packages/ infra/',
    },
    { kind: 'text', text: '配置三台网关，逐台滚动，等待健康检查通过后切流。' },
    { kind: 'close' },
    { kind: 'meta', text: '⋯ 9 lines · 2 tools · ctrl+e expand' },
  ]
}
