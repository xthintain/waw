/**
 * The wallpaper plugin's catalogue — pure data and pure functions.
 *
 * Generated wallpapers are SVG strings served as `data:image/svg+xml,` URLs:
 * no network, no binary assets. A photo built-in may instead point at a file
 * bundled under `public/` (`url`), which keeps full resolution out of the
 * localStorage quota. The plugin (`wallpaper/entry.mjs`) only decides where
 * these images go; the shapes live in this module so a Node test can verify
 * them without a DOM.
 */
import type { BackgroundFit, BackgroundMotion } from '../plugin/types'
import { photoSource } from './wallpaper-photo-src'

export type WallpaperTone = 'light' | 'warm' | 'cool' | 'deep'

/** Which slice of the catalogue a rotation/pool setting selects. */
export type WallpaperScope = 'all' | 'light' | 'deep' | 'local'

export interface WallpaperSpec {
  id: string
  label: string
  tone: WallpaperTone
  /** One line shown under the thumbnail in the gallery. */
  hint: string
  /** Generated artwork. Exactly one of `svg` / `url` is set. */
  svg?: string
  /**
   * Photo built-ins resolve their bytes through `photoSource(id)`, so the same
   * catalogue serves both the app build (`/wallpapers/x.jpg`) and the standalone
   * drop-in build (inline data URLs). These two fields are explicit overrides
   * for a spec that wants to pin a URL itself.
   */
  url?: string
  previewUrl?: string
}

/** The shape the plugin registers with `api.backgrounds`. */
export interface WallpaperImage {
  id: string
  label: string
  url: string
  /** A small copy for the gallery grid (local images); built-ins use `url`. */
  previewUrl?: string
  fit?: BackgroundFit
  motion?: BackgroundMotion
  position?: string
  /** Not part of BackgroundImage — the gallery reads it to group the grid. */
  tone?: WallpaperTone
}

