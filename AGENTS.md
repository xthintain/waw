# 全局规则（WebUI AI Agent 工作区）

本文件为 Agent 在本工作区执行任务时必须遵守的硬性规则，与 `CLAUDE.md` 一起注入每轮上下文。

## 问题排查铁律（必须遵守）

**禁止简单归责**：遇到 Bug / 异常 / 行为不符时，不得凭表面现象或单一文件臆断结论，不得把问题轻率归咎于「没上线」「缓存」「前端状态」「配置」等单一原因。

**必须遵循完整排查链路**：

1. **先定性，再定位**：明确「现象 → 期望行为」的差距，列出所有可能环节。
2. **查依赖关系（codemap 优先）**：对相关文件先跑 codemap（`codemap --deps` / `codemap --importers <file> --depth 2`），确认调用链、依赖流、谁依赖谁，绘制完整链路再动手。
3. **沿链路逐层核实**：从数据源头到最终展示，逐层核对每个环节的输入/输出、状态转换、事件流，定位真正的断点或根本原因。
4. **用证据支撑结论**：每个结论必须有代码事实 / 日志 / 数据佐证；不确定就先查，不臆测。
5. **修复后验证根因是否消失**：修复后复现原场景，确认根因确实被消除，而非掩盖表面。

## 上下文/运行态相关排查要求

- 上下文用量（usedTokens/limitTokens）、运行态（运行中/已结束/中断）、会话状态等跨前后端链路的问题，**必须同时检查服务端（agent-service 事件/落盘/压缩）与前端（事件分发/状态 store/缓存）两侧**，不能只在一侧找原因。
- 配置来源（模型上下文上限、压缩阈值）以用户实际配置（DB llm-hub / env）为准，不得假设默认值。

## 本机部署与端口（必须遵守）

本地**生产部署**入口为 **http://127.0.0.1:3000/**，由 **gateway 单端口**提供 SPA、`/api`、同源 `/agent` WebSocket。**不使用 nginx、TLS、80/443/8090 或域名反代。**

| 端口     | 服务          | 角色                              |
| -------- | ------------- | --------------------------------- |
| **3000** | gateway       | 浏览器唯一入口                    |
| 3001     | agent-service | 内部；WS 经 gateway `/agent` 反代 |
| 3002     | auth-service  | 内部；经 gateway `/api`           |
| 5173     | Vite          | 仅 `pnpm dev`                     |
| 8787     | dev-runtime   | 仅 `pnpm start:local`             |

- 部署命令：`pnpm deploy:domain` 或 `bash scripts/deploy-local-domain-bg.sh`（用户**明确说部署**时才执行）。
- 部署详情与排障：[`docs/deploy-local.md`](docs/deploy-local.md)。
- 前端生产 env：`VITE_API_URL=/api`；WS 走同源 `/agent`，**不要**写 `https://` 或独立 nginx 端口。
- gateway 静态目录：`WEB_DIST=<repo>/web/dist`（systemd unit 已配置）。

## 服务运维（必须遵守）

- 服务由 **systemd user** 托管：`waw-postgres`、`waw-auth-service`、`waw-agent-service`、`waw-gateway`（见 `infra/systemd/`）。
- 运行日志：`journalctl --user -u waw-gateway -u waw-agent-service -u waw-auth-service`（unit 用 journal，不依赖 `/tmp/waw-logs`）。
- 状态检查：`systemctl --user status waw.target`；健康：`curl http://127.0.0.1:3000/health`。
- **禁止**在排查「服务未启动」时假设是旧 nginx/证书问题；先查 systemd status 与 journal。

## 测试环境与前端验证（必须遵守）

- **测试环境常开**：本地测试环境入口 `http://127.0.0.1:8787`（`pnpm start:local` 启动、`pnpm stop:local` 停止、`pnpm status:local` 查状态），作为前端/联调默认验证环境，不主动停掉。
- **涉及项目改动，特别是前端，必须先在测试环境真实验证**：任何前端/交互/布局改动，改完必须在 8787 测试环境用浏览器（playwright）实际打开验证，确认现象符合预期后才算完成；不得只凭构建通过或代码审查下结论。
- **验证要「看位置」，不能只看有没有**：用浏览器截图 + OCR/读图时，不仅要确认图形/文字「是否出现」，还要确认其**几何位置**（是否在视口内、是否居中、是否被裁剪/溢出/遮挡）。优先用 `browser_evaluate` 读取 `getBoundingClientRect` 量化各关键区块与元素的 left/right/top/bottom，并与视口尺寸比对，越界元素集合必须为空。
- 测试环境注意：`start:local` 的 agent-service 跑 dist 产物，后端改动后需重建（`pnpm --filter @waw/agent-service build`）再重启；前端 dev 端口 18173 由 orchestrator 管理，`pnpm dev` 的热重载端口 5173 仅用于独立开发。
- 部署纪律见 `CLAUDE.md`：用户明确说「部署/deploy」时才执行 `scripts/deploy-local-domain-bg.sh`，部署会重启 agent-service 断开当前 WebSocket。

## 其他约定

- 工具调用、文件读写、部署纪律、计划先行等见 `CLAUDE.md`；与本文件冲突时以更严格者为准。
