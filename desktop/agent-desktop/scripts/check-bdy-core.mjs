#!/usr/bin/env node
// Refuse to package the desktop app when native/bdy-core has not been built.
//
// The TUI host (started by the shell with cwd `<repo>/tui`) spawns
// `<repo>/native/bdy-core/dist/bdy-core` at runtime. A missing binary is not
// fatal to the app — the sidebar timeline hides itself — but a build that ships
// without it would look broken to whoever installs it, so `tauri:build` fails
// here with the command that fixes it instead.
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../..')
const exe = process.platform === 'win32' ? 'bdy-core.exe' : 'bdy-core'
const expected = join(repo, 'native', 'bdy-core', 'dist', exe)
const override = process.env.BDY_CORE_BIN
const found = [override, expected].filter(Boolean).find((path) => existsSync(path))

if (found) {
  console.log(`bdy-core: ${found}`)
  process.exit(0)
}

const win = process.platform === 'win32'
console.error('缺少 bdy-core 可执行文件：打包后的应用将没有项目时间线。')
console.error(`先构建：${win ? 'pnpm build:bdy-core:win' : 'pnpm build:bdy-core'}`)
console.error(`期望路径：${expected}${override ? `（或 BDY_CORE_BIN=${override}）` : ''}`)
process.exit(1)