const SVG = (body: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000" width="1600" height="1000">${body}</svg>`

/**
 * Hand-tuned SVG backgrounds. Light tones dominate on purpose: the chat surface
 * lays a white scrim (0.5–0.82) over the image, so a mid-dark wallpaper reads as
 * a quiet grey wash; the two `deep` tones are for users who pick the weak scrim.
 */
export const WALLPAPERS: WallpaperSpec[] = [
  {
    id: 'gothic-rose',
    label: '哥特蔷薇',
    tone: 'warm',
    hint: '落日蔷薇 · 黑红礼裙',
  },
  {
    id: 'rezero-blue',
    label: '蕾姆蓝调',
    tone: 'deep',
    hint: '深海靛蓝 · 冷调天蓝',
  },
  {
    id: 'sakura-crimson',
    label: '樱绯',
    tone: 'warm',
    hint: '樱白雪色 · 绯红点缀',
  },
  {
    id: 'ribbon-periwinkle',
    label: '丝带雾蓝',
    tone: 'cool',
    hint: '雾蓝与白 · 安静冷调',
  },
  {
    id: 'winter-white',
    label: '雪原素白',
    tone: 'light',
    hint: '近白纸面 · 极简',
  },
  {
    id: 'snow-dusk',
    label: '雪夜蓝紫',
    tone: 'deep',
    hint: '蓝紫夜色 · 冷光',
  },
  {
    id: 'kimono-rose',
    label: '和服樱粉',
    tone: 'warm',
    hint: '暖粉和纸 · 绯红',
  },
  {
    id: 'alice-white',
    label: '白瓷少女',
    tone: 'light',
    hint: '白瓷高光 · 靛蓝',
  },
  {
    id: 'rimuru-lilac',
    label: '紫丁香',
    tone: 'cool',
    hint: '丁香淡紫 · 柔和',
  },
  {
    id: 'stargazer-noir',
    label: '捧星夜',
    tone: 'deep',
    hint: '墨黑夜空 · 星金',
  },
  {
    id: 'aurora',
    label: '极光',
    tone: 'cool',
    hint: '青与紫的柔光',
    svg: SVG(
      `<defs>` +
        `<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#eef5ff"/><stop offset="1" stop-color="#e9eaff"/></linearGradient>` +
        `<radialGradient id="a" cx="0.28" cy="0.3" r="0.6"><stop offset="0" stop-color="#7dd3fc" stop-opacity=".55"/><stop offset="1" stop-color="#7dd3fc" stop-opacity="0"/></radialGradient>` +
        `<radialGradient id="b" cx="0.72" cy="0.26" r="0.62"><stop offset="0" stop-color="#c4b5fd" stop-opacity=".52"/><stop offset="1" stop-color="#c4b5fd" stop-opacity="0"/></radialGradient>` +
        `<radialGradient id="c" cx="0.55" cy="0.84" r="0.68"><stop offset="0" stop-color="#99f6e4" stop-opacity=".45"/><stop offset="1" stop-color="#99f6e4" stop-opacity="0"/></radialGradient>` +
        `</defs>` +
        `<rect width="1600" height="1000" fill="url(#bg)"/>` +
        `<ellipse cx="420" cy="300" rx="560" ry="360" fill="url(#a)"/>` +
        `<ellipse cx="1180" cy="260" rx="560" ry="380" fill="url(#b)"/>` +
        `<ellipse cx="860" cy="860" rx="680" ry="380" fill="url(#c)"/>`,
    ),
  },
  {
    id: 'dawn',
    label: '晨光',
    tone: 'warm',
    hint: '暖橙与奶油',
    svg: SVG(
      `<defs>` +
        `<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff7ed"/><stop offset="1" stop-color="#ffe4e6"/></linearGradient>` +
        `<radialGradient id="sun" cx="0.74" cy="0.22" r="0.4"><stop offset="0" stop-color="#fcd34d" stop-opacity=".62"/><stop offset="1" stop-color="#fcd34d" stop-opacity="0"/></radialGradient>` +
        `<radialGradient id="haze" cx="0.2" cy="0.9" r="0.6"><stop offset="0" stop-color="#fda4af" stop-opacity=".35"/><stop offset="1" stop-color="#fda4af" stop-opacity="0"/></radialGradient>` +
        `</defs>` +
        `<rect width="1600" height="1000" fill="url(#bg)"/>` +
        `<rect width="1600" height="1000" fill="url(#sun)"/>` +
        `<rect width="1600" height="1000" fill="url(#haze)"/>` +
        `<path d="M0 720c260-60 420 40 700 0s480 40 900-20v300H0Z" fill="#fff1e6" opacity=".85"/>` +
        `<path d="M0 830c300-50 520 30 820-10s520 30 780-10v190H0Z" fill="#ffe8d6" opacity=".9"/>`,
    ),
  },
  {
    id: 'mist',
    label: '薄雾',
    tone: 'cool',
    hint: '灰蓝横带',
    svg: SVG(
      `<defs>` +
        `<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f8fafc"/><stop offset="1" stop-color="#e2e8f0"/></linearGradient>` +
        `<linearGradient id="band" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#cbd5e1" stop-opacity="0"/><stop offset=".5" stop-color="#cbd5e1" stop-opacity=".5"/><stop offset="1" stop-color="#cbd5e1" stop-opacity="0"/></linearGradient>` +
        `</defs>` +
        `<rect width="1600" height="1000" fill="url(#bg)"/>` +
        `<g fill="url(#band)">` +
        `<rect y="240" width="1600" height="120" opacity=".65"/>` +
        `<rect y="430" width="1600" height="90" opacity=".5"/>` +
        `<rect y="610" width="1600" height="150" opacity=".7"/>` +
        `<rect y="820" width="1600" height="100" opacity=".45"/>` +
        `</g>` +
        `<ellipse cx="1120" cy="180" rx="420" ry="220" fill="#ffffff" opacity=".55"/>`,
    ),
  },
  {
    id: 'mint',
    label: '薄荷',
    tone: 'cool',
    hint: '分层绿浪',
    svg: SVG(
      `<defs>` +
        `<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f0fdf4"/><stop offset="1" stop-color="#ecfeff"/></linearGradient>` +
        `</defs>` +
        `<rect width="1600" height="1000" fill="url(#bg)"/>` +
        `<path d="M0 620c220-90 390 60 610-10s360 40 590-40 300 30 400 10v420H0Z" fill="#bbf7d0" opacity=".55"/>` +
        `<path d="M0 720c240-80 420 40 640-20s380 30 600-30 280 20 360 0v330H0Z" fill="#99f6e4" opacity=".45"/>` +
        `<path d="M0 840c260-70 460 30 700-20s420 20 620-20 220 10 280 0v200H0Z" fill="#a7f3d0" opacity=".5"/>`,
    ),
  },
  {
    id: 'lilac',
    label: '丁香',
    tone: 'cool',
    hint: '淡紫光斑',
    svg: SVG(
      `<defs>` +
        `<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#faf5ff"/><stop offset="1" stop-color="#eef2ff"/></linearGradient>` +
        `<radialGradient id="p1" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#c4b5fd" stop-opacity=".5"/><stop offset="1" stop-color="#c4b5fd" stop-opacity="0"/></radialGradient>` +
        `</defs>` +
        `<rect width="1600" height="1000" fill="url(#bg)"/>` +
        `<circle cx="330" cy="270" r="240" fill="url(#p1)"/>` +
        `<circle cx="1210" cy="330" r="300" fill="url(#p1)" opacity=".8"/>` +
        `<circle cx="880" cy="800" r="340" fill="url(#p1)" opacity=".65"/>` +
        `<circle cx="1460" cy="880" r="180" fill="url(#p1)" opacity=".5"/>`,
    ),
  },
  {
    id: 'sand',
    label: '沙丘',
    tone: 'warm',
    hint: '层次沙色',
    svg: SVG(
      `<defs>` +
        `<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fffbeb"/><stop offset="1" stop-color="#fef3c7"/></linearGradient>` +
        `</defs>` +
        `<rect width="1600" height="1000" fill="url(#bg)"/>` +
        `<path d="M0 560c300-110 520 80 820 10s480-40 780-10v440H0Z" fill="#fde68a" opacity=".55"/>` +
        `<path d="M0 700c280-90 540 60 860-10s460-20 740 0v310H0Z" fill="#fcd34d" opacity=".32"/>` +
        `<path d="M0 860c320-60 560 20 900-20s420 10 700 0v160H0Z" fill="#fbbf24" opacity=".22"/>`,
    ),
  },
  {
    id: 'paper',
    label: '纸纹',
    tone: 'warm',
    hint: '象牙纸面',
    svg: SVG(
      `<defs>` +
        `<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fffdf8"/><stop offset="1" stop-color="#f7f1e6"/></linearGradient>` +
        `<filter id="grain"><feTurbulence type="fractalNoise" baseFrequency=".85" numOctaves="2" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/><feComponentTransfer><feFuncA type="linear" slope=".055"/></feComponentTransfer></filter>` +
        `<radialGradient id="vig" cx="0.5" cy="0.45" r="0.72"><stop offset=".55" stop-color="#f7f1e6" stop-opacity="0"/><stop offset="1" stop-color="#e7dcc9" stop-opacity=".5"/></radialGradient>` +
        `</defs>` +
        `<rect width="1600" height="1000" fill="url(#bg)"/>` +
        `<rect width="1600" height="1000" filter="url(#grain)"/>` +
        `<rect width="1600" height="1000" fill="url(#vig)"/>`,
    ),
  },
  {
    id: 'topo',
    label: '等高线',
    tone: 'cool',
    hint: '鼠尾草绿地形',
    svg: SVG(
      `<defs>` +
        `<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f6faf5"/><stop offset="1" stop-color="#e8f1ea"/></linearGradient>` +
        `</defs>` +
        `<rect width="1600" height="1000" fill="url(#bg)"/>` +
        `<g fill="none" stroke="#7f9583" stroke-width="2.2" opacity=".7">` +
        `<path d="M-40 700c220-160 380-210 560-150s260 10 420-60 360-60 700 20"/>` +
        `<path d="M-40 760c230-150 390-190 570-135s270 0 430-70 350-50 690 30"/>` +
        `<path d="M-40 820c240-140 400-170 580-120s280-10 440-80 340-40 680 40"/>` +
        `<path d="M-40 880c250-130 410-150 590-105s290-20 450-90 330-30 670 50"/>` +
        `<path d="M180 420c140-90 250-100 360-40s190 20 300-50 220-50 360 10"/>` +
        `<path d="M240 470c130-75 235-80 340-30s185 10 295-55 215-40 345 15"/>` +
        `</g>` +
        `<circle cx="1180" cy="300" r="120" fill="#d1e0d3" opacity=".55"/>`,
    ),
  },
  {
    id: 'bokeh',
    label: '光斑',
    tone: 'warm',
    hint: '奶油散景',
    svg: SVG(
      `<defs>` +
        `<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fffaf0"/><stop offset="1" stop-color="#fdf2f8"/></linearGradient>` +
        `<radialGradient id="dot" cx="0.4" cy="0.35" r="0.6"><stop offset="0" stop-color="#fecdd3" stop-opacity=".55"/><stop offset="1" stop-color="#fecdd3" stop-opacity="0"/></radialGradient>` +
        `</defs>` +
        `<rect width="1600" height="1000" fill="url(#bg)"/>` +
        `<circle cx="260" cy="220" r="150" fill="url(#dot)"/>` +
        `<circle cx="620" cy="120" r="90" fill="url(#dot)" opacity=".8"/>` +
        `<circle cx="1080" cy="260" r="190" fill="url(#dot)" opacity=".7"/>` +
        `<circle cx="1420" cy="160" r="110" fill="url(#dot)"/>` +
        `<circle cx="420" cy="720" r="210" fill="url(#dot)" opacity=".55"/>` +
        `<circle cx="980" cy="820" r="160" fill="url(#dot)" opacity=".6"/>` +
        `<circle cx="1360" cy="700" r="120" fill="url(#dot)" opacity=".5"/>`,
    ),
  },
  {
    id: 'circuit',
    label: '电路',
    tone: 'light',
    hint: '浅灰蓝走线',
    svg: SVG(
      `<defs>` +
        `<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f8fafc"/><stop offset="1" stop-color="#eef2f7"/></linearGradient>` +
        `<pattern id="grid" width="48" height="48" patternUnits="userSpaceOnUse"><path d="M48 0H0v48" fill="none" stroke="#dbe3ec" stroke-width="1"/></pattern>` +
        `</defs>` +
        `<rect width="1600" height="1000" fill="url(#bg)"/>` +
        `<rect width="1600" height="1000" fill="url(#grid)" opacity=".7"/>` +
        `<g fill="none" stroke="#7c93ad" stroke-width="2.4" opacity=".7">` +
        `<path d="M120 220h260v140h220v-180h260"/>` +
        `<path d="M980 720h240v-160h300"/>` +
        `<path d="M120 780h180v-120h300v140h220"/>` +
        `<path d="M760 220v160h-160v220h260"/>` +
        `</g>` +
        `<g fill="#7c93ad" opacity=".7">` +
        `<circle cx="120" cy="220" r="7"/><circle cx="860" cy="180" r="7"/><circle cx="980" cy="720" r="7"/>` +
        `<circle cx="1520" cy="560" r="7"/><circle cx="120" cy="780" r="7"/><circle cx="820" cy="600" r="7"/>` +
        `</g>`,
    ),
  },
  {
    id: 'dusk',
    label: '暮色',
    tone: 'deep',
    hint: '深紫夜空',
    svg: SVG(
      `<defs>` +
        `<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1e1b4b"/><stop offset="1" stop-color="#4c1d95"/></linearGradient>` +
        `<radialGradient id="glow" cx="0.7" cy="0.82" r="0.55"><stop offset="0" stop-color="#f0abfc" stop-opacity=".55"/><stop offset="1" stop-color="#f0abfc" stop-opacity="0"/></radialGradient>` +
        `<radialGradient id="haze" cx="0.2" cy="0.3" r="0.5"><stop offset="0" stop-color="#818cf8" stop-opacity=".4"/><stop offset="1" stop-color="#818cf8" stop-opacity="0"/></radialGradient>` +
        `</defs>` +
        `<rect width="1600" height="1000" fill="url(#bg)"/>` +
        `<rect width="1600" height="1000" fill="url(#haze)"/>` +
        `<rect width="1600" height="1000" fill="url(#glow)"/>` +
        `<g fill="#f5f3ff" opacity=".75">` +
        `<circle cx="220" cy="180" r="2.4"/><circle cx="520" cy="120" r="1.8"/><circle cx="840" cy="210" r="2.2"/>` +
        `<circle cx="1180" cy="140" r="1.6"/><circle cx="1420" cy="240" r="2.6"/><circle cx="380" cy="380" r="1.4"/>` +
        `<circle cx="980" cy="360" r="2"/><circle cx="1340" cy="430" r="1.5"/><circle cx="680" cy="520" r="1.7"/>` +
        `</g>`,
    ),
  },
  {
    id: 'noir',
    label: '夜幕',
    tone: 'deep',
    hint: '炭黑与月光',
    svg: SVG(
      `<defs>` +
        `<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0b1220"/><stop offset="1" stop-color="#1f2937"/></linearGradient>` +
        `<radialGradient id="moon" cx="0.78" cy="0.2" r="0.34"><stop offset="0" stop-color="#e2e8f0" stop-opacity=".38"/><stop offset="1" stop-color="#e2e8f0" stop-opacity="0"/></radialGradient>` +
        `</defs>` +
        `<rect width="1600" height="1000" fill="url(#bg)"/>` +
        `<rect width="1600" height="1000" fill="url(#moon)"/>` +
        `<circle cx="1250" cy="210" r="86" fill="#f8fafc" opacity=".82"/>` +
        `<circle cx="1298" cy="188" r="86" fill="#0b1220" opacity=".55"/>` +
        `<g fill="#e2e8f0" opacity=".7">` +
        `<circle cx="180" cy="160" r="2"/><circle cx="420" cy="260" r="1.4"/><circle cx="640" cy="120" r="2.2"/>` +
        `<circle cx="900" cy="300" r="1.6"/><circle cx="1080" cy="120" r="1.8"/><circle cx="1460" cy="380" r="2"/>` +
        `<circle cx="300" cy="520" r="1.5"/><circle cx="760" cy="620" r="1.3"/><circle cx="1180" cy="700" r="1.7"/>` +
        `</g>` +
        `<path d="M0 820c280-70 520 40 820-10s500 20 780-20v210H0Z" fill="#0f172a" opacity=".75"/>`,
    ),
  },
  {
    id: 'ripple',
    label: '涟漪',
    tone: 'cool',
    hint: '同心水纹',
    svg: SVG(
      `<defs>` +
        `<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f0f9ff"/><stop offset="1" stop-color="#e0f2fe"/></linearGradient>` +
        `</defs>` +
        `<rect width="1600" height="1000" fill="url(#bg)"/>` +
        `<g fill="none" stroke="#7dd3fc" opacity=".5">` +
        `<circle cx="520" cy="760" r="120" stroke-width="2"/><circle cx="520" cy="760" r="220" stroke-width="2"/>` +
        `<circle cx="520" cy="760" r="320" stroke-width="2"/><circle cx="520" cy="760" r="420" stroke-width="2"/>` +
        `<circle cx="520" cy="760" r="520" stroke-width="2"/><circle cx="520" cy="760" r="620" stroke-width="2"/>` +
        `</g>` +
        `<g fill="none" stroke="#bae6fd" opacity=".45">` +
        `<circle cx="1240" cy="240" r="90" stroke-width="2"/><circle cx="1240" cy="240" r="180" stroke-width="2"/>` +
        `<circle cx="1240" cy="240" r="270" stroke-width="2"/><circle cx="1240" cy="240" r="360" stroke-width="2"/>` +
        `</g>`,
    ),
  },
]

/** The image URL a spec contributes: a bundled asset, or inline SVG. */
export function wallpaperUrl(spec: WallpaperSpec): string {
  if (spec.url) return spec.url
  if (spec.svg) return `data:image/svg+xml,${encodeURIComponent(spec.svg)}`
  return photoSource(spec.id).url
}

/** Small version for the gallery grid: the spec's own, else the photo source's. */
export function wallpaperPreview(spec: WallpaperSpec): string {
  if (spec.previewUrl) return spec.previewUrl
  if (spec.svg) return wallpaperUrl(spec)
  return photoSource(spec.id).previewUrl
}

/** The built-in gallery in the shape the background contribution expects. */
export function galleryImages(): WallpaperImage[] {
  return WALLPAPERS.map((spec) => ({
    id: spec.id,
    label: spec.label,
    url: wallpaperUrl(spec),
    previewUrl: wallpaperPreview(spec),
    fit: 'cover',
    motion: 'none',
    tone: spec.tone,
  }))
}

export function groupOf(tone: WallpaperTone): 'light' | 'deep' {
  return tone === 'deep' ? 'deep' : 'light'
}

/** Built-ins selected by the rotation scope (`local` is handled by the caller). */
export function filterWallpapers(scope: WallpaperScope): WallpaperSpec[] {
  if (scope === 'deep') return WALLPAPERS.filter((spec) => spec.tone === 'deep')
  if (scope === 'light') return WALLPAPERS.filter((spec) => groupOf(spec.tone) === 'light')
  return WALLPAPERS
}

/**
 * The next item in a pool, wrapping at both ends.
 *
 * A current id that is not in the pool (switched scope, deleted local image)
 * starts from the first item rather than returning the same one forever.
 */
export function nextInPool<T extends { id: string }>(
  pool: T[],
  currentId?: string | null,
): T | null {
  if (pool.length === 0) return null
  const index = pool.findIndex((item) => item.id === currentId)
  if (index < 0) return pool[0] ?? null
  return pool[(index + 1) % pool.length] ?? null
}

/** A random item, never the current one when the pool has a choice. */
export function randomFromPool<T extends { id: string }>(
  pool: T[],
  currentId?: string | null,
  random: () => number = Math.random,
): T | null {
  if (pool.length === 0) return null
  if (pool.length === 1) return pool[0] ?? null
  const candidates = pool.filter((item) => item.id !== currentId)
  const index = Math.min(candidates.length - 1, Math.floor(random() * candidates.length))
  return candidates[index] ?? pool[0] ?? null
}
