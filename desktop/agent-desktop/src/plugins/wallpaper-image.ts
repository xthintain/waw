/**
 * Local wallpaper import: decode → bound → JPEG data URLs.
 *
 * Kept out of the plugin file so the caps are in one place and can be reviewed
 * without scrolling a 900-line UI. Browser-only (the plugin imports it inside
 * its `ui|extras` branch), never touched by the tui-host half.
 */

export const MAX_SOURCE_BYTES = 8 * 1024 * 1024
export const MAX_SOURCE_PIXELS = 16_000_000
export const MAX_SOURCE_EDGE = 8192
export const THUMB_EDGE = 480

const ALLOWED_MIME = new Set(['image/png', 'image/jpeg', 'image/webp'])

export interface EncodedImage {
  dataUrl: string
  thumbUrl?: string
}

export interface EncodeOptions {
  /** Hard cap for the full-size data URL (characters). */
  maxDataUrlChars: number
}

function readImage(file: File): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(file)
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('无法读取这张图片，请换一张'))
    }
    img.src = url
  })
}

/** JPEG has no alpha; without a fill, transparent PNGs come out black. */
function fillWhite(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, width, height)
}

/**
 * Decode with source caps, then walk a quality/size ladder until the encoded
 * string fits `maxDataUrlChars`. The thumbnail is encoded once at 16:10 so the
 * gallery grid never decodes a full-size photo.
 */
export async function encodeLocalImage(file: File, options: EncodeOptions): Promise<EncodedImage> {
  if (!ALLOWED_MIME.has(file.type)) {
    throw new Error('只支持 PNG、JPG、WebP 静态图片')
  }
  if (file.size > MAX_SOURCE_BYTES) {
    throw new Error('图片超过 8 MB，请先压缩')
  }
  const img = await readImage(file)
  if (
    !img.width ||
    !img.height ||
    img.width > MAX_SOURCE_EDGE ||
    img.height > MAX_SOURCE_EDGE ||
    img.width * img.height > MAX_SOURCE_PIXELS
  ) {
    throw new Error('图片尺寸过大（上限 8192px / 1600 万像素）')
  }

  const thumbCanvas = document.createElement('canvas')
  thumbCanvas.width = THUMB_EDGE
  thumbCanvas.height = Math.round((THUMB_EDGE * 10) / 16)
  const thumbCtx = thumbCanvas.getContext('2d')
  let thumbUrl: string | undefined
  if (thumbCtx) {
    fillWhite(thumbCtx, thumbCanvas.width, thumbCanvas.height)
    const scale = Math.max(thumbCanvas.width / img.width, thumbCanvas.height / img.height)
    const sw = thumbCanvas.width / scale
    const sh = thumbCanvas.height / scale
    thumbCtx.drawImage(
      img,
      (img.width - sw) / 2,
      (img.height - sh) / 2,
      sw,
      sh,
      0,
      0,
      thumbCanvas.width,
      thumbCanvas.height,
    )
    thumbUrl = thumbCanvas.toDataURL('image/jpeg', 0.65)
  }

  const attempts = [
    { edge: 1920, quality: 0.8 },
    { edge: 1600, quality: 0.74 },
    { edge: 1280, quality: 0.68 },
    { edge: 1024, quality: 0.6 },
  ]
  let best = ''
  for (const attempt of attempts) {
    const ratio = Math.min(1, attempt.edge / Math.max(img.width, img.height))
    const width = Math.max(1, Math.round(img.width * ratio))
    const height = Math.max(1, Math.round(img.height * ratio))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('当前环境无法处理图片')
    fillWhite(ctx, width, height)
    ctx.drawImage(img, 0, 0, width, height)
    const dataUrl = canvas.toDataURL('image/jpeg', attempt.quality)
    best = dataUrl
    if (dataUrl.length <= options.maxDataUrlChars) return { dataUrl, thumbUrl }
  }
  return { dataUrl: best, thumbUrl }
}
