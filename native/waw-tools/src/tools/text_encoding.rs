//! The text encodings `cmd::apply_patch` can rewrite.
//!
//! This mirrors `tui/src/agent/tools/text-file-encoding.ts`: only encodings
//! that survive a byte-for-byte round-trip are accepted, and anything else is
//! refused by name instead of being silently rewritten as UTF-8.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextEncoding {
    Utf8,
    Utf8Bom,
    Utf16Le,
    Utf16Be,
}

#[derive(Debug)]
pub struct DecodedTextFile {
    pub text: String,
    pub encoding: TextEncoding,
}

const UTF8_BOM: [u8; 3] = [0xef, 0xbb, 0xbf];
const UTF16LE_BOM: [u8; 2] = [0xff, 0xfe];
const UTF16BE_BOM: [u8; 2] = [0xfe, 0xff];

fn decode_utf8_strict(bytes: &[u8]) -> Result<String, String> {
    std::str::from_utf8(bytes).map(str::to_string).map_err(|_| {
        "not UTF-8 (legacy encoding such as GB18030, or a binary file); refusing to rewrite it in \
         another encoding — convert it to UTF-8 first"
            .to_string()
    })
}

fn even_length(bytes: &[u8]) -> Result<&[u8], String> {
    if bytes.len() % 2 != 0 {
        return Err("UTF-16 file has an odd byte length".to_string());
    }
    Ok(bytes)
}

fn utf16_units(bytes: &[u8], little_endian: bool) -> Vec<u16> {
    bytes
        .chunks_exact(2)
        .map(|pair| {
            if little_endian {
                u16::from_le_bytes([pair[0], pair[1]])
            } else {
                u16::from_be_bytes([pair[0], pair[1]])
            }
        })
        .collect()
}

pub fn decode_text_file(bytes: &[u8]) -> Result<DecodedTextFile, String> {
    if bytes.len() >= 2 && bytes[0] == 0xff && bytes[1] == 0xfe {
        let body = even_length(&bytes[2..])?;
        return Ok(DecodedTextFile {
            text: String::from_utf16_lossy(&utf16_units(body, true)),
            encoding: TextEncoding::Utf16Le,
        });
    }
    if bytes.len() >= 2 && bytes[0] == 0xfe && bytes[1] == 0xff {
        let body = even_length(&bytes[2..])?;
        return Ok(DecodedTextFile {
            text: String::from_utf16_lossy(&utf16_units(body, false)),
            encoding: TextEncoding::Utf16Be,
        });
    }
    if bytes.len() >= 3 && bytes[0..3] == UTF8_BOM {
        return Ok(DecodedTextFile {
            text: decode_utf8_strict(&bytes[3..])?,
            encoding: TextEncoding::Utf8Bom,
        });
    }
    let text = decode_utf8_strict(bytes)?;
    if text.contains('\u{0}') {
        return Err(
            "decoded as UTF-8 but contains NUL bytes (UTF-16 without a BOM?); refusing to rewrite \
             it"
            .to_string(),
        );
    }
    Ok(DecodedTextFile {
        text,
        encoding: TextEncoding::Utf8,
    })
}

pub fn encode_text_file(text: &str, encoding: TextEncoding) -> Vec<u8> {
    match encoding {
        TextEncoding::Utf8Bom => {
            let mut out = UTF8_BOM.to_vec();
            out.extend_from_slice(text.as_bytes());
            out
        }
        TextEncoding::Utf16Le => {
            let mut out = UTF16LE_BOM.to_vec();
            for unit in text.encode_utf16() {
                out.extend_from_slice(&unit.to_le_bytes());
            }
            out
        }
        TextEncoding::Utf16Be => {
            let mut out = UTF16BE_BOM.to_vec();
            for unit in text.encode_utf16() {
                out.extend_from_slice(&unit.to_be_bytes());
            }
            out
        }
        TextEncoding::Utf8 => text.as_bytes().to_vec(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_each_encoding() {
        for encoding in [
            TextEncoding::Utf8,
            TextEncoding::Utf8Bom,
            TextEncoding::Utf16Le,
            TextEncoding::Utf16Be,
        ] {
            let bytes = encode_text_file("a中🙂\r\nb", encoding);
            let decoded = decode_text_file(&bytes).expect("decode");
            assert_eq!(decoded.text, "a中🙂\r\nb");
            assert_eq!(decoded.encoding, encoding);
        }
    }

    #[test]
    fn rejects_odd_utf16_and_bomless_utf16() {
        assert!(decode_text_file(&[0xff, 0xfe, 0x61]).is_err());
        assert!(decode_text_file(b"a\0b\0").is_err());
    }
}
