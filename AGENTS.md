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
- 运行日志：`/tmp/waw-logs/{gateway,agent,auth}.log`。若 `/tmp` 被清理导致服务 **209/STDOUT** 启动失败，先 `mkdir -p /tmp/waw-logs` 再 restart。
- 状态检查：`systemctl --user status waw.target`；健康：`curl http://127.0.0.1:3000/health`。
- **禁止**在排查「服务未启动」时假设是旧 nginx/证书问题；先查 systemd status 与上述日志目录。

## 其他约定

- 工具调用、文件读写、部署纪律、计划先行等见 `CLAUDE.md`；与本文件冲突时以更严格者为准。
