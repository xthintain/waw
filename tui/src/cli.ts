// TUI 入口：副作用 import 必须在第一位（@waw/logger 在模块体读 env）。
import './logging/setup.js'
import { createElement } from 'react'
import { render } from 'ink'
import { App } from './ui/app.js'
import { controller } from './runtime.js'
import { layerLogger } from './logging/index.js'

const log = layerLogger('cli', 'sys', 'basic')

process.on('uncaughtException', (err: Error) => {
  log.error({ event: 'cli.uncaught', err: err.message, stack: err.stack }, 'uncaught exception')
  process.exit(1)
})

process.on('unhandledRejection', (reason: unknown) => {
  log.error({ event: 'cli.unhandledRejection', err: String(reason) }, 'unhandled rejection')
  process.exit(1)
})

function main(): void {
  if (!process.stdout.isTTY) {
    process.stderr.write(
      'web-agent TUI 需要交互式终端（当前 stdout 非 TTY；请勿在管道/重定向下运行）\n',
    )
    process.exit(1)
  }
  const instance = render(createElement(App), {
    exitOnCtrlC: false,
    patchConsole: false,
  })
  instance
    .waitUntilExit()
    .then(() => {
      // 退出即中断（用户确认）：运行中 run 先发 interrupt 再关连接
      controller.shutdown()
      process.exit(0)
    })
    .catch((err: unknown) => {
      log.error({ event: 'cli.fatal', err: String(err) }, 'render failed')
      process.exit(1)
    })
}

main()
