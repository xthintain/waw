# T002: Create Pure-SMIL SVG Preview for Workflows, NodeTree, Netdisk & Design Tree

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `-`

## Goal

Create `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy/05-workflows-trees-netdisk.svg` as a 100% pure-SMIL animated SVG (`viewBox="0 0 1440 860"`, zero `<style>` tags) previewing Workflows LiteGraph fullscreen stage, Engineering NodeTree fullscreen workbench with inline Baidu Netdisk Sync Ring login/sync popover, and Design Tree confirmation/review flow.

## Context

- Workspace: `/home/xthintain/gitRepo/waw`
- Plan reference: `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy/plan/PLAN.md`
- Relevant reference files:
  - `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy/02-holographic-stage.svg` (lines 1-120: fullscreen holographic top-center borderless `60%` breathing tool `description` & scrim pattern)
  - `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy/03-ambient-plugins-workspace.svg` (lines 1-399: mini-popover with top-right `全屏详情` button, Project Switcher, explicit `opacity="0"` phase gating, and non-`(0,0)` cursor motion)
  - `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy/04-action-stream-sync.svg` (lines 1-200: normal chat page with zero top-center text, unboxed `.tool-batch` rows, `.response-body` 3px blue rail, `.ask` composer)

## Owned Paths (Strict Scope)

- Allowed to create/modify:
  - `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy/05-workflows-trees-netdisk.svg`
- Forbidden / Non-goals:
  - Do NOT modify `docx/frontend-design-philosophy.md`, `01`..`04` SVGs, `06-*.svg`, or any source/config files.
  - Do NOT run `git commit`, `git push`, or alter remotes.

## Implementation Steps

1. Inspect the header and timing structure of `03-ambient-plugins-workspace.svg` and `02-holographic-stage.svg` to replicate their exact palette (`#f5f6f8` / `#f8fafc` surfaces, `#1c212b` ink, `#2c5f97` accent, `#3a7bc8 -> #2c5f97 -> #1e4a78` vertical rail, `#22724e` ok, `#9a5b00` warn) and pure-SMIL timing conventions.
2. Author `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy/05-workflows-trees-netdisk.svg` with `viewBox="0 0 1440 860"`, `<title>`, `<defs>`, and **zero `<style>` tags**, implementing a continuous `20s` loop (`repeatCount="indefinite"`) across 4 clean phases:
   - **Phase 1 (`0%`–`24%`, initial `opacity="1"`): 聊天页底座 + `/workflow` 工作流快选小弹窗 + 执行树待确认单行锚点**
     - Normal chat page (NO top-center status text): `.thread-head`, `.user` `#f2f6fb` asymmetric bubble, unboxed `.tool-batch` without leading `●` dots, `.response-body` with left `3px` blue gradient rail, `.ask` composer.
     - Directly above `.ask`: **Execution Tree (Design Tree) single-line unboxed anchor** showing `执行树 · 3/5 已确认 · 1 节点待确认 (awaiting_confirmation)` with SMIL breathing (`0.60 -> 0.18 -> 0.60`) in `#9a5b00` warning tint.
     - Above composer capability button: **`/workflow` 工作流快选小弹窗** listing saved templates (`并行代码审查`, `端到端回归流`), 1-click run, and top-right **`全屏详情`** button (`⤢`) highlighted before expanding.
   - **Phase 2 (`25%`–`49%`, initial `opacity="0"`): 100% 全屏 LiteGraph 工作流全息舞台**
     - Top bar with `↙ 返回对话` and top-center **borderless, dotless `60%` breathing** tool `description`: `workflow::run · 正在执行节点 [3/4] 并发静态扫描与边界检查`.
     - Fullscreen LiteGraph node canvas (`INPUT_TYPES` / `RETURN_TYPES` colored ports, Bezier edges, live active node pulse, bottom inspector/debug strip).
   - **Phase 3 (`50%`–`78%`, initial `opacity="0"`): 全屏工程树 / 节点树工作台 + 右上「网盘同步环」就地登录浮层**
     - Top bar with branch bars (`main`, `feat/holographic`), HEAD `#18`, and top-right **Sync Ring (`NodeTreeVitals`)** transitioning from dashed unauthenticated ring to active sync orb, expanding an inline **Baidu Netdisk Login & Credentials Popover** (`AppKey/SecretKey` + device QR code + fallback auth code — zero Settings page jump).
     - Main area: DAG branch commit graph + node file diff preview (`+14 -9`) + `合并预演` (`NodeTreeMergeSheet` preview pill).
   - **Phase 4 (`79%`–`98%`, initial `opacity="0"`): 执行树 Document 全息审阅 / 打回 / 并行实现舞台**
     - Soft dark scrim (`#0d121a` `0.90` opacity) + centered Document review card (`DesignTreePane`) showing hierarchical `tree(1)` nodes (`├─`, `└─`, `◆ 待确认`), inline section editor (`概述 / 机制 / 策略 / 验收`), dependency chips, and bottom action row (`打回修改 /design-tree/reject` + `启动并行实现`).
   - **Cursor overlay**: `<g transform="translate(720, 480)">` (non-`(0,0)` start & end) animating smoothly across the `/workflow` `全屏详情` button, LiteGraph node, Sync Ring orb, and Design Tree action button.
3. Verify all `<tspan>` inline code fragments avoid manual x-offset collisions and all non-initial phase groups carry explicit XML `opacity="0"`.

## Verification Gate

- `python3 -c "import xml.etree.ElementTree as ET; p='docx/frontend-design-philosophy/05-workflows-trees-netdisk.svg'; s=open(p).read(); assert '<style' not in s.lower(), 'Found <style> tag'; root=ET.parse(p).getroot(); assert root.attrib.get('viewBox')=='0 0 1440 860', root.attrib.get('viewBox'); print('SVG_05_OK', len(s))"` -> expected: exit `0`, prints `SVG_05_OK <bytes>`.
- `python3 -c "s=open('docx/frontend-design-philosophy/05-workflows-trees-netdisk.svg').read(); assert s.count('opacity=\"0\"') >= 3, 'Missing explicit opacity=0 on non-initial phases'; assert 'translate(0, 0)' not in s and 'translate(0,0)' not in s; assert '<animate' in s and '<animateTransform' in s; print('SMIL_05_GATES_OK')"` -> expected: exit `0`, prints `SMIL_05_GATES_OK`.
- `pnpm lint` -> expected: exit `0`.

## Blocker Policy

If blocked by SVG validation errors or ambiguity, stop and return `STATUS: BLOCKED` with exact error output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: `["/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy/05-workflows-trees-netdisk.svg"]`
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
