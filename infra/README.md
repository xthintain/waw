# infra 基础设施编排

## 跨平台本地开发（推荐，无需 Docker）

核心路径使用仓库内 `@waw/dev-runtime`：本机托管 Postgres 二进制 + 单入口端口。

```bash
pnpm install
pnpm setup
pnpm start:local
# 浏览器打开 http://127.0.0.1:8787/
```

详见根目录 [`README.md`](../README.md)。数据与运行时状态在 `.waw/`（已 gitignore）。

## 可选：Docker 完整基础设施

**仅当**需要 Redis / Nacos / MinIO / Unleash 等扩展组件时启动。注册登录与聊天主路径不依赖它们。

```bash
docker compose -f infra/docker-compose.yml up -d
```

| 组件           | 地址                        |
| -------------- | --------------------------- |
| PostgreSQL     | localhost:5432              |
| Redis          | localhost:6379              |
| Nacos 控制台   | http://localhost:8848/nacos |
| MinIO 控制台   | http://localhost:9001       |
| Unleash 控制台 | http://localhost:4242       |

高级热重载（自备 PG、固定端口）仍可用：

```bash
pnpm dev   # gateway(3000) / agent(3001) / auth(3002) / web(5173)
```

```bash
docker compose -f infra/docker-compose.yml down       # 停止
docker compose -f infra/docker-compose.yml down -v    # 停止并删数据卷
```

## 本机域名部署（Linux：web-agent.x.nova.com）

Nest/Prisma/MCP 不适合打成单文件二进制。生产路径：`pnpm build` → `dist` + **systemd user 服务** + **nginx** 反代。

```bash
pnpm deploy:domain
# 或：bash scripts/deploy-local-domain.sh
```

| 项       | 说明                                                                                                                             |
| -------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 域名     | `/etc/hosts` → `127.0.0.1 web-agent.x.nova.com`（优先于 Clash fake-ip）                                                          |
| 入口     | `https://web-agent.x.nova.com/`（nginx :443；:80 自动跳转）                                                                      |
| TLS      | 部署时 `mkcert` 生成本机信任证书 → `/etc/nginx/ssl/web-agent.x.nova.com/`                                                        |
| 静态     | 发布到 `/var/www/web-agent.x.nova.com`（避免家目录权限导致 nginx 403/500）                                                       |
| `/api`   | → gateway `:3000`                                                                                                                |
| `/agent` | → agent-service WS `:3001`                                                                                                       |
| 服务     | `systemctl --user status waw.target`                                                                                             |
| 数据库   | `waw-postgres.service`（`pnpm db:serve`：嵌入式 `.waw/pg` 或外部 `DATABASE_URL` + schema push）；auth/agent `After=`/`Wants=` 它 |

单元文件在 `infra/systemd/`，nginx 配置在 `infra/nginx/web-agent.x.nova.com.conf`。

仅初始化库（不部署业务）：`pnpm db:init`（一次性）或 `systemctl --user start waw-postgres`。

## Remote agent 冒烟 Pod（minikube）

预装 `waw-remote-agent`，出站 dial 本机 agent-service `/remote-agent`，验证 `GET /remote-agents/online`：

```bash
# 需本机 agent-service:3001 + auth:3002 已起（如 systemctl --user start waw.target）
bash scripts/smoke-remote-agent-pod.sh
```

清单与镜像：`infra/k8s/remote-agent-smoke/`。默认 `agentId=smoke-pod-1`，dial `ws://host.minikube.internal:3001/remote-agent`。

绑定远程后工具面冒烟（DeepSeek 官方模型；含 FS / register_tool / plugin load；跳过 browser）：

```bash
bash scripts/smoke-remote-builtin-tools.sh
```

## 生产镜像构建

各服务有 `Dockerfile`（从仓库根 build）：

```bash
docker build -f services/gateway/Dockerfile -t waw/gateway .
docker build -f services/agent-service/Dockerfile -t waw/agent-service .
docker build -f services/auth-service/Dockerfile -t waw/auth-service .
docker build -f web/Dockerfile -t waw/web .
```
