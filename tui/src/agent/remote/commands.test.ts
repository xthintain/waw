import { describe, expect, it } from 'vitest'
import {
  gitApplyCommand,
  mkdirCommand,
  moveCommand,
  patchFilePath,
  quoteRemote,
  removeCommand,
  removeFileCommand,
} from './commands.js'

/**
 * The POSIX strings are the ones this module emitted before Windows support;
 * the Windows strings are what the worker's PowerShell shell runs. Both keep
 * canonical forward-slash paths.
 */
describe('remote commands', () => {
  it('creates directories in the remote shell spelling', () => {
    expect(mkdirCommand('posix', '/data/ws/src')).toBe(`mkdir -p -- '/data/ws/src'`)
    expect(mkdirCommand('windows', 'C:/Users/qthin/ws/src')).toBe(
      `[IO.Directory]::CreateDirectory('C:/Users/qthin/ws/src') | Out-Null`,
    )
  })

  it('removes files and trees', () => {
    expect(removeCommand('posix', '/data/ws/a', false)).toBe(`rm -f -- '/data/ws/a'`)
    expect(removeCommand('posix', '/data/ws/a', true)).toBe(`rm -rf -- '/data/ws/a'`)
    expect(removeFileCommand('posix', '/data/ws/a')).toBe(`rm -f -- '/data/ws/a'`)
    expect(removeCommand('windows', 'C:/ws/a', false)).toBe(
      `Remove-Item -LiteralPath 'C:/ws/a' -Force`,
    )
    expect(removeCommand('windows', 'C:/ws/a', true)).toBe(
      `Remove-Item -LiteralPath 'C:/ws/a' -Force -Recurse`,
    )
    expect(removeFileCommand('windows', 'C:/ws/a')).toBe(
      `Remove-Item -LiteralPath 'C:/ws/a' -Force`,
    )
  })

  it('moves paths', () => {
    expect(moveCommand('posix', '/data/ws/a', '/data/ws/b')).toBe(`mv -- '/data/ws/a' '/data/ws/b'`)
    expect(moveCommand('windows', 'C:/ws/a', 'C:/ws/b')).toBe(
      `Move-Item -LiteralPath 'C:/ws/a' -Destination 'C:/ws/b' -Force`,
    )
  })

  it('quotes a patch apply per shell, keeping the historical POSIX spacing', () => {
    expect(gitApplyCommand('posix', '/data/ws', '/data/ws/p.patch')).toBe(
      `git -C '/data/ws' apply --whitespace=nowarn  '/data/ws/p.patch'`,
    )
    expect(gitApplyCommand('posix', '/data/ws', '/data/ws/p.patch', ['-p0'])).toBe(
      `git -C '/data/ws' apply --whitespace=nowarn -p0 '/data/ws/p.patch'`,
    )
    expect(gitApplyCommand('windows', 'C:/ws', 'C:/ws/p.patch')).toBe(
      `git -C 'C:/ws' apply --whitespace=nowarn  'C:/ws/p.patch'`,
    )
  })

  it('places the scratch patch beside the workspace root, drive roots included', () => {
    expect(patchFilePath('/data/ws', 'abcd1234')).toBe('/data/ws/.waw-remote-patch-abcd1234.patch')
    expect(patchFilePath('C:/Users/qthin/ws', 'abcd1234')).toBe(
      'C:/Users/qthin/ws/.waw-remote-patch-abcd1234.patch',
    )
    expect(patchFilePath('C:/', 'abcd1234')).toBe('C:/.waw-remote-patch-abcd1234.patch')
  })

  it('doubles single quotes for PowerShell and closes them for POSIX', () => {
    expect(quoteRemote('windows', "C:/it's")).toBe(`'C:/it''s'`)
    expect(quoteRemote('posix', "/data/it's")).toBe(`'/data/it'\\''s'`)
  })
})
