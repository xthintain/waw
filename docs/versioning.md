# 版本规范（SemVer）

唯一权威：**`vX.Y.Z` git tag**。没有 tag 时回退到根 `package.json` 的版本作为首个基线。
版本号不是手填的——由 `scripts/version.mjs` 按 Conventional Commits（Q13，本仓库已强制）计算。

## 递增规则

| 提交内容                                                            | 递增   | 示例            |
| ------------------------------------------------------------------- | ------ | --------------- |
| `type!:` 或 footer `BREAKING CHANGE:`                               | MAJOR  | `0.2.0 → 1.0.0` |
| `feat:`                                                             | MINOR  | `0.2.0 → 0.3.0` |
| `fix:`                                                              | PATCH  | `0.2.0 → 0.2.1` |
| 其它（docs / chore / refactor / test / style / ci / perf / revert） | 不发版 | —               |

这是 SemVer 2.0.0 本身（MAJOR＝不兼容变更，MINOR＝向后兼容的新功能，PATCH＝向后兼容的修复）。
0.x 只是「初始开发期」的标示，不改变递增规则；出现破坏性变更时仍然进入 1.0.0。
`docs/` `chore:` 等提交不会单独触发发版，它们随下一次 feat/fix 一起发布。

## 一次发版

```bash
pnpm version:show     # 当前版本、上一 tag 以来的提交分类、下一版本
pnpm version:bump     # 把下一版本写入全部 manifest（不提交）
git add -A && git commit -m "chore(release): vX.Y.Z"
pnpm version:tag      # 打 vX.Y.Z 注释 tag（要求工作区干净）
git push origin main --follow-tags
```

`pnpm release` 是 `bump + tag` 的合并命令（发版前要求工作区干净，提交由人做）。

## 同步范围

`scripts/version.mjs` 一次写入：根 `package.json`、`web`、`tui`、`services/*`、`packages/*`、
`desktop/agent-desktop/package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`，
以及 `Cargo.lock` 里本包自己的条目。

**为什么必须一起写**：桌面壳的「关于」读 `package.json`（Vite 注入 `__APP_VERSION__`），
窗口/安装清单读 `tauri.conf.json`，宿主 bundle 读 `tui/package.json`。只改一处会让前端、
Tauri 清单、宿主三者各报一个版本——正是 2026-11-09 稳定性审计的 F-03。

提交身份（commit sha）不塞进版本号：它已经由 `~/.local/share/waw/install.json` 的
`commit` 与 `sha256` 记录，SemVer 的 build metadata 不承担这个职责。

## 已知边界

- `desktop/` 下两个子项目（`agent-desktop`、`backend`）都不进根 workspace，不参与产品版本；
  `desktop/backend` 还是尚不可运行的拆分。
- `tui` 欢迎页的 `v0.1.99` 是演示回放里的历史行（`EmptyState.tsx`），不是运行时版本；
  真实版本以 `tui/package.json` 为准。
- 首次发版：仓库此前没有 tag，全部 444 个提交按一次 release 计算（215 feat / 123 fix /
  0 breaking），因此 `0.1.0 → 0.2.0`，tag `v0.2.0`。
