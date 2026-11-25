#!/usr/bin/env node
/**
 * Run `pnpm` from the packaging scripts.
 *
 * Windows installs `pnpm` as a `.cmd` shim, and Node refuses to start a
 * `.cmd`/`.bat` file without a shell (the CVE-2024-27980 fix; `execFileSync`
 * fails with EINVAL). Naming `pnpm.cmd` is therefore not enough — it has to go
 * through `cmd.exe /d /s /c`. A real `pnpm.exe` (standalone install, or an
 * explicit `PNPM` override) is executed directly.
 */
import { execFileSync } from 'node:child_process'

const WIN = process.platform === 'win32'

/** The pnpm binary for this platform: `PNPM` overrides the default shim name. */
export function pnpmBinary() {
  return process.env.PNPM?.trim() || (WIN ? 'pnpm.cmd' : 'pnpm')
}

export function runPnpm(args, { cwd, stdio = 'inherit' } = {}) {
  const bin = pnpmBinary()
  const env = { ...process.env, CI: 'true' }
  if (WIN && /\.(cmd|bat)$/i.test(bin)) {
    return execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', bin, ...args], {
      cwd,
      stdio,
      env,
    })
  }
  return execFileSync(bin, args, { cwd, stdio, env })
}
