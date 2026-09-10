#!/usr/bin/env node
// pdb-pty-runone.mjs — 一次性运行：spawn 并收集全部输出后退出（dry-run 数据流用）。
import { spawn as ptySpawn } from 'node-pty'
const [program, ...args] = process.argv.slice(2)
const pty = ptySpawn(program, args, { cols: 80, rows: 24 })
let out = ''
pty.onData((d) => {
  out += d
  process.stdout.write(d)
})
pty.onExit(({ exitCode }) => process.exit(exitCode ?? 0))
