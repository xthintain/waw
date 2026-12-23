//! Markdown `##` section splitting, heading extraction, UTF-16 slicing and
//! token estimation for `spec::*`.
//!
//! Mirrors `tui/src/plugins/spec/sections.ts`, `store.ts#firstHeading`, and
//! `tui/src/agent/context.ts#estimateTokens`.

use std::collections::HashMap;
use std::sync::OnceLock;

use regex::Regex;
use serde::Serialize;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct DocSection {
    pub anchor: String,
    pub title: String,
    pub start: usize,
    pub end: usize,
    pub chars: usize,
}

pub fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

/// UTF-16 slice matching JS `text.slice(offset, offset + cap)` on valid UTF-8.
pub fn js_slice_range(text: &str, offset: usize, cap: usize) -> String {
    let end = offset.saturating_add(cap);
    let mut pos = 0usize;
    let mut out = String::new();
    for ch in text.chars() {
        let len = ch.len_utf16();
        let next = pos + len;
        if pos >= offset && pos < end {
            out.push(ch);
        }
        pos = next;
        if pos >= end {
            break;
        }
    }
    out
}

/// Mirrors `estimateTokens(text)` in `tui/src/agent/context.ts`.
pub fn estimate_tokens(text: &str) -> usize {
    let total = utf16_len(text);
    if total == 0 {
        return 0;
    }
    let mut cjk = 0usize;
    for ch in text.chars() {
        let cp = ch as u32;
        if matches!(
            cp,
            0x3000..=0x303f
                | 0x3040..=0x30ff
                | 0x3400..=0x4dbf
                | 0x4e00..=0x9fff
                | 0xf900..=0xfaff
                | 0xac00..=0xd7af
                | 0xff00..=0xffef
        ) {
            cjk += 1;
        }
    }
    // Math.ceil(cjk + (total - cjk) / 4)
    cjk + (total - cjk).div_ceil(4)
}

/// Matches JS `/^##(?!#)\s+(.+?)\s*#*\s*$/` on a single line.
fn parse_h2(line: &str) -> Option<&str> {
    let rest = line.strip_prefix("##")?;
    if rest.starts_with('#') {
        return None;
    }
    let trimmed_start = rest.trim_start();
    if trimmed_start.len() == rest.len() || trimmed_start.is_empty() {
        return None;
    }
    let content = trimmed_start.trim_end();
    if content.is_empty() {
        return None;
    }
    let without_hash = content.trim_end_matches('#').trim_end();
    if without_hash.is_empty() {
        // Matches JS non-greedy `(.+?)` before `\s*#*$`: "## #" / "## ###" -> "#".
        Some(&content[..1])
    } else {
        Some(without_hash)
    }
}

/// Matches JS `/^##(?!#)\s/` on a trimmed body.
pub fn starts_with_h2(text: &str) -> bool {
    let Some(rest) = text.strip_prefix("##") else {
        return false;
    };
    !rest.starts_with('#') && rest.chars().next().is_some_and(char::is_whitespace)
}

/// Matches JS `firstHeading(text)`: `/^#\s+(.+?)\s*#*\s*$/m`.
pub fn first_heading(text: &str) -> Option<String> {
    for line in text.split('\n') {
        let Some(rest) = line.strip_prefix('#') else {
            continue;
        };
        let trimmed_start = rest.trim_start();
        if trimmed_start.len() == rest.len() || trimmed_start.is_empty() {
            continue;
        }
        let content = trimmed_start.trim_end();
        if content.is_empty() {
            continue;
        }
        let without_hash = content.trim_end_matches('#').trim_end();
        let heading = if without_hash.is_empty() {
            &content[..1]
        } else {
            without_hash
        };
        return Some(heading.to_string());
    }
    None
}

/// Mirrors `firstHeading(text)?.replace(/^[^:]+:\s*/, '')`.
pub fn strip_heading_prefix(heading: &str) -> String {
    static PREFIX_RE: OnceLock<Regex> = OnceLock::new();
    let re = PREFIX_RE.get_or_init(|| Regex::new(r"^[^:]+:\s*").unwrap());
    re.replace(heading, "").into_owned()
}

fn heading_title(raw: &str) -> String {
    static REQ_MARK: OnceLock<Regex> = OnceLock::new();
    let re = REQ_MARK.get_or_init(|| Regex::new(r"\s*[*_]\([^)]*\)[*_]\s*$").unwrap());
    re.replace(raw, "").trim().to_string()
}

