// 文本文件的编码：只有能原样写回去的，才允许 apply_patch 改。
//
// 以前一律 readFileSync(..., 'utf8')：GBK 文件被解成 U+FFFD 再以 UTF-8 写回，
// 整份文件的中文就没了；UTF-16 文件则永远匹配不到 hunk。这里只认能无损往返的
// 编码（UTF-8 / UTF-8 BOM / UTF-16LE / UTF-16BE），其余明确拒绝——拒绝是安全的，
// 猜错编码写回去是不可逆的破坏。Node 没有 GB18030 编码器，转码需要额外依赖。

export type TextEncoding = 'utf8' | 'utf8bom' | 'utf16le' | 'utf16be'

export interface DecodedTextFile {
  text: string
  encoding: TextEncoding
}

/** 文件不是能原样写回的文本；调用方应拒绝这次写入。 */
export class UnsupportedTextEncodingError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UnsupportedTextEncodingError'
  }
}

const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf])
const UTF16LE_BOM = Buffer.from([0xff, 0xfe])
const UTF16BE_BOM = Buffer.from([0xfe, 0xff])
// ignoreBOM：TextDecoder 默认把开头的 U+FEFF 当 BOM 吞掉。这里的 BOM 已经按字节切掉了，
// 剩下的内容再以 U+FEFF 开头（双 BOM 文件）就是正文，吞掉它等于改动 hunk 之外的内容。
const strictUtf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

function decodeUtf8Strict(bytes: Buffer): string {
  try {
    return strictUtf8.decode(bytes)
  } catch {
    throw new UnsupportedTextEncodingError(
      'not UTF-8 (legacy encoding such as GB18030, or a binary file); refusing to rewrite it in another encoding — convert it to UTF-8 first',
    )
  }
}

/** UTF-16 needs whole code units; a stray byte means the file is not what its BOM claims. */
function evenLength(bytes: Buffer): Buffer {
  if (bytes.length % 2 !== 0) {
    throw new UnsupportedTextEncodingError('UTF-16 file has an odd byte length')
  }
  return Buffer.from(bytes)
}

function swapped(bytes: Buffer): Buffer {
  return evenLength(bytes).swap16()
}

export function decodeTextFile(bytes: Buffer): DecodedTextFile {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: evenLength(bytes.subarray(2)).toString('utf16le'), encoding: 'utf16le' }
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: swapped(bytes.subarray(2)).toString('utf16le'), encoding: 'utf16be' }
  }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: decodeUtf8Strict(bytes.subarray(3)), encoding: 'utf8bom' }
  }
  const text = decodeUtf8Strict(bytes)
  // 无 BOM 的 UTF-16LE 也是合法 UTF-8（NUL 字节），解出来会带一串 U+0000；
  // 放它过去等于把整份文件改坏。
  if (text.includes('\u0000')) {
    throw new UnsupportedTextEncodingError(
      'decoded as UTF-8 but contains NUL bytes (UTF-16 without a BOM?); refusing to rewrite it',
    )
  }
  return { text, encoding: 'utf8' }
}

export function encodeTextFile(text: string, encoding: TextEncoding): Buffer {
  switch (encoding) {
    case 'utf8bom':
      return Buffer.concat([UTF8_BOM, Buffer.from(text, 'utf8')])
    case 'utf16le':
      return Buffer.concat([UTF16LE_BOM, Buffer.from(text, 'utf16le')])
    case 'utf16be':
      return Buffer.concat([UTF16BE_BOM, swapped(Buffer.from(text, 'utf16le'))])
    default:
      return Buffer.from(text, 'utf8')
  }
}
