# 安全审计修复（工程计划，Q74 / scaffold problem）

- 分支：`feature/e2b-sandbox-tool`
- 状态：进行中

## 1. 稳定复现与现象记录（reproduce）

- 现象：`pnpm audit --prod` 报告 **13 个漏洞**（4 moderate / 8 high / 1 critical）。
- 根因路径：
  - `services__auth-service>bcrypt>@mapbox/node-pre-gyp>tar@^6.2.1` → node-tar 多个 CVE（任意文件覆盖、路径穿越、解压 DoS 等，含 critical）。
  - `services__agent-service>@nestjs/platform-* > find-my-way` → HTTP2 DDoS（<=9.6.0）。
- 复现命令：`pnpm audit --prod`。

## 2. 假设与排除顺序（hypothesize）

- 假设：通过 pnpm `overrides` 强制升级被依赖的 `tar` / `find-my-way` 到已修补版本即可消除漏洞，且不影响运行时行为（这些是间接依赖，API 兼容）。
- 排除：是否需改源码 / 升级 bcrypt —— 不需要，间接依赖 override 即可。

## 3. 收集证据（evidence）

- `node-pre-gyp@1.0.11` 依赖 `tar@^6.1.11`（实际解析 tar@6.2.1，多处 CVE 未修）。
- 当前 lock 中已有 `tar@7.5.22`（其它依赖用），说明 tar@7 兼容。
- 审计结果（修复前）列出受影响包与修补版本。

## 4. 最小修复（fix）

- 已在 `pnpm-workspace.yaml` 添加：
  ```yaml
  overrides:
    'tar@>=6.0.0 <7.5.21': '^7.5.22'
    'find-my-way@<9.6.1': '^9.6.1'
  ```
- `pnpm install` 重装。

## 5. 回归验证（regression）

- [x] `pnpm audit --prod` → No known vulnerabilities found。
- [x] auth-service / agent-service / gateway typecheck 通过。
- [ ] 完整 build + 相关测试通过。

## 6. 简要复盘（postmortem）

- 根因：间接依赖（bcrypt 的安装工具链）长期未升级，node-tar 累积多个 CVE。
- 修复：pnpm overrides 统一提升，零源码改动，安全且最小。
- 建议：CI 定期 `pnpm audit`；升级 bcrypt 到不再依赖旧 node-pre-gyp 的版本（后续可做）。
