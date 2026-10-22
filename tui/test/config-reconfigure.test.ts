/**
 * `/config`'s engine: one call that changes what happens next, and says which parts
 * of "next" it means.
 *
 * The split is the honest part. A shell or a body-leading change is in force for the
 * very next tool call / frame; a provider or context-budget change can only land on
 * the next run, because the kernel holds them and rebuilding it would recreate the
 * plugin hub — orphaning every plugin child process the session had started. A panel
 * that cannot say which is which will be read as broken by whoever changes a model
 * and sees no difference until the turn after.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { kernelFeed } from '../src/feed/feed.js'
import { STREAM_LEADING } from '../src/stream/leading.js'
import { theme } from '../src/theme.js'
import { saveConfig } from '../src/config/index.js'

function configDir(extra: Record<string, unknown> = {}): string {
  const root = join(process.cwd(), 'node_modules', '.waw-config-test')
  mkdirSync(root, { recursive: true })
  const dir = mkdtempSync(join(root, 'cfg-'))
  writeFileSync(
    join(dir, 'config.json'),
    JSON.stringify({
      llm: { model: 'stub', wireFormat: 'openai_chat', contextTokens: 128_000 },
      ...extra,
    }),
  )
  return dir
}

/** A config dir whose llm block is a provider CATALOGUE (the panel's shape). */
function configDirWith(providers: Record<string, unknown>[]): string {
  const root = join(process.cwd(), 'node_modules', '.waw-config-test')
  mkdirSync(root, { recursive: true })
  const dir = mkdtempSync(join(root, 'cfg-'))
  writeFileSync(
    join(dir, 'config.json'),
    JSON.stringify({
      llm: { active: providers[0]?.id ?? '', providers },
      stub: true,
    }),
  )
  return dir
}

describe('reconfigure applies what it can, now', () => {
  it('sets the shell in the environment, which runShell reads per call', () => {
    process.env.TUI_CONFIG_DIR = configDir()
    const feed = kernelFeed()
    const before = process.env.WAW_SHELL_EXECUTABLE
    const res = feed.reconfigure?.({ shell: 'bash' })
    expect(process.env.WAW_SHELL_EXECUTABLE).toBe('bash')
    expect(res?.applied).toContain('shell')
    // Leave the process as we found it: other tests spawn shells.
    if (before === undefined) delete process.env.WAW_SHELL_EXECUTABLE
    else process.env.WAW_SHELL_EXECUTABLE = before
    feed.cancel()
  })

  it('changes the body leading for the next frame', () => {
    process.env.TUI_CONFIG_DIR = configDir()
    const feed = kernelFeed()
    const before = STREAM_LEADING
    expect(feed.reconfigure?.({ leading: 2 })?.applied).toContain('leading')
    expect(STREAM_LEADING).toBe(2)
    feed.reconfigure?.({ leading: before })
    expect(STREAM_LEADING).toBe(before)
    feed.cancel()
  })

  it('restyles, but ignores a colour Ink could not parse', () => {
    process.env.TUI_CONFIG_DIR = configDir()
    const feed = kernelFeed()
    const before = theme.accent
    expect(feed.reconfigure?.({ theme: { accent: '#FF00AA' } })?.applied).toContain('theme')
    expect(theme.accent).toBe('#FF00AA')
    // A bad value must be refused here rather than thrown by Ink mid-frame.
    expect(feed.reconfigure?.({ theme: { accent: 'red' } })?.applied).not.toContain('theme')
    expect(theme.accent).toBe('#FF00AA')
    feed.reconfigure?.({ theme: { accent: before } })
    feed.cancel()
  })
})

describe('reconfigure says what waits for the next run', () => {
  it('reports a provider switch as a next-run change, naming which one', () => {
    // The panel CHOOSES from the catalogue; it does not edit a provider's fields.
    process.env.TUI_CONFIG_DIR = configDirWith([
      { id: 'local', baseUrl: 'http://127.0.0.1:8000/v1', wireFormat: 'openai_chat', model: 'm1' },
      {
        id: 'remote',
        baseUrl: 'https://api.deepseek.com/v1',
        wireFormat: 'openai_chat',
        model: 'm2',
      },
    ])
    const feed = kernelFeed()
    const res = feed.reconfigure?.({ provider: 'remote' })
    expect(res?.nextRun).toContain('provider (remote)')
    expect(res?.applied).not.toContain('provider (remote)')
    feed.cancel()
  })

  it('refuses a provider that is not in the catalogue, instead of reporting a switch', () => {
    // A switch to an id nobody has is not a switch, and saying otherwise is the panel
    // claiming something it did not do.
    process.env.TUI_CONFIG_DIR = configDirWith([
      { id: 'local', baseUrl: 'http://127.0.0.1:8000/v1', wireFormat: 'openai_chat' },
    ])
    const feed = kernelFeed()
    const res = feed.reconfigure?.({ provider: 'nope' })
    expect(res?.nextRun).toEqual([])
    expect(res?.saveError).toMatch(/unknown provider/)
    feed.cancel()
  })

  it('reports the context budget and the compaction policy the same way', () => {
    process.env.TUI_CONFIG_DIR = configDir()
    const feed = kernelFeed()
    const res = feed.reconfigure?.({ contextTokens: 8_000, autoCompact: false })
    expect(res?.nextRun).toEqual(expect.arrayContaining(['context budget', 'compaction']))
    feed.cancel()
  })
})

describe('reconfigure can keep the change', () => {
  it('writes only the section it was given, leaving the rest of the file alone', () => {
    const dir = configDir({ somethingElse: { keep: 'me' } })
    const res = saveConfig(dir, { llm: { model: 'kept-model' } })
    expect(res.ok).toBe(true)
    const written = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) as {
      llm: { model: string; wireFormat: string }
      somethingElse: { keep: string }
    }
    // The file is the user's: a field this code does not know about survives, and so
    // does every sibling key of the one being changed.
    expect(written.llm.model).toBe('kept-model')
    expect(written.llm.wireFormat).toBe('openai_chat')
    expect(written.somethingElse.keep).toBe('me')
  })

  it('reports a save failure instead of swallowing it', () => {
    // A config dir that cannot be written (a file where a directory should be).
    const root = join(process.cwd(), 'node_modules', '.waw-config-test')
    const file = join(root, 'not-a-dir')
    writeFileSync(file, 'x')
    const res = saveConfig(file, { llm: { model: 'x' } })
    expect(res.ok).toBe(false)
    expect(res.ok === false ? res.reason : '').toMatch(/ENOTDIR|EEXIST|ENOENT/i)
  })
})

describe('the panel shows what is IN FORCE, not a default', () => {
  it('reports the compaction policy the kernel will actually use', () => {
    // The failure this prevents: a session that switched auto-compact off still seeing
    // "on", i.e. the panel claiming a setting the session is not using.
    process.env.TUI_CONFIG_DIR = configDir()
    const feed = kernelFeed()
    const before = feed.panelSettings?.()
    expect(before?.autoCompact).toBe('on')
    feed.reconfigure?.({ autoCompact: false, compactThreshold: 0.7 })
    const after = feed.panelSettings?.()
    expect(after?.autoCompact).toBe('off')
    expect(after?.threshold).toBe('70%')
    feed.cancel()
  })

  it('reports the leading once it has been changed', () => {
    process.env.TUI_CONFIG_DIR = configDir()
    const feed = kernelFeed()
    const before = STREAM_LEADING
    feed.reconfigure?.({ leading: 2 })
    expect(feed.panelSettings?.().leading).toBe('2')
    feed.reconfigure?.({ leading: before })
    feed.cancel()
  })
})
