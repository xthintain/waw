import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * The brand assets are committed binaries with no build step. These checks pin
 * the few properties the shell depends on: the mark is a square RGBA image
 * (mask-image needs the alpha channel), the tray files are the same pixels as
 * the generated sizes, and every icon tauri.conf.json names actually exists.
 *
 * Guarding the file set here catches the quiet failure mode of regenerating
 * icons with `tauri icon`: plain PNGs are fine, but a mark saved without alpha
 * would render as an opaque square — exactly the bug the mask exists to fix.
 */
const root = process.cwd()
const icons = join(root, 'src-tauri', 'icons')
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

function pngHeader(path: string): { width: number; height: number; colorType: number } {
  const buf = readFileSync(path)
  expect(buf.subarray(0, 8), `${path} is not a PNG`).toEqual(PNG_SIGNATURE)
  // IHDR is always the first chunk: length(4) type(4) width(4) height(4) depth(1) colorType(1).
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), colorType: buf[25]! }
}

describe('brand assets', () => {
  it('ships the knot as a square RGBA alpha mask', () => {
    expect(pngHeader(join(root, 'public', 'waw-mark.png'))).toEqual({
      width: 1024,
      height: 1024,
      colorType: 6,
    })
  })

  it('ships the icon source and generated app images at their canonical sizes', () => {
    expect(pngHeader(join(icons, 'icon-source.png'))).toMatchObject({ width: 1024, height: 1024 })
    // install-local.sh copies icon.png into hicolor/512x512, so its size matters.
    expect(pngHeader(join(icons, 'icon.png'))).toMatchObject({ width: 512, height: 512 })
  })

  it('keeps every tray icon byte-identical to its generated size', () => {
    for (const [tray, generated] of [
      ['tray-32.png', '32x32.png'],
      ['tray-64.png', '64x64.png'],
      ['tray-128.png', '128x128.png'],
    ] as const) {
      expect(readFileSync(join(icons, tray)), `${tray} drifted from ${generated}`).toEqual(
        readFileSync(join(icons, generated)),
      )
    }
  })

  it('references only icons that exist', () => {
    const conf = JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8')) as {
      bundle: { icon: string[] }
      app: { trayIcon: { iconPath: string } }
    }
    for (const icon of conf.bundle.icon) {
      expect(existsSync(join(root, 'src-tauri', icon)), icon).toBe(true)
    }
    expect(existsSync(join(root, 'src-tauri', conf.app.trayIcon.iconPath))).toBe(true)
  })
})
