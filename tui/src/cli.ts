// TUI 入口：副作用 import 必须在第一位（@waw/logger 在模块体读 env）。
// 全屏形态：render({ alternateScreen: true }) + alternate scroll（DECSET 1007）——
// alt-screen 下滚轮转 ↑/↓ 方向键，**不占用鼠标**（终端原生拖选/复制直接可用）；
// 退出/崩溃统一恢复终端（alt-screen 的进出由 Ink teardown 负责，崩溃路径兜底再写一次）。
import './logging/setup.js'
import { createElement } from 'react'
import { render } from 'ink'
import { App } from './ui/app.js'
import { controller } from './runtime.js'
import { layerLogger } from './logging/index.js'
import { useChatStore } from './state/chat-store.js'

const log = layerLogger('cli', 'sys', 'basic')

/** alt-screen 滚轮 → 方向键（不占用鼠标；旧 SGR 方案会吃掉终端拖选，已弃用） */
const ENABLE_ALT_SCROLL = '\x1b[?1007h'
const DISABLE_ALT_SCROLL = '\x1b[?1007l'

/** 终端恢复（幂等）：显形光标 + 退出 alt-screen + 关闭 alternate scroll */
function restoreTerminal(): void {
  process.stdout.write(`\x1b[?25h\x1b[?1049l${DISABLE_ALT_SCROLL}`)
}

/** 兜底崩溃：结构化日志 + 终端/界面呈现错误 + 恢复终端后退出（不裸退丢信息）。 */
function fatal(event: string, detail: string): void {
  log.error({ event, err: detail }, 'cli fatal')
  try {
    useChatStore.getState().pushSystem(`fatal: ${detail}`, 'error')
  } catch {
    // store 可能未初始化/不健康——忽略，改用 stderr 兜底呈现
  }
  process.stderr.write(`\nweb-agent TUI: ${event} — ${detail}\n`)
  restoreTerminal()
  process.exit(1)
}

process.on('uncaughtException', (err: Error) => {
  fatal('uncaught exception', err instanceof Error ? (err.stack ?? err.message) : String(err))
})

process.on('unhandledRejection', (reason: unknown) => {
  fatal('unhandled rejection', String(reason))
})

function main(): void {
  if (!process.stdout.isTTY) {
    process.stderr.write(
      'web-agent TUI requires an interactive terminal (stdout is not a TTY; do not run through pipes/redirection)\n',
    )
    process.exit(1)
  }
  process.stdout.write(ENABLE_ALT_SCROLL)
  const instance = render(createElement(App), {
    alternateScreen: true,
    exitOnCtrlC: false,
    patchConsole: false,
  })
  instance
    .waitUntilExit()
    .then(() => {
      // 退出即中断（用户确认）：运行中 run 先发 interrupt 再关连接
      restoreTerminal()
      controller.shutdown()
      process.exit(0)
    })
    .catch((err: unknown) => {
      log.error({ event: 'cli.fatal', err: String(err) }, 'render failed')
      restoreTerminal()
      process.exit(1)
    })
}

main()
