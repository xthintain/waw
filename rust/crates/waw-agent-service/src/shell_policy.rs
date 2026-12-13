//! Shell command policy, ported from `business/settings/shell-policy.ts`.
//!
//! Only the POSIX family is implemented because the Rust host runs on Linux;
//! the Node source also carries win32 rules for its Windows builds. Matching is
//! deliberately structural (segments → tokens → first word) so `git rm -r`
//! passes while `rm -rf *` does not.

/// Default POSIX blacklist, frozen from `DEFAULT_SHELL_BLACKLIST`.
pub const DEFAULT_BLACKLIST: &[&str] = &[
    "sudo *",
    "sudo",
    "doas *",
    "doas",
    "rm -rf *",
    "rm -fr *",
    "rm -r *",
    "rm -R *",
    "mkfs*",
    "dd if=*",
    "dd of=*",
    "shutdown*",
    "reboot*",
    "poweroff*",
    "halt*",
    "init 0",
    "init 6",
    "history -c",
    ":(){ :|:& };:*",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PolicyBlock {
    pub reason: String,
    pub matched_rule: Option<String>,
}

/// Evaluate a command against the workspace black/whitelist.
pub fn evaluate(
    command: &str,
    blacklist: &[String],
    whitelist: &[String],
) -> Result<(), PolicyBlock> {
    let command = command.trim();
    if command.is_empty() {
        return Err(PolicyBlock {
            reason: "command is empty".to_owned(),
            matched_rule: None,
        });
    }
    for rule in blacklist {
        if glob_match(rule, command) {
            return Err(PolicyBlock {
                reason: format!("command blocked by blacklist: {rule}"),
                matched_rule: Some(rule.clone()),
            });
        }
    }
    if let Some(builtin) = match_builtin_destructive_rule(command) {
        return Err(PolicyBlock {
            reason: format!(
                "command blocked by blacklist: {} ({})",
                builtin.0, builtin.1
            ),
            matched_rule: Some(builtin.0.to_owned()),
        });
    }
    let whitelist: Vec<&str> = whitelist
        .iter()
        .map(|rule| rule.trim())
        .filter(|rule| !rule.is_empty())
        .collect();
    if !whitelist.is_empty() && !whitelist.iter().any(|rule| glob_match(rule, command)) {
        return Err(PolicyBlock {
            reason: "command not allowed by whitelist".to_owned(),
            matched_rule: None,
        });
    }
    Ok(())
}

/// Simple glob: only `*` is special, the match is anchored and case-insensitive.
pub fn glob_match(pattern: &str, command: &str) -> bool {
    let pattern = pattern.trim();
    if pattern.is_empty() {
        return false;
    }
    let pattern: Vec<char> = pattern.to_lowercase().chars().collect();
    let command: Vec<char> = command.trim().to_lowercase().chars().collect();
    glob_match_at(&pattern, &command)
}

fn glob_match_at(pattern: &[char], text: &[char]) -> bool {
    if pattern.is_empty() {
        return text.is_empty();
    }
    if pattern[0] == '*' {
        return (0..=text.len()).any(|offset| glob_match_at(&pattern[1..], &text[offset..]));
    }
    if text.is_empty() || pattern[0] != text[0] {
        return false;
    }
    glob_match_at(&pattern[1..], &text[1..])
}

/// Split on unquoted `;`, newlines, `&&`, `||`, `|`, `&`.
pub fn split_segments(command: &str) -> Vec<String> {
    let chars: Vec<char> = command.chars().collect();
    let apostrophe_is_literal = chars.iter().filter(|c| **c == '\'').count() % 2 == 1;
    let mut parts = Vec::new();
    let mut buffer = String::new();
    let mut quote: Option<char> = None;
    let mut index = 0;
    while index < chars.len() {
        let ch = chars[index];
        if let Some(active) = quote {
            buffer.push(ch);
            if ch == active {
                quote = None;
            }
            index += 1;
            continue;
        }
        if ch == '"' || (ch == '\'' && !apostrophe_is_literal) {
            quote = Some(ch);
            buffer.push(ch);
            index += 1;
            continue;
        }
        if ch == ';' || ch == '\n' || ch == '\r' {
            parts.push(std::mem::take(&mut buffer));
            index += 1;
            continue;
        }
        if ch == '&' || ch == '|' {
            parts.push(std::mem::take(&mut buffer));
            if chars.get(index + 1) == Some(&ch) {
                index += 1;
            }
            index += 1;
            continue;
        }
        buffer.push(ch);
        index += 1;
    }
    parts.push(buffer);
    parts
        .into_iter()
        .map(|part| part.trim().to_owned())
        .filter(|part| !part.is_empty())
        .collect()
}

fn tokenize(segment: &str) -> Vec<String> {
    let chars: Vec<char> = segment.chars().collect();
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    for ch in chars {
        match quote {
            Some(active) => {
                current.push(ch);
                if ch == active {
                    quote = None;
                }
            }
            None if ch == '"' || ch == '\'' => {
                quote = Some(ch);
                current.push(ch);
            }
            None if ch.is_whitespace() => {
                if !current.is_empty() {
                    tokens.push(std::mem::take(&mut current));
                }
            }
            None => current.push(ch),
        }
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    tokens
}

fn bare_command_name(token: &str) -> String {
    let mut name = token.trim();
    if (name.starts_with('"') && name.ends_with('"') && name.len() >= 2)
        || (name.starts_with('\'') && name.ends_with('\'') && name.len() >= 2)
    {
        name = &name[1..name.len() - 1];
    }
    let name = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let name = name.to_lowercase();
    name.strip_suffix(".exe").unwrap_or(&name).to_owned()
}

fn is_wrapper_marker(token: &str, wrapper: &str) -> bool {
    let token = token.to_lowercase();
    if matches!(
        token.as_str(),
        "/c" | "/k" | "/command" | "-command" | "--command"
    ) {
        return true;
    }
    if matches!(wrapper, "bash" | "sh" | "zsh") {
        return token.starts_with('-')
            && token.len() > 1
            && token.chars().skip(1).all(|ch| ch.is_ascii_alphabetic())
            && token.contains('c')
            && token
                .chars()
                .skip(1)
                .all(|ch| "ceilsxuafdhmnoprtv".contains(ch));
    }
    token == "-c"
}

fn unwrap_shell_call(tokens: &[String]) -> Option<String> {
    let first = tokens.first()?;
    let wrapper = bare_command_name(first);
    if !matches!(
        wrapper.as_str(),
        "cmd" | "pwsh" | "powershell" | "bash" | "sh" | "zsh"
    ) {
        return None;
    }
    let marker = tokens
        .iter()
        .enumerate()
        .find(|(index, token)| *index > 0 && is_wrapper_marker(token, &wrapper))
        .map(|(index, _)| index)?;
    let mut inner = tokens[marker + 1..].join(" ");
    if (inner.starts_with('"') && inner.ends_with('"') && inner.len() >= 2)
        || (inner.starts_with('\'') && inner.ends_with('\'') && inner.len() >= 2)
    {
        inner = inner[1..inner.len() - 1].to_owned();
    }
    Some(inner)
}

fn has_recursive_flag(tokens: &[String], verb: &str) -> bool {
    let posix_spelling = verb == "rm" || verb == "rmdir";
    tokens.iter().skip(1).any(|token| {
        let token = token.to_lowercase();
        (posix_spelling
            && (token == "--recursive" || (token.starts_with('-') && token.contains('r'))))
            || token == "/s"
    })
}

fn match_verb(tokens: &[String]) -> Option<(&'static str, &'static str)> {
    let verb = bare_command_name(tokens.first()?);
    if matches!(verb.as_str(), "rm" | "rmdir") && has_recursive_flag(tokens, &verb) {
        return Some((
            "builtin:recursive-remove",
            "recursive removal (del /s, rd /s, Remove-Item -Recurse …) needs approval",
        ));
    }
    None
}

fn match_segments(segments: &[String], depth: usize) -> Option<(&'static str, &'static str)> {
    for segment in segments {
        let tokens = tokenize(segment);
        let inner = if depth < 2 {
            unwrap_shell_call(&tokens)
        } else {
            None
        };
        if let Some(inner) = inner {
            if let Some(hit) = match_segments(&split_segments(&inner), depth + 1) {
                return Some(hit);
            }
            continue;
        }
        if let Some(hit) = match_verb(&tokens) {
            return Some(hit);
        }
    }
    None
}

/// Built-in structural rules for destructive spellings a glob cannot express.
pub fn match_builtin_destructive_rule(command: &str) -> Option<(&'static str, &'static str)> {
    match_segments(&split_segments(command), 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn default_blacklist() -> Vec<String> {
        DEFAULT_BLACKLIST
            .iter()
            .map(|rule| (*rule).to_owned())
            .collect()
    }

    #[test]
    fn rejects_recursive_remove_and_accepts_git_rm_cached() {
        assert!(evaluate("rm -rf /tmp/x", &default_blacklist(), &[]).is_err());
        assert!(evaluate("rm -fr build", &default_blacklist(), &[]).is_err());
        assert!(evaluate("rm --recursive build", &default_blacklist(), &[]).is_err());
        assert!(evaluate("git rm -r --cached .", &default_blacklist(), &[]).is_ok());
        assert!(evaluate("echo 'rm -rf /'", &default_blacklist(), &[]).is_ok());
    }

    #[test]
    fn sees_through_shell_wrappers_and_segments() {
        for command in [
            "bash -lc 'cd /tmp && rm -rf x'",
            "sh -c 'rm -rf x'",
            "true; rm -rf x",
            "true && rm -rf x",
        ] {
            assert!(
                evaluate(command, &default_blacklist(), &[]).is_err(),
                "{command}"
            );
        }
    }

    #[test]
    fn whitelist_is_required_when_non_empty() {
        let whitelist = vec!["ls *".to_owned()];
        assert!(evaluate("ls -la", &default_blacklist(), &whitelist).is_ok());
        assert!(evaluate("pwd", &default_blacklist(), &whitelist).is_err());
    }
}
