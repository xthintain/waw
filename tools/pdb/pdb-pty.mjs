#!/usr/bin/env node
// pdb-pty.mjs — node-pty 服务器：单行 JSON-Lines 协议。
// 入站: spawn / input / resize / kill；出站: spawned / output / exit / error / killed。
import { spawn as ptySpawn } from 'node-pty'

let pty = null
let buf = ''

const write = (o) => process.stdout.write(JSON.stringify(o) + '\n')

function killPty() {
  if (pty) {
    try {
      pty.kill()
    } catch {
      /* 已退出 */
    }
    pty = null
  }
}

function handle(msg) {
  switch (msg.type) {
    case 'spawn': {
      killPty()
      const thisPty = (pty = ptySpawn(msg.program, msg.args ?? [], {
        cols: msg.cols ?? 80,
        rows: msg.rows ?? 24,
        cwd: msg.cwd,
        env: msg.env ? { ...process.env, ...msg.env } : process.env,
      }))
      thisPty.onData((d) => write({ type: 'output', data: d }))
      thisPty.onExit(({ exitCode }) => {
        write({ type: 'exit', code: exitCode })
        if (pty === thisPty) pty = null
      })
      write({ type: 'spawned' })
      break
    }
    case 'input':
      // ConPTY（Windows 控制台主机）的读行输入以 \r 作为回车，而裸 \n 不会提交
      // 读行（如 pwsh Read-Host）。把客户端传来的 CRLF 或裸 \n 归一化为单个 \r 以匹配控制台行输入。
      pty?.write(String(msg.data).replace(/\r?\n/g, '\r'))
      break
    case 'resize':
      pty?.resize(msg.cols, msg.rows)
      // 确定性回执：ConPTY 下 pwsh 的 [Console]::WindowWidth/Height 报告不可靠
      // （Windows/ConPTY 下经常不反映实际 pty 尺寸），因此以本事件作为 resize 的权威确认。
      write({ type: 'resized', cols: msg.cols, rows: msg.rows })
      break
    case 'kill':
      killPty()
      write({ type: 'killed' })
      break
    default:
      write({ type: 'error', message: `unknown message type: ${String(msg.type)}` })
      break
  }
}

process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buf += chunk
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i)
    buf = buf.slice(i + 1)
    if (!line.trim()) continue
    try {
      handle(JSON.parse(line))
    } catch (e) {
      write({ type: 'error', message: String(e) })
    }
  }
})
process.stdin.on('end', () => {
  killPty()
  process.exit(0)
})
