# 本机部署（Linux · gateway :3000）

本仓库**本地生产部署**由 **gateway 单端口**提供浏览器入口，不经过 nginx、TLS 或域名反代。

## 入口与端口

| 端口     | 服务          | 说明                                                        |
| -------- | ------------- | ----------------------------------------------------------- |
| **3000** | gateway       | **浏览器入口**：静态 SPA + `/api` + 同源 `/agent` WebSocket |
| 3001     | agent-service | 经 gateway 反代；勿作为浏览器主入口                         |
| 3002     | auth-service  | 经 gateway `/api` 访问                                      |
| 5173     | Vite dev      | 仅 `pnpm dev`，与生产部署无关                               |
| 8787     | dev-runtime   | 仅 `pnpm start:local` 单入口，与 systemd 部署无关           |

**打开：** http://127.0.0.1:3000/

前端生产构建（`web/.env.production`）使用同源相对路径：

- `VITE_API_URL=/api`
- WebSocket 默认 `ws://127.0.0.1:3000/agent`（由页面 host 推导，无需单独配置）

## 部署命令

```bash
pnpm deploy:domain
# 或前台：bash scripts/deploy-local-domain.sh
# 或后台：bash scripts/deploy-local-domain-bg.sh
```

后台部署日志：`/tmp/waw-deploy/deploy-run.log`；PID：`/tmp/waw-deploy/deploy.pid`。

## systemd 服务

单元文件：`infra/systemd/` → 安装到 `~/.config/systemd/user/`。

| unit                        | 作用                                            |
| --------------------------- | ----------------------------------------------- |
| `waw-postgres.service`      | 嵌入式 PG + schema（`WAW_FORCE_EMBEDDED_PG=1`） |
| `waw-auth-service.service`  | auth :3002                                      |
| `waw-agent-service.service` | agent :3001                                     |
| `waw-gateway.service`       | gateway :3000，`WEB_DIST=<repo>/web/dist`       |
| `waw.target`                | 聚合上述服务                                    |

```bash
systemctl --user status waw.target
systemctl --user restart waw-gateway waw-agent-service waw-auth-service
journalctl --user -u waw-gateway -u waw-agent-service -u waw-auth-service -n 50 --no-pager
```

运行日志走 **systemd journal**（不依赖 `/tmp/waw-logs`，避免 /tmp 清理后 209 启动失败）。

## 健康检查

```bash
curl -fsS http://127.0.0.1:3000/health
curl -fsS http://127.0.0.1:3001/health
curl -fsS http://127.0.0.1:3002/health
curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3000/
```

## 常见问题

**服务 crash loop（status 209 / STDOUT）**

- 旧版 unit 写 `/tmp/waw-logs/*.log`，/tmp 清理后目录不存在会 209；已改为 `StandardOutput=journal`。
- 处理：`cp infra/systemd/*.service ~/.config/systemd/user/ && systemctl --user daemon-reload && systemctl --user restart waw.target`
- 查日志：`journalctl --user -u waw-gateway -n 50 --no-pager`

**页面 200 但 API/health 超时**

- 多为 gateway SPA hook 与 Nest 路由冲突；查 `/tmp/waw-logs/gateway.log`。
- 确认 `web/dist/index.html` 存在（部署脚本会 `pnpm --filter @waw/web build`）。

**WebSocket 断开**

- 部署会重启 agent-service，刷新页面即可。

## 与开发模式区别

| 模式       | 入口                              | 启动                 |
| ---------- | --------------------------------- | -------------------- |
| 跨平台开发 | http://127.0.0.1:8787/            | `pnpm start:local`   |
| 高级热重载 | http://127.0.0.1:5173/ + 后端端口 | `pnpm dev`           |
| 本机生产   | http://127.0.0.1:3000/            | `pnpm deploy:domain` |

## 容器镜像（可选）

`web/Dockerfile` / 各服务 `Dockerfile` 用于 **K8s / Docker 编排**，与上述 systemd 本机路径独立；本地开发部署**不要**再配置 nginx 站点或 mkcert 证书。
