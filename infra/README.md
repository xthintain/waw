# infra 基础设施编排

## 开发环境一键启动

```bash
docker compose -f infra/docker-compose.yml up -d
```

启动：PostgreSQL / Redis / Nacos / MinIO / Unleash。

服务与前端**不**进 compose（用 `pnpm dev` 本机跑，享热重载 + 断点调试）：

```bash
pnpm dev   # 并行启动 gateway(3000) / agent-service(3001) / auth-service(3002) / web(5173)
```

各控制台：

| 组件           | 地址                        |
| -------------- | --------------------------- |
| PostgreSQL     | localhost:5432              |
| Redis          | localhost:6379              |
| Nacos 控制台   | http://localhost:8848/nacos |
| MinIO 控制台   | http://localhost:9001       |
| Unleash 控制台 | http://localhost:4242       |

## 生产镜像构建

各服务有 `Dockerfile`（从仓库根 build）：

```bash
docker build -f services/gateway/Dockerfile -t waw/gateway .
docker build -f services/agent-service/Dockerfile -t waw/agent-service .
docker build -f services/auth-service/Dockerfile -t waw/auth-service .
docker build -f web/Dockerfile -t waw/web .
```

> 生产镜像细化（`pnpm deploy` 精简产物层、多平台构建、健康检查）留待部署阶段按 Q74 计划推进。

## 停止 / 清理

```bash
docker compose -f infra/docker-compose.yml down       # 停止
docker compose -f infra/docker-compose.yml down -v    # 停止并删数据卷
```
