#!/usr/bin/env node
/**
 * Build the wallpaper plugin as a SELF-CONTAINED drop-in `.mjs`.
 *
 * Why this exists: the plugin used to be bundled into the app, which meant
 * `vite build` → rust-embed → `tauri build` for every theme tweak. A drop-in
 * plugin is one file the host serves over `/plugin-modules/`, so editing themes
 * only reruns THIS script.
 *
 * Two seams make the same sources serve both worlds:
 *
 *   · `wallpaper-photo-src` — a tiny module whose only job is "give me the bytes
 *     for photo <id>". The app build answers `/wallpapers/x.jpg`; here it is
 *     swapped (esbuild `alias`) for a generated module that inlines the photos
 *     as data URLs, so the single file carries its own art.
 *   · every sibling helper is inlined by esbuild, so there is no `./sibling.mjs`
 *     fetch and no dependency on the app's Vite graph — `ThemeSelect` used to be
 *     such a dependency, which is why the plugin now draws its own dropdown.
 *
 * Usage:
 *   node scripts/build-wallpaper-dropin.mjs              # → dist-dropin/
 *   node scripts/build-wallpaper-dropin.mjs --install    # + ~/.waw/tui/plugins/
 *   WAW_PLUGIN_DIR=/tmp/p node scripts/build-wallpaper-dropin.mjs --install
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, copyFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const desktopRoot = resolve(here, '..')
const repoRoot = resolve(desktopRoot, '../..')
const pluginsSrc = join(desktopRoot, 'src', 'plugins')
const photoDir = join(desktopRoot, 'public', 'wallpapers')
const outDir = join(desktopRoot, 'dist-dropin')
const outFile = join(outDir, 'wallpaper.plugin.mjs')
const install = process.argv.includes('--install')

/**
 * esbuild is a devDependency of the app and of the sibling plugin repo; which of
 * them is installed varies per checkout, so try the known locations instead of
 * assuming one hoisted `node_modules`.
 */
async function loadEsbuild() {
  const candidates = [
    'esbuild',
    pathToFileURL(join(desktopRoot, 'node_modules', 'esbuild', 'lib', 'main.js')).href,
    pathToFileURL(join(repoRoot, 'node_modules', '.pnpm', 'node_modules', 'esbuild', 'lib', 'main.js')).href,
    pathToFileURL(join(homedir(), 'gitRepo', 'waw-plugins', 'node_modules', 'esbuild', 'lib', 'main.js')).href,
  ]
  for (const spec of candidates) {
    try {
      const mod = await import(spec)
      if (typeof mod.build === 'function') return mod
    } catch {
      /* try the next one */
    }
  }
  throw new Error('esbuild not found; install it (pnpm install) or set one of the paths in loadEsbuild()')
}

/** Photo ids = every `<id>.jpg` that is not a `<id>.thumb.jpg`. */
function photoIds() {
  if (!existsSync(photoDir)) return []
  return readdirSync(photoDir)
    .filter((file) => file.endsWith('.jpg') && !file.endsWith('.thumb.jpg'))
    .map((file) => file.slice(0, -'.jpg'.length))
    .sort()
}

function dataUrl(file) {
  return `data:image/jpeg;base64,${readFileSync(file).toString('base64')}`
}

/**
 * Emit the module that replaces `wallpaper-photo-src` at bundle time.
 *
 * A missing thumbnail falls back to the full image rather than failing the
 * build: a photo without a preview is a cosmetic loss, not a broken plugin.
 */
function writeInlineAssets(ids) {
  const rows = ids.map((id) => {
    const full = join(photoDir, `${id}.jpg`)
    const thumb = join(photoDir, `${id}.thumb.jpg`)
    const preview = existsSync(thumb) ? dataUrl(thumb) : dataUrl(full)
    return `  ${JSON.stringify(id)}: {\n    url: ${JSON.stringify(dataUrl(full))},\n    previewUrl: ${JSON.stringify(preview)},\n  },`
  })
  const body = `/**
 * GENERATED — do not edit. Written by scripts/build-wallpaper-dropin.mjs.
 *
 * The drop-in replacement for \`wallpaper-photo-src\`: photo wallpapers travel
 * inside the plugin file as data URLs, so adding or replacing one never needs a
 * Tauri rebuild.
 */

const PHOTOS = {
${rows.join('\n')}
}

export function photoSource(id) {
  const row = PHOTOS[id]
  if (!row) throw new Error(\`no bundled photo named "\${id}"\`)
  return row
}
`
  const tmpDir = join(outDir, '.tmp')
  mkdirSync(tmpDir, { recursive: true })
  const file = join(tmpDir, 'photo-src-inline.mjs')
  writeFileSync(file, body)
  return file
}

const { build } = await loadEsbuild()
const ids = photoIds()
if (ids.length === 0) {
  process.stderr.write(`[wallpaper] no photos under ${photoDir}; the plugin would have no photo wallpapers\n`)
}
mkdirSync(outDir, { recursive: true })
const inlineAssets = writeInlineAssets(ids)

/**
 * Point `./wallpaper-photo-src` (and any relative variant) at the generated
 * module. A resolver plugin rather than `alias`: esbuild's alias map rejects
 * relative specifiers.
 */
const photoSeam = {
  name: 'wallpaper-photo-seam',
  setup(b) {
    b.onResolve({ filter: /(^|\/)wallpaper-photo-src$/ }, () => ({ path: inlineAssets }))
  },
}

await build({
  entryPoints: [join(pluginsSrc, 'wallpaper', 'entry.mjs')],
  outfile: outFile,
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  // The helpers are TypeScript; the entry is .mjs. One bundle, no externals.
  resolveExtensions: ['.mjs', '.js', '.ts', '.tsx', '.json'],
  loader: { '.ts': 'ts' },
  legalComments: 'none',
  logLevel: 'info',
  // The only seam between the two builds.
  plugins: [photoSeam],
})

rmSync(join(outDir, '.tmp'), { recursive: true, force: true })

const size = readFileSync(outFile).length
process.stdout.write(
  `[wallpaper] wrote ${outFile} (${(size / 1024 / 1024).toFixed(2)} MB, ${ids.length} photos)\n`,
)

if (install) {
  const dir =
    process.env.WAW_PLUGIN_DIR?.trim() ||
    join(process.env.TUI_CONFIG_DIR?.trim() || join(homedir(), '.waw', 'tui'), 'plugins')
  mkdirSync(dir, { recursive: true })
  const dest = join(dir, 'wallpaper.plugin.mjs')
  copyFileSync(outFile, dest)
  process.stdout.write(`[wallpaper] installed ${dest}\n`)
  process.stdout.write('[wallpaper] reload it from Settings → 插件 (or restart WAW) to take effect\n')
}
