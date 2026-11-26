import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  embeddedPostgresOptions,
  isUtf8ServerEncoding,
  pgInitdbFlags,
  recreateClusterCommand,
} from '../src/postgres.js'

const baseInput = {
  databaseDir: '/tmp/pg',
  user: 'u',
  password: 'p',
  port: 15432,
  onError: () => undefined,
}

describe('pgInitdbFlags', () => {
  it('forces UTF8 on every platform', () => {
    for (const platform of ['win32', 'linux', 'darwin'] as const) {
      assert.ok(pgInitdbFlags(platform).includes('--encoding=UTF8'), platform)
    }
  })

  it('pins --locale=C on Windows so clusters are not WIN1252', () => {
    assert.deepEqual(pgInitdbFlags('win32'), ['--encoding=UTF8', '--locale=C'])
  })

  it('keeps the environment locale on Linux/macOS (datcollate unchanged)', () => {
    assert.deepEqual(pgInitdbFlags('linux'), ['--encoding=UTF8'])
    assert.deepEqual(pgInitdbFlags('darwin'), ['--encoding=UTF8'])
    assert.ok(!pgInitdbFlags('linux').includes('--locale=C'))
  })
})

describe('embeddedPostgresOptions', () => {
  it('passes the platform-specific initdb flags', () => {
    const win = embeddedPostgresOptions({ ...baseInput, platform: 'win32' })
    assert.deepEqual(win.initdbFlags, ['--encoding=UTF8', '--locale=C'])

    const linux = embeddedPostgresOptions({ ...baseInput, platform: 'linux' })
    assert.deepEqual(linux.initdbFlags, ['--encoding=UTF8'])
  })
})

describe('isUtf8ServerEncoding', () => {
  it('accepts UTF8 and rejects other encodings', () => {
    assert.equal(isUtf8ServerEncoding('UTF8'), true)
    assert.equal(isUtf8ServerEncoding(' utf8 '), true)
    assert.equal(isUtf8ServerEncoding('WIN1252'), false)
    assert.equal(isUtf8ServerEncoding(undefined), false)
  })
})

describe('recreateClusterCommand', () => {
  it('uses PowerShell Remove-Item on Windows (rm -rf is invalid there)', () => {
    const cmd = recreateClusterCommand('C:\\waw\\.waw\\pg', 'win32')
    assert.match(cmd, /Remove-Item -Recurse -Force "C:\\waw\\\.waw\\pg"/)
    assert.doesNotMatch(cmd, /rm -rf/)
  })

  it('keeps rm -rf on POSIX', () => {
    const cmd = recreateClusterCommand('/srv/waw/.waw/pg', 'linux')
    assert.match(cmd, /rm -rf "\/srv\/waw\/\.waw\/pg"/)
    assert.doesNotMatch(cmd, /Remove-Item/)
  })
})
