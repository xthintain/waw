//! Native `code::syntax`.
//!
//! The TS tool stays the definition and the reference implementation. This
//! module mirrors its file walk, language table, diagnostic shape and error
//! strings using native tree-sitter grammars. Lua is the one deliberate
//! exception: the TS side uses `luaparse`, whose diagnostics do not have a
//! native equivalent, so the handler returns a marker and `native-runtime.ts`
//! re-runs the whole call through the TS tool.

use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};

use serde_json::{json, Map, Value};
use tree_sitter::{Language, Node, Parser};

use crate::shell::is_cancelled;
use crate::tools::result::{js_string, ToolResult};

pub const TS_FALLBACK: &str = "__waw_native_syntax_ts_fallback__";
const MAX_FILES: usize = 40;
const MAX_ERRORS: usize = 40;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Lang {
    Rust,
    Go,
    Python,
    Ts,
    Js,
    Java,
    Cpp,
    C,
    Csharp,
    Lua,
}

const LANGS: [Lang; 10] = [
    Lang::Rust,
    Lang::Go,
    Lang::Python,
    Lang::Ts,
    Lang::Js,
    Lang::Java,
    Lang::Cpp,
    Lang::C,
    Lang::Csharp,
    Lang::Lua,
];

impl Lang {
    fn name(self) -> &'static str {
        match self {
            Lang::Rust => "rust",
            Lang::Go => "go",
            Lang::Python => "python",
            Lang::Ts => "ts",
            Lang::Js => "js",
            Lang::Java => "java",
            Lang::Cpp => "cpp",
            Lang::C => "c",
            Lang::Csharp => "csharp",
            Lang::Lua => "lua",
        }
    }

    fn from_name(raw: &str) -> Option<Self> {
        LANGS.into_iter().find(|lang| lang.name() == raw)
    }

    fn extensions(self) -> &'static [&'static str] {
        match self {
            Lang::Rust => &[".rs"],
            Lang::Go => &[".go"],
            Lang::Python => &[".py"],
            Lang::Ts => &[".ts", ".tsx", ".mts", ".cts"],
            Lang::Js => &[".js", ".jsx", ".mjs", ".cjs"],
            Lang::Java => &[".java"],
            Lang::Cpp => &[".cpp", ".cc", ".cxx", ".hpp", ".hh", ".hxx"],
            Lang::C => &[".c", ".h"],
            Lang::Csharp => &[".cs"],
            Lang::Lua => &[".lua"],
        }
    }

    fn matches_file(self, path: &Path) -> bool {
        let ext = extension(path);
        if self.extensions().contains(&ext.as_str()) {
            return true;
        }
        self == Lang::Cpp && ext == ".h"
    }

    fn language(self, path: &Path) -> Option<Language> {
        match self {
            Lang::Rust => Some(tree_sitter_rust::LANGUAGE.into()),
            Lang::Go => Some(tree_sitter_go::LANGUAGE.into()),
            Lang::Python => Some(tree_sitter_python::LANGUAGE.into()),
            Lang::Ts => {
                if extension(path) == ".tsx" {
                    Some(tree_sitter_typescript::LANGUAGE_TSX.into())
                } else {
                    Some(tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into())
                }
            }
            Lang::Js => Some(tree_sitter_javascript::LANGUAGE.into()),
            Lang::Java => Some(tree_sitter_java::LANGUAGE.into()),
            Lang::Cpp => Some(tree_sitter_cpp::LANGUAGE.into()),
            Lang::C => Some(tree_sitter_c::LANGUAGE.into()),
            Lang::Csharp => Some(tree_sitter_c_sharp::LANGUAGE.into()),
            Lang::Lua => None,
        }
    }
}

