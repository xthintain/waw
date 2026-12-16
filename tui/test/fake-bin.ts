// Fake CLI shims shared by the cross-language parity tests.
//
// POSIX keeps a plain extensionless `#!/bin/sh` executable. Windows must never
// hand PowerShell an extensionless path: `& '<path>'` goes through ShellExecute
// and opens the "Pick an app" (OpenWith) dialog. Instead the behavior lives in
// a Node `.mjs` script; a `.cmd` launcher covers cmd.exe / explicit-path use,
// and a `.ps1` launcher sits beside it because PowerShell command discovery
// prefers `.ps1` and executes it in-process (argv with cmd metacharacters such
// as `|` then survive, which `.cmd`'s `%*` would split).
import { chmodSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface FakeBinSpec {
  /** POSIX shell script body (a shebang is added when absent). */
  sh: string
  /** Node script body run as `<name>.mjs` on Windows. */
  node: string
}

function winStem(name: string): string {
  const stem = name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  return stem || 'fake-bin'
}

/**
 * Write a fake executable into `dir`.
 *
 * Returns the path to use when the fake is passed explicitly (e.g.
 * `CODEMAP_BIN`). When it is resolved by bare name through `PATH`, Windows
 * picks the `.ps1` under PowerShell and the `.cmd` under cmd.exe; both run the
 * same `.mjs`.
 */
export function writeFakeBin(dir: string, name: string, spec: FakeBinSpec): string {
  if (process.platform !== 'win32') {
    const path = join(dir, name)
    const script = spec.sh.startsWith('#!') ? spec.sh : `#!/bin/sh\n${spec.sh}`
    writeFileSync(path, script, 'utf8')
    chmodSync(path, 0o755)
    return path
  }
  const stem = winStem(name)
  writeFileSync(join(dir, `${stem}.mjs`), spec.node, 'utf8')
  const nodePath = process.execPath.replace(/%/g, '%%')
  const cmdPath = join(dir, `${stem}.cmd`)
  writeFileSync(cmdPath, `@echo off\r\n"${nodePath}" "%~dp0${stem}.mjs" %*\r\n`, 'utf8')
  const quotedNode = nodePath.replace(/'/g, "''")
  writeFileSync(
    join(dir, `${stem}.ps1`),
    `& '${quotedNode}' (Join-Path $PSScriptRoot '${stem}.mjs') @args\nexit $LASTEXITCODE\n`,
    'utf8',
  )
  return cmdPath
}
