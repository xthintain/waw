# bdy-core

本仓库内嵌的百度网盘时间线库（Go 模块名仍为 `baiduyunStorage`）。**没有 CLI。**

agent-service 以子进程 spawn `dist/bdy-core`，经 stdin/stdout 长度前缀 JSON-RPC 调用：

- 工程树：`tree.init/status/add/snapshot/list/switch/checkout`
- 网盘：`netdisk.status/auth.begin/poll/import/sync.flush`

工作副本就是用户工作区 `primaryRoot`（其下 `.bdynd/`）。配置在项目 `.waw/bdy/config.json`（`BDY_CONFIG_HOME`）。

构建：`bash native/bdy-core/build.sh` 或仓库根 `pnpm build:bdy-core`。