pub fn run(args: &Value, workspace_root: &Path) -> ToolResult {
    let raw_path = arg_text(args.get("path"));
    if raw_path.is_empty() {
        return ToolResult::error("path required");
    }
    let lang_raw = arg_text(args.get("language"));
    let forced = if lang_raw.is_empty() {
        None
    } else {
        match Lang::from_name(&lang_raw) {
            Some(lang) => Some(lang),
            None => {
                return ToolResult::error(format!(
                    "unsupported language: {lang_raw} (use {})",
                    LANGS.map(Lang::name).join("|")
                ))
            }
        }
    };
    let resolved = match resolve_path(workspace_root, &raw_path) {
        Ok(path) => path,
        Err(reason) => return ToolResult::error(reason),
    };
    let mut files = Vec::new();
    let mut truncated = false;
    if let Err(reason) = collect_files(&resolved, forced, &mut files, &mut truncated) {
        return ToolResult::error(reason);
    }
    if files.is_empty() {
        let mut payload = Map::new();
        payload.insert("ok".into(), json!(false));
        payload.insert("filesChecked".into(), json!(0));
        payload.insert("diagnostics".into(), json!([]));
        payload.insert(
            "error".into(),
            json!(format!(
                "no supported source files ({})",
                LANGS.map(Lang::name).join("/")
            )),
        );
        return ToolResult::json_error(&Value::Object(payload));
    }
    // Lua is parsed by luaparse in TS; there is no byte-for-byte native peer.
    let has_lua = files.iter().any(|file| match forced {
        Some(lang) => lang == Lang::Lua,
        None => detect(file) == Some(Lang::Lua),
    });
    if has_lua {
        return ToolResult::text(TS_FALLBACK);
    }

    let mut diagnostics: Vec<Value> = Vec::new();
    let mut missing: Vec<String> = Vec::new();
    let mut checked = 0usize;
    for file in &files {
        if is_cancelled() {
            break;
        }
        let lang = forced
            .or_else(|| detect(file))
            .expect("collected file has a language");
        let text = match fs::read(file) {
            Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
            Err(err) => {
                missing.push(format!(
                    "{}: {}",
                    file_string(file),
                    io_error_text(&err, file, "open")
                ));
                continue;
            }
        };
        let Some(language) = lang.language(file) else {
            return ToolResult::text(TS_FALLBACK);
        };
        let Some(found) = parse_file(language, file, &text) else {
            return ToolResult::text(TS_FALLBACK);
        };
        checked += 1;
        diagnostics.extend(found);
    }

    let ok = missing.is_empty() && !diagnostics.iter().any(is_error_diag);
    let mut payload = Map::new();
    payload.insert("ok".into(), json!(ok));
    payload.insert("filesChecked".into(), json!(checked));
    payload.insert("truncated".into(), json!(truncated));
    if !missing.is_empty() {
        payload.insert("missingCheckers".into(), json!(missing));
    }
    payload.insert("diagnostics".into(), Value::Array(diagnostics));
    let value = Value::Object(payload);
    if ok {
        ToolResult::json(&value)
    } else {
        ToolResult::json_error(&value)
    }
}

fn is_error_diag(diag: &Value) -> bool {
    diag.get("severity").and_then(Value::as_str) == Some("error")
}

fn parse_file(language: Language, file: &Path, text: &str) -> Option<Vec<Value>> {
    let mut parser = Parser::new();
    parser.set_language(&language).ok()?;
    let tree = parser.parse(text, None)?;
    let mut out = Vec::new();
    collect_errors(tree.root_node(), file, text.as_bytes(), &mut out);
    Some(out)
}

fn collect_errors(node: Node, file: &Path, source: &[u8], out: &mut Vec<Value>) {
    if out.len() >= MAX_ERRORS {
        return;
    }
    if node.is_error() || node.is_missing() {
        let text = node.utf8_text(source).unwrap_or("");
        let snippet = truncate_utf16(&collapse_whitespace(text), 48);
        let message = if node.is_missing() {
            format!("missing {}", node.kind())
        } else if snippet.is_empty() {
            "syntax error".to_string()
        } else {
            format!(
                "syntax error near {}",
                serde_json::to_string(&snippet).unwrap_or_else(|_| "\"\"".into())
            )
        };
        let start = node.start_position();
        let mut diag = Map::new();
        diag.insert("file".into(), json!(file_string(file)));
        diag.insert("line".into(), json!(start.row + 1));
        diag.insert("column".into(), json!(start.column + 1));
        diag.insert("severity".into(), json!("error"));
        diag.insert("message".into(), json!(message));
        diag.insert("source".into(), json!("tree-sitter"));
        diag.insert("backend".into(), json!("parser"));
        out.push(Value::Object(diag));
    }
    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        collect_errors(child, file, source, out);
    }
}

fn collapse_whitespace(text: &str) -> String {
    let mut out = String::new();
    let mut in_space = false;
    for ch in text.chars() {
        if ch.is_whitespace() {
            if !in_space {
                out.push(' ');
                in_space = true;
            }
        } else {
            out.push(ch);
            in_space = false;
        }
    }
    out
}

fn truncate_utf16(text: &str, max: usize) -> String {
    let mut out = String::new();
    let mut units = 0;
    for ch in text.chars() {
        let width = ch.len_utf16();
        if units + width > max {
            break;
        }
        out.push(ch);
        units += width;
    }
    out
}

