# @waw/dev-runtime

跨平台本地编排：嵌入式 Postgres + 多服务子进程 + 单入口 HTTP/WS 反代。

```bash
pnpm setup
pnpm start:local   # http://127.0.0.1:8787/
pnpm stop:local

# 仅数据库（域名部署 / systemd）
pnpm db:init       # 一次性 ensure + push
pnpm db:serve      # 常驻（waw-postgres.service）
```

详见仓库根 README。
