// Text-file encodings apply_patch may rewrite: a file is editable only when its
// bytes can be written back unchanged.
//
// Everything used to be read as UTF-8: a GB18030 file decoded to U+FFFD and was
// then written back as UTF-8, which destroys every non-ASCII character in it, and
// a UTF-16 file never matched a hunk at all. Only encodings that survive a
// round-trip are accepted here (UTF-8, UTF-8 BOM, UTF-16LE, UTF-16BE); anything
// else is refused. Refusing is safe; guessing wrong is not reversible. Node ships
// no GB18030 encoder, so transcoding would take a dependency.

export type TextEncoding = 'utf8' | 'utf8bom' | 'utf16le' | 'utf16be'

export interface DecodedTextFile {
  text: string
  encoding: TextEncoding
}

/** The file is not something this tool can write back byte-for-byte. */
export class UnsupportedTextEncodingError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UnsupportedTextEncodingError'
  }
}

const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf])
const UTF16LE_BOM = Buffer.from([0xff, 0xfe])
const UTF16BE_BOM = Buffer.from([0xfe, 0xff])
// ignoreBOM: a TextDecoder silently consumes a leading U+FEFF unless told otherwise. The
// file's real BOM was already sliced off byte-wise, so a U+FEFF still at the start is
// content (a double-BOM file) and dropping it would change bytes outside the hunk.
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
  // BOM-less UTF-16LE is also valid UTF-8 (NUL bytes); letting it through would
  // rewrite the whole file into mojibake.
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