fn collect_files(
    target: &Path,
    forced: Option<Lang>,
    files: &mut Vec<PathBuf>,
    truncated: &mut bool,
) -> Result<(), String> {
    let meta = fs::metadata(target).map_err(|err| io_error_text(&err, target, "stat"))?;
    if meta.is_file() {
        let detected = detect(target);
        let matched = match forced {
            Some(lang) => lang.matches_file(target),
            None => detected.is_some(),
        };
        if matched {
            files.push(target.to_path_buf());
        }
        return Ok(());
    }
    walk(target, forced, files, truncated);
    Ok(())
}

fn walk(dir: &Path, forced: Option<Lang>, files: &mut Vec<PathBuf>, truncated: &mut bool) {
    if files.len() >= MAX_FILES {
        *truncated = true;
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if files.len() >= MAX_FILES {
            *truncated = true;
            return;
        }
        let path = entry.path();
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        let name = entry.file_name().to_string_lossy().to_string();
        if kind.is_dir() {
            if SKIP_DIR_NAMES.contains(&name.as_str())
                || name == "coverage"
                || name.starts_with('.')
            {
                continue;
            }
            walk(&path, forced, files, truncated);
        } else if kind.is_file() {
            if detect(&path).is_none() {
                continue;
            }
            if forced.is_some_and(|lang| !lang.matches_file(&path)) {
                continue;
            }
            files.push(path);
        }
    }
}

const SKIP_DIR_NAMES: [&str; 10] = [
    "node_modules",
    "dist",
    ".git",
    "target",
    "vendor",
    "__pycache__",
    ".turbo",
    ".codemap",
    "build",
    "out",
];

fn detect(path: &Path) -> Option<Lang> {
    let ext = extension(path);
    LANGS
        .into_iter()
        .find(|lang| lang.extensions().contains(&ext.as_str()))
}

fn extension(path: &Path) -> String {
    path.extension()
        .map(|ext| format!(".{}", ext.to_string_lossy().to_lowercase()))
        .unwrap_or_default()
}

fn file_string(path: &Path) -> String {
    path.to_string_lossy().to_string()
}

fn arg_text(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => String::new(),
        Some(value) => js_string(value).trim().to_string(),
    }
}

fn resolve_path(root: &Path, raw: &str) -> Result<PathBuf, String> {
    if cfg!(not(windows)) && (is_windows_drive(raw) || is_windows_unc(raw)) {
        return Err(format!("path escapes workspace root: {raw}"));
    }
    let cwd = std::env::current_dir().map_err(|err| err.to_string())?;
    let base = normalize(if root.is_absolute() {
        root.to_path_buf()
    } else {
        cwd.join(root)
    });
    let target = Path::new(raw);
    let abs = normalize(if target.is_absolute() {
        target.to_path_buf()
    } else {
        base.join(target)
    });
    if !abs.starts_with(&base) {
        return Err(format!(
            "path escapes workspace root: {}",
            file_string(&abs)
        ));
    }
    Ok(abs)
}

fn normalize(path: PathBuf) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

fn is_windows_drive(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'/' || bytes[2] == b'\\')
}

fn is_windows_unc(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    bytes.len() >= 3
        && (bytes[0] == b'\\' || bytes[0] == b'/')
        && (bytes[1] == b'\\' || bytes[1] == b'/')
        && bytes[2] != b'\\'
        && bytes[2] != b'/'
}

fn io_error_text(err: &io::Error, path: &Path, op: &str) -> String {
    let code = match err.kind() {
        io::ErrorKind::NotFound => "ENOENT",
        io::ErrorKind::PermissionDenied => "EACCES",
        io::ErrorKind::AlreadyExists => "EEXIST",
        io::ErrorKind::InvalidInput => "EINVAL",
        io::ErrorKind::IsADirectory => "EISDIR",
        io::ErrorKind::NotADirectory => "ENOTDIR",
        _ => "EIO",
    };
    let message = match err.kind() {
        io::ErrorKind::NotFound => "no such file or directory",
        io::ErrorKind::PermissionDenied => "permission denied",
        io::ErrorKind::AlreadyExists => "file already exists",
        io::ErrorKind::InvalidInput => "invalid argument",
        io::ErrorKind::IsADirectory => "illegal operation on a directory",
        io::ErrorKind::NotADirectory => "not a directory",
        _ => "i/o error",
    };
    format!("{code}: {message}, {op} '{}'", file_string(path))
}
