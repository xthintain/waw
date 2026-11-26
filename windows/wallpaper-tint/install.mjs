#!/usr/bin/env node
/**
 * Install / uninstall the Windows-only wallpaper tint companion.
 *
 * The plugin is one self-contained `.mjs`; this script only copies it into the
 * plugin directory the desktop host scans (`~/.waw/tui/plugins/`), so the shared
 * wallpaper theme sources stay untouched — see ./windows-tint.plugin.mjs for why
 * the fix cannot live there.
 *
 * Usage (PowerShell / cmd / bash):
 *   node windows/wallpaper-tint/install.mjs              # install
 *   node windows/wallpaper-tint/install.mjs --uninstall   # remove
 *   node windows/wallpaper-tint/install.mjs --selftest    # parser fixtures only
 *   node windows/wallpaper-tint/install.mjs --dir <plugins dir>
 *
 * `WAW_PLUGIN_DIR` overrides the target directory, like the wallpaper drop-in
 * build script. After installing, reload plugins in Settings → 插件 or restart
 * WAW: the host only scans its plugin directory at boot.
 */
import { copyFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { computeCss, deltaTint, scrimScale } from './windows-tint.plugin.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const source = join(here, 'windows-tint.plugin.mjs')
const FILE = 'windows-tint.plugin.mjs'
const argv = process.argv.slice(2)
const wantsSelfTest = argv.includes('--selftest')
const wantsUninstall = argv.includes('--uninstall')
const dirFlag = argv.indexOf('--dir')
const targetDir =
  dirFlag >= 0 && argv[dirFlag + 1]
    ? resolve(argv[dirFlag + 1])
    : process.env.WAW_PLUGIN_DIR || join(homedir(), '.waw', 'tui', 'plugins')
const target = join(targetDir, FILE)

/** A chrome sheet shaped like the shipped theme data, plus a decoy section. */
const FIXTURE = [
  '/* wallpaper:wallpaper-theme-chrome */',
  '.desk {',
  '  background-image: linear-gradient(180deg, rgba(250,247,240,.55), rgba(242,236,225,.72)), var(--waw-wallpaper-image, none);',
  '  background-color: #efe9dd;',
  '}',
  '/* Host tokens live on .desk */',
  '.desk .chat-page {',
  '  background-color: transparent;',
  '  background-image: linear-gradient(180deg, rgba(252,249,243,.78), rgba(246,240,230,.88));',
  '}',
  '/* wallpaper:wallpaper-theme-bubbles */',
  '.bubble { color: rgba(0,0,0,.5); }',
].join('\n')

const failures = []

function check(name, ok, detail = '') {
  if (!ok) failures.push(`${name}${detail ? ` — ${detail}` : ''}`)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : ` — ${detail}`}`)
}

function selfTest() {
  // Composited over the frame these come out as the authored .78 / .88.
  const weak = computeCss(FIXTURE, 'weak')
  const mid = computeCss(FIXTURE, 'mid')
  const strong = computeCss(FIXTURE, 'strong')
  check('weak keeps the theme wash', weak.includes('rgba(252, 249, 243, 0.511)'), weak)
  check('mid shows the photo again', mid.includes('rgba(252, 249, 243, 0.251)'), mid)
  check('strong bottoms out at the frame', strong.includes('rgba(252, 249, 243, 0)'), strong)
  check(
    'rule is scoped to the chat page',
    mid.includes('.desk .chat-page {') && !mid.includes('.desk .nav'),
  )
  check('decoy section is not parsed', !mid.includes('.bubble'))
  check(
    'unknown scrim falls back to mid',
    scrimScale(undefined) === 0.85 && scrimScale('nope') === 0.85,
  )
  check('no theme sheet = no rule', computeCss('', 'mid') === '')
  check(
    'other sections only = no rule',
    computeCss('/* a:wallpaper-theme-bubbles */\n.b{}', 'mid') === '',
  )
  check(
    'texture layer is skipped for the colour layer',
    deltaTint(
      'repeating-linear-gradient(0deg, rgba(0,0,0,.18) 0px, rgba(0,0,0,0) 1px 3px), linear-gradient(180deg, rgba(3,10,7,.78), rgba(1,6,4,.9)), var(--waw-wallpaper-image, none)',
      'linear-gradient(180deg, rgba(3,10,7,.74), rgba(1,6,4,.88))',
    ) === 'linear-gradient(180deg, rgba(3, 10, 7, 0), rgba(1, 6, 4, 0))',
  )
  check(
    'unknown shapes fall back to no rule',
    deltaTint('var(--x)', 'linear-gradient(180deg, rgba(0,0,0,.5), rgba(0,0,0,.5))') === null,
  )
  if (failures.length) {
    console.error(`\n${failures.length} check(s) failed`)
    process.exit(1)
  }
  console.log('\nselftest passed')
}

function verifySource() {
  const text = readFileSync(source, 'utf8')
  // A plugin file is evaluated by the host too; a stray DOM read at the top
  // level would fail there and take the whole plugin down. Comments are
  // stripped first: the header explains `window.__wawWinTint`, which is prose,
  // not a read.
  const topLevel = text
    .slice(0, text.indexOf('export default'))
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
  if (/\bdocument\.|\bwindow\./.test(topLevel)) {
    console.error(`${source}: DOM access above the factory (host evaluation would fail)`)
    process.exit(1)
  }
}

if (wantsSelfTest) {
  selfTest()
} else if (wantsUninstall) {
  rmSync(target, { force: true })
  console.log(`removed ${target}`)
  console.log('重启 WAW 生效（设置 → 插件 里不再有 windows-tint）')
} else {
  selfTest()
  verifySource()
  mkdirSync(targetDir, { recursive: true })
  copyFileSync(source, target)
  console.log(`\ninstalled ${target}`)
  console.log('重启 WAW（或 设置 → 插件 → 重新加载）后生效；失效说明见 windows/README.md')
}
