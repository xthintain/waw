# T003: Create Pure-SMIL SVG Preview for Capabilities, HITL/Present & Tasks/Plan/Parallel

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `-`

## Goal

Create `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy/06-capabilities-hitl-tasks.svg` as a 100% pure-SMIL animated SVG (`viewBox="0 0 1440 860"`, zero `<style>` tags) previewing: (a) Chat page with unboxed Plan/Goal single-line rail above `.ask`, top-right Tasks/Schedules/Reports micro-counter & right-edge icon-only Parallel rail; (b) Capabilities/Plugins mini-popover (`⚙` inline `PluginSection`) -> `全屏详情` -> Fullscreen Skills (`SKILL.md`), Tool `usage` & GitHub Discover Center; and (c) Fullscreen Holographic HITL/`ui::present` over Frozen Snapshot Scrim with inline permission rule saving.

## Context

- Workspace: `/home/xthintain/gitRepo/waw`
- Plan reference: `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy/plan/PLAN.md`
- Relevant reference files:
  - `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy/01-contextual-settings.svg` (lines 1-231: `.thread-head`, `.user`, `.response-body`, `.ask` composer coordinates and shadows)
  - `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy/02-holographic-stage.svg` (lines 1-200: frozen fullscreen snapshot + dark scrim + centered focus layer)
  - `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy/03-ambient-plugins-workspace.svg` (lines 1-399: mini-popover with `全屏详情` expanding to 3-column fullscreen detail center)

## Owned Paths (Strict Scope)

- Allowed to create/modify:
  - `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy/06-capabilities-hitl-tasks.svg`
- Forbidden / Non-goals:
  - Do NOT modify `docx/frontend-design-philosophy.md`, `01`..`04` SVGs, `05-*.svg`, or any source/config files.
  - Do NOT run `git commit`, `git push`, or alter remotes.

## Implementation Steps

1. Replicate the exact coordinate grid and color palette of `01`/`02`/`03` SVGs (`260` left margin for `920px` chat column, `#f5f6f8` chat surface, `#f2f6fb` user bubble, `#2c5f97` accent, `#3a7bc8 -> #2c5f97 -> #1e4a78` response rail, `#0d121a` scrim).
2. Author `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy/06-capabilities-hitl-tasks.svg` with `viewBox="0 0 1440 860"`, `<title>`, `<defs>`, and **zero `<style>` tags**, implementing a continuous `20s` loop (`repeatCount="indefinite"`) across 4 clean phases:
   - **Phase 1 (`0%`–`24%`, initial `opacity="1"`): 聊天页内嵌轨道与微锚点（无置顶状态字）**
     - `.thread-head` top-right: context meter (`18.4k / 200k 9%`) + borderless **Tasks / Schedules / Reports micro-counter badge** (`2 运行 · 1 定时`) + WAW brand mark (`BrandMark`).
     - Right viewport edge (`x=1412`): **Parallel Sessions minimal micro-dot rail** (`ParallelRail`) showing icon/dots only while unfocused, revealing `2 个并行子会话` label on focus/hover.
     - Directly above `.ask`: **unboxed single-line Plan / Goal / Spec rail** (`阶段 2/3 · 正在校验权限策略 · 4/6`) + composer active-run dual choice (`排队` / `并行`).
     - Expanded lightweight **Tasks & Schedules popover** triggered from the top-right counter badge (showing running background command, next cron countdown, unread report, and `全屏详情` `⤢`).
   - **Phase 2 (`25%`–`49%`, initial `opacity="0"`): 能力与插件快选小弹窗（就地 `⚙` + `全屏详情`）**
     - Compact popover anchored above `.ask` capability button with quick switches for Plugins (`wallpaper`, `remote-agent`), MCP servers (`playwright-mcp`), Builtin Skills, and Kernel Modules (`workflow`, `scheduler`).
     - Installed plugin rows carry an inline **`⚙` button** on the right, popping an inline `PluginSection` mini-sheet without opening any global Settings page.
     - Top-right **`全屏详情`** button (`⤢`) highlighted before expanding.
   - **Phase 3 (`50%`–`74%`, initial `opacity="0"`): 全屏能力、内置 Skill (`SKILL.md`)、工具 `usage` 与 GitHub 生态发现中心**
     - Fullscreen 3-column workshop (`工作台返回 ↙` top-right):
       - Left nav: `内置 Skill (SKILL.md)` · `工具指导 (usage)` · `插件与 MCP` · `内核模块` · `GitHub 生态发现`.
       - Middle pane: split live view showing `SKILL.md` Markdown editor + `AI 润色` + byte meter (`1.8 / 8.0 KB`) alongside `shell::exec` `usage` guidance override badge & GitHub repo fuzzy-search results (`安装 Skill / 注册 MCP`).
       - Right inspector: PAT quota badge (`4982/5000`), repo manifest preview, and instant apply button.
   - **Phase 4 (`75%`–`98%`, initial `opacity="0"`): 全息实景态触发 HITL / `ui::present`（定格快照 + `browser_hide` + 暗化蒙版）**
     - Underlying layer: frozen Browser/Document fullscreen snapshot (`browser_hide` active indicator pill in corner) covered by `#0d121a` (`0.88` opacity) dark scrim.
     - Centered **HITL 审批卡 (`HitlDialog`)** with structured command preview (`pnpm build:waw-tools && ...`), safe default focus on `拒绝`, `允许执行` button, and bottom inline **`记住此类规则 / 权限策略…` (`PermissionPanel` glob rule editor)** (`shellBlacklist` / allow rule chip) + mini thumbnail preview showing `ui::present` gallery card support, returning via `browser_show` as the loop resets.
   - **Cursor overlay**: `<g transform="translate(760, 440)">` (non-`(0,0)` start & end) tracking across the top-right Tasks counter, right-edge Parallel dot, Capabilities `全屏详情` button, Skill editor `AI 润色`, and HITL inline permission rule toggle.
3. Verify all `<tspan>` inline code fragments avoid manual x-offset collisions and all non-initial phase groups carry explicit XML `opacity="0"`.

## Verification Gate

- `python3 -c "import xml.etree.ElementTree as ET; p='docx/frontend-design-philosophy/06-capabilities-hitl-tasks.svg'; s=open(p).read(); assert '<style' not in s.lower(), 'Found <style> tag'; root=ET.parse(p).getroot(); assert root.attrib.get('viewBox')=='0 0 1440 860', root.attrib.get('viewBox'); print('SVG_06_OK', len(s))"` -> expected: exit `0`, prints `SVG_06_OK <bytes>`.
- `python3 -c "s=open('docx/frontend-design-philosophy/06-capabilities-hitl-tasks.svg').read(); assert s.count('opacity=\"0\"') >= 3, 'Missing explicit opacity=0 on non-initial phases'; assert 'translate(0, 0)' not in s and 'translate(0,0)' not in s; assert '<animate' in s and '<animateTransform' in s; print('SMIL_06_GATES_OK')"` -> expected: exit `0`, prints `SMIL_06_GATES_OK`.
- `pnpm lint` -> expected: exit `0`.

## Blocker Policy

If blocked by SVG validation errors or ambiguity, stop and return `STATUS: BLOCKED` with exact error output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: `["/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy/06-capabilities-hitl-tasks.svg"]`
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
