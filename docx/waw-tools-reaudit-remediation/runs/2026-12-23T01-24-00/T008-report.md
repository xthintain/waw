# T008 Report — Windows `path_fence` Edge Cases, `fs::remove` Root Guard & `skill` Containment Hardening

- **Executor**: `Gemini Helium (High)` (`35f81652-eb07-4cf4-acfc-6f2222ada870`)
- **Status**: `DONE`
- **Changed Files**:
  - `D:\workspace\waw\native\waw-tools\src\tools\path_fence.rs`
  - `D:\workspace\waw\native\waw-tools\src\tools\fs.rs`
  - `D:\workspace\waw\native\waw-tools\src\tools\skill.rs`
  - `D:\workspace\waw\tui\src\plugin-hub\skill-book\read.ts`
  - `D:\workspace\waw\tui\test\native-skill-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-tools-parity.test.ts`

## Summary

- `REAUDIT-25`: Expanded `path_fence.rs:is_reserved_windows_device_name` (`CONIN$`, `CONOUT$`, `CLOCK$`, `COM0`/`LPT0`, superscripts `¹`/`²`/`³`), added Windows `\\?\`/`\\?\UNC\` normalization in `within_root` + `paths_equal_canonical`, and strengthened `fs.rs::remove` root equality check against canonicalized paths.
- `REAUDIT-24`: Enforced canonical `skills_dir` containment, case-insensitive Windows book-file checks, and Win32 segment validation identically in `skill.rs` and `tui/src/plugin-hub/skill-book/read.ts`.
- `REAUDIT-32`: Added unit and parity tests covering extended device names, verbatim `\\?\` `within_root`, symlink/junction skill-book escape refusal, and Win32 reserved/alias `file` segment rejection.

## Verification

- `cargo test --manifest-path D:\workspace\waw\native\waw-tools\Cargo.toml -- path_fence skill fs` -> exit `0` (`15 passed; 0 failed`).
- `WAW_TOOLS_BIN=...\target\release\waw-tools.exe` `vitest run test/native-skill-parity.test.ts test/native-tools-parity.test.ts` -> exit `0` (`13 passed`).
