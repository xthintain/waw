#!/usr/bin/env node
/**
 * SemVer release helper: conventional commits → version, one source of truth.
 *
 * The version is read from the latest `vX.Y.Z` git tag (falling back to the
 * root package.json for the first release). Bump rules are SemVer 2.0.0 applied
 * to the Conventional Commits this repo already enforces:
 *
 *   BREAKING CHANGE (`type!:`, footer) → MAJOR
 *   feat                              → MINOR
 *   fix                               → PATCH
 *   anything else                     → no bump
 *
 * Every product manifest is written together — a desktop build that says 0.2.0
 * while the host bundle says 0.1.0 is the bug this exists to prevent.
 *
 * Usage:
 *   node scripts/version.mjs show           current version, last tag, commits
 *   node scripts/version.mjs next           the version a bump would produce
 *   node scripts/version.mjs bump           write the next version to all manifests
 *   node scripts/version.mjs tag            tag the current version as vX.Y.Z
 *   node scripts/version.mjs release        bump + tag (refuses a dirty tree)
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** Every manifest that carries the product version. */
const MANIFESTS = [
  'package.json',
  'web/package.json',
  'tui/package.json',
  'services/gateway/package.json',
  'services/agent-service/package.json',
  'services/auth-service/package.json',
  'packages/shared-types/package.json',
  'packages/llm-compat/package.json',
  'packages/plan-core/package.json',
  'packages/dev-runtime/package.json',
  'packages/logger/package.json',
  'desktop/agent-desktop/package.json',
  'desktop/agent-desktop/src-tauri/tauri.conf.json',
]

const CARGO_TOML = 'desktop/agent-desktop/src-tauri/Cargo.toml'
const CARGO_LOCK = 'desktop/agent-desktop/src-tauri/Cargo.lock'

function git(args, cwd = ROOT) {
  // `git describe` exits non-zero (and prints to stderr) when no tag exists;
  // that is the first-release path, not an error worth showing.
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim()
}

function readJson(rel) {
  return JSON.parse(readFileSync(join(ROOT, rel), 'utf8'))
}

function baseVersion() {
  try {
    return git(['describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*']).replace(/^v/, '')
  } catch {
    return readJson('package.json').version
  }
}

function commitsSinceLastTag() {
  let tag = null
  try {
    tag = git(['describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*'])
  } catch {
    // no tag yet: the first release covers every commit reachable from HEAD
  }
  const range = tag ? `${tag}..HEAD` : 'HEAD'
  const raw = git(['log', range, '--format=%s%x00%b%x01'])
  return raw
    .split('\x01')
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk) => {
      const [subject = '', body = ''] = chunk.split('\x00')
      return { subject: subject.trim(), body }
    })
}

function classify(commits) {
  const breaking = commits.filter(
    (c) => /^[a-z]+(\(.+\))?!:/i.test(c.subject) || /BREAKING[ -]CHANGE:/i.test(c.body),
  )
  const features = commits.filter((c) => /^feat(\(.+\))?:/i.test(c.subject))
  const fixes = commits.filter((c) => /^fix(\(.+\))?:/i.test(c.subject))
  return { breaking, features, fixes }
}

function bump(current, kinds) {
  const [major, minor, patch] = current.split('.').map((n) => Number.parseInt(n, 10))
  if (![major, minor, patch].every(Number.isFinite)) {
    throw new Error(`not a SemVer version: ${current}`)
  }
  if (kinds.breaking.length > 0) return `${major + 1}.0.0`
  if (kinds.features.length > 0) return `${major}.${minor + 1}.0`
  if (kinds.fixes.length > 0) return `${major}.${minor}.${patch + 1}`
  return null
}

function writeVersion(version) {
  const changed = []
  for (const rel of MANIFESTS) {
    const path = join(ROOT, rel)
    const text = readFileSync(path, 'utf8')
    const next = text.replace(/("version"\s*:\s*")[^"]+(")/, `$1${version}$2`)
    if (next === text) continue
    writeFileSync(path, next)
    changed.push(rel)
  }

  const cargoPath = join(ROOT, CARGO_TOML)
  const cargo = readFileSync(cargoPath, 'utf8')
  const cargoNext = cargo.replace(/^version\s*=\s*"[^"]+"/m, `version = "${version}"`)
  if (cargoNext !== cargo) {
    writeFileSync(cargoPath, cargoNext)
    changed.push(CARGO_TOML)
  }

  // Cargo rewrites the lockfile on the next build; doing it here keeps the
  // release commit self-consistent.
  try {
    const lockPath = join(ROOT, CARGO_LOCK)
    const lock = readFileSync(lockPath, 'utf8')
    const lockNext = lock.replace(
      /(\[\[package\]\]\nname = "agent-desktop"\nversion = ")[^"]+(")/,
      `$1${version}$2`,
    )
    if (lockNext !== lock) {
      writeFileSync(lockPath, lockNext)
      changed.push(CARGO_LOCK)
    }
  } catch {
    // no lockfile yet (fresh checkout before the first build)
  }
  return changed
}

function requireCleanTree() {
  const dirty = git(['status', '--porcelain'])
  if (dirty) throw new Error('working tree is dirty; release from a clean tree')
}

function tagCurrent() {
  const version = readJson('desktop/agent-desktop/package.json').version
  const name = `v${version}`
  try {
    git(['rev-parse', '--verify', `refs/tags/${name}`])
    throw new Error(`tag ${name} already exists`)
  } catch (err) {
    if (!String(err.message ?? err).includes('Needed a single revision')) throw err
  }
  git(['tag', '-a', name, '-m', `WAW ${version}`])
  return name
}

const command = process.argv[2] || 'show'
const current = baseVersion()
const commits = commitsSinceLastTag()
const kinds = classify(commits)
const next = bump(current, kinds)

if (command === 'show') {
  console.log(`current: ${current}`)
  console.log(`commits since release: ${commits.length}`)
  console.log(
    `  breaking ${kinds.breaking.length} · feat ${kinds.features.length} · fix ${kinds.fixes.length}`,
  )
  console.log(`next: ${next ?? 'no release (no feat/fix/breaking commits)'}`)
} else if (command === 'next') {
  console.log(next ?? '')
  if (!next) process.exitCode = 1
} else if (command === 'bump') {
  if (!next) {
    console.error('no release-worthy commits since the last tag')
    process.exit(1)
  }
  const changed = writeVersion(next)
  console.log(`bumped ${current} → ${next} (${changed.length} files)`)
  for (const rel of changed) console.log(`  ${rel}`)
} else if (command === 'tag') {
  requireCleanTree()
  console.log(`tagged ${tagCurrent()}`)
} else if (command === 'release') {
  requireCleanTree()
  if (!next) {
    console.error('no release-worthy commits since the last tag')
    process.exit(1)
  }
  const changed = writeVersion(next)
  console.log(`bumped ${current} → ${next} (${changed.length} files)`)
  console.log(`tagged ${tagCurrent()}`)
  console.log('commit the manifest changes, then push the branch and the tag')
} else {
  console.error(`unknown command: ${command}`)
  process.exit(2)
}
