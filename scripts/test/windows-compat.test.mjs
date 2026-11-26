// Regression tests for the Windows fixes in scripts/ and infra/.
// These run under `pnpm test`: @waw/dev-runtime's test script appends
// `node --test ../../scripts/test`, because scripts/ is not itself a workspace
// member. Manually: `node --test scripts/test`.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'
import { replaceCargoLockVersion, replaceCargoTomlVersion } from '../lib/version-manifests.mjs'
import { decodeRequestPath, resolveStaticFile } from '../win/static-path.mjs'

const ROOT = path.resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (...parts) => readFileSync(path.join(ROOT, ...parts), 'utf8')

describe('version manifest rewriting', () => {
  const lockLf =
    '[[package]]\nname = "agent-desktop"\nversion = "0.5.1"\n\n' +
    '[[package]]\nname = "serde"\nversion = "1.0.0"\n'

  it('rewrites the agent-desktop lock entry with LF endings', () => {
    const out = replaceCargoLockVersion(lockLf, '0.6.0')
    assert.match(out, /name = "agent-desktop"\nversion = "0\.6\.0"/)
    assert.match(out, /name = "serde"\nversion = "1\.0\.0"/)
  })

  it('rewrites the agent-desktop lock entry with CRLF endings', () => {
    const out = replaceCargoLockVersion(lockLf.replace(/\n/g, '\r\n'), '0.6.0')
    assert.match(out, /name = "agent-desktop"\r\nversion = "0\.6\.0"/)
    assert.match(out, /name = "serde"\r\nversion = "1\.0\.0"/)
  })

  it('rewrites Cargo.toml version regardless of line endings', () => {
    const toml = '[package]\r\nname = "agent-desktop"\r\nversion = "0.5.1"\r\n'
    assert.match(replaceCargoTomlVersion(toml, '0.6.0'), /version = "0\.6\.0"\r\n/)
  })
})

describe('waw-service static path', () => {
  it('rejects malformed percent-encoding with null (400 at the call site)', () => {
    assert.equal(decodeRequestPath('/%'), null)
    assert.equal(decodeRequestPath('/assets/%E0%A4%A'), null)
    assert.equal(decodeRequestPath('/assets/app.js'), '/assets/app.js')
  })

  it('keeps normal files inside webDist (posix)', () => {
    assert.equal(
      resolveStaticFile('/srv/web/dist', '/assets/app.js', path.posix),
      '/srv/web/dist/assets/app.js',
    )
  })

  it('blocks traversal and cross-drive paths (posix)', () => {
    assert.equal(resolveStaticFile('/srv/web/dist', '/../../etc/passwd', path.posix), null)
    assert.equal(resolveStaticFile('/srv/web/dist', '/assets/../..', path.posix), null)
  })

  it('blocks traversal, backslashes and drive prefixes (win32)', () => {
    const win = path.win32
    const root = 'C:\\waw\\web\\dist'
    assert.equal(resolveStaticFile(root, '/../secret', win), null)
    assert.equal(resolveStaticFile(root, '/..\\..\\secret', win), null)
    assert.equal(resolveStaticFile(root, '/C:/Windows/win.ini', win), null)
    assert.equal(
      resolveStaticFile(root, '/assets/app.js', win),
      win.join(root, 'assets', 'app.js'),
    )
  })

  it('rejects NUL bytes after decoding', () => {
    const pathname = decodeRequestPath('/a%00b')
    assert.equal(resolveStaticFile('/srv/web/dist', pathname, path.posix), null)
  })
})

describe('scripts/win/run-hidden.vbs', () => {
  const vbs = read('scripts', 'win', 'run-hidden.vbs')

  it('derives the repo root from its own location instead of hardcoding it', () => {
    assert.match(vbs, /WScript\.ScriptFullName/)
    assert.doesNotMatch(vbs, /D:\\gitRepo/)
    assert.doesNotMatch(vbs, /nvm4w/)
  })

  it('looks up node under Program Files / PATH and logs when missing', () => {
    assert.match(vbs, /%ProgramFiles%/)
    assert.match(vbs, /%PATH%/)
    assert.match(vbs, /run-hidden\.log/)
  })
})

describe('agent-service package scripts', () => {
  const pkg = JSON.parse(read('services', 'agent-service', 'package.json'))

  it('does not use inline POSIX env assignments (cmd.exe fails on them)', () => {
    assert.doesNotMatch(pkg.scripts.dev, /(^|\s)PORT=/)
    assert.doesNotMatch(pkg.scripts.start, /(^|\s)PORT=/)
  })
})

describe('systemd units', () => {
  const units = [
    'waw-postgres.service',
    'waw-auth-service.service',
    'waw-agent-service.service',
    'waw-gateway.service',
  ]

  it('do not hardcode the old projects checkout path', () => {
    for (const unit of units) {
      assert.doesNotMatch(read('infra', 'systemd', unit), /projects\/webui-agent-workspace/, unit)
    }
  })

  it('expose the repo-root anchor the deploy script derives the path from', () => {
    for (const unit of units) {
      // deploy-local-domain.sh rewrites the template's repo root by reading the
      // first `EnvironmentFile=-<root>/.env`; dropping it breaks relocation.
      assert.match(read('infra', 'systemd', unit), /^EnvironmentFile=-[^\n]*\/\.env$/m, unit)
    }
  })
})

describe('deploy-local-domain.sh', () => {
  const deploy = read('scripts', 'deploy-local-domain.sh')

  it('derives the repo root from the unit template instead of a stale constant', () => {
    // Regression: the template path moved projects/webui-agent-workspace ->
    // gitRepo/waw, but the script still replaced only the old constant, so the
    // sed matched nothing and any other checkout got broken units (CHDIR fail).
    assert.doesNotMatch(deploy, /UNIT_STALE_ROOT/)
    assert.doesNotMatch(deploy, /\/home\/[^/\s]+\/(?:gitRepo|projects)\//)
    assert.match(deploy, /EnvironmentFile=-/)
  })
})

describe('repository attributes', () => {
  it('ignores native .exe builds', () => {
    assert.match(read('.gitignore'), /^\*\.exe$/m)
  })

  it('keeps shell scripts LF on Windows checkouts', () => {
    const attrs = read('.gitattributes')
    assert.match(attrs, /^\*\.sh text eol=lf$/m)
    assert.match(attrs, /^\.husky\/\* text eol=lf$/m)
  })
})