fn anchor_for(title: &str, index: usize) -> String {
    static NON_ASCII_ALNUM: OnceLock<Regex> = OnceLock::new();
    let re = NON_ASCII_ALNUM.get_or_init(|| Regex::new(r"[^a-z0-9]+").unwrap());
    let lowered = title.to_lowercase();
    let replaced = re.replace_all(&lowered, "-");
    let slug = replaced.trim_matches('-');
    if slug.is_empty() {
        format!("sec-{index}")
    } else {
        slug.chars().take(48).collect()
    }
}

pub fn split_sections(text: &str) -> Vec<DocSection> {
    let lines: Vec<&str> = text.split('\n').collect();
    let mut headings: Vec<(usize, String)> = Vec::new();
    for (i, line) in lines.iter().enumerate() {
        if let Some(raw) = parse_h2(line) {
            headings.push((i + 1, heading_title(raw)));
        }
    }

    let mut sections = Vec::new();
    let push = |sections: &mut Vec<DocSection>,
                anchor: String,
                title: String,
                start: usize,
                end: usize| {
        if end < start {
            return;
        }
        let body = lines[start - 1..end].join("\n");
        sections.push(DocSection {
            anchor,
            title,
            start,
            end,
            chars: utf16_len(&body),
        });
    };

    let Some(first_line) = headings.first().map(|(line, _)| *line) else {
        if !text.trim().is_empty() {
            push(
                &mut sections,
                "intro".to_string(),
                "(全文)".to_string(),
                1,
                lines.len(),
            );
        }
        return sections;
    };

    if first_line > 1 {
        push(
            &mut sections,
            "intro".to_string(),
            "(前言)".to_string(),
            1,
            first_line - 1,
        );
    }

    let mut used: HashMap<String, usize> = HashMap::new();
    for (i, (line, title)) in headings.iter().enumerate() {
        let end = headings
            .get(i + 1)
            .map(|(next_line, _)| next_line - 1)
            .unwrap_or(lines.len());
        let base = if i == 0 && first_line == 1 {
            anchor_for(title, 0)
        } else {
            anchor_for(title, i)
        };
        let seen = *used.get(&base).unwrap_or(&0);
        used.insert(base.clone(), seen + 1);
        let anchor = if seen == 0 {
            base
        } else {
            format!("{base}-{}", seen + 1)
        };
        push(&mut sections, anchor, title.clone(), *line, end);
    }

    sections
}

pub fn find_section<'a>(sections: &'a [DocSection], key: &str) -> Option<&'a DocSection> {
    let trimmed = key.trim();
    let wanted = trimmed.strip_prefix('#').unwrap_or(trimmed);
    if wanted.is_empty() {
        return None;
    }
    if let Some(found) = sections.iter().find(|s| s.anchor == wanted) {
        return Some(found);
    }
    if let Some(found) = sections.iter().find(|s| s.title == trimmed) {
        return Some(found);
    }
    if wanted.bytes().all(|b| b.is_ascii_digit()) {
        if let Ok(index) = wanted.parse::<usize>() {
            if index >= 1 {
                return sections.get(index - 1);
            }
        }
    }
    None
}

pub fn section_text(text: &str, section: &DocSection) -> String {
    let lines: Vec<&str> = text.split('\n').collect();
    let start = section.start.saturating_sub(1).min(lines.len());
    let end = section.end.min(lines.len());
    lines[start..end].join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn js_slice_range_does_not_duplicate_supplementary_chars() {
        let text = "😀a";
        assert_eq!(utf16_len(text), 3);
        assert_eq!(js_slice_range(text, 0, 1), "😀");
        assert_eq!(js_slice_range(text, 1, 1), "");
        assert_eq!(js_slice_range(text, 2, 1), "a");
        assert_eq!(js_slice_range(text, 3, 1), "");
    }

    #[test]
    fn parse_h2_matches_js_hash_only_headings() {
        assert_eq!(parse_h2("## #"), Some("#"));
        assert_eq!(parse_h2("## ###"), Some("#"));
        assert_eq!(parse_h2("## ###   "), Some("#"));
        assert_eq!(parse_h2("## title ##"), Some("title"));
        assert_eq!(parse_h2("##   "), None);
        assert_eq!(parse_h2("### #"), None);
    }

    #[test]
    fn first_heading_matches_js_hash_only_headings() {
        assert_eq!(first_heading("# #").as_deref(), Some("#"));
        assert_eq!(first_heading("# ###").as_deref(), Some("#"));
        assert_eq!(first_heading("## skip\n# #").as_deref(), Some("#"));
        assert_eq!(first_heading("# Title ##").as_deref(), Some("Title"));
    }
}
