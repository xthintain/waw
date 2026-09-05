# 客户端日志闭环与工程树恢复可观测性

## 已实现

- Web 入口安装全局浏览器错误桥接：捕获 `error`、`unhandledrejection` 和资源加载失败，统一写入结构化前端 logger。
- 8787 本地测试编排器显式注入 `VITE_LOG_REPORT_IN_DEV=1`，使 error 在开发验收环境也会上报 `/api/client-logs`；普通 Vite 开发默认仍不上报。
- HTTP requestId 不再写入前端全局可变日志上下文。API 请求、重试和工程树 API 日志都显式携带对应 requestId，避免并发请求串线。
- gateway 客户端日志端点限制为 1--20 条批次、每来源每分钟 60 次；只接受固定字段，限制文本/堆栈长度，删除 URL query/hash 并脱敏 token、secret、password、authorization、cookie 等值。
- 客户端伪造的 userId 不被信任。若 Bearer token 有效，gateway 使用 JWT 推导的用户身份；查询接口仅返回当前登录用户的近期事件。
- 工程树会话恢复现在等待 PG upsert 成功后才记录 `tree.restore.conversation.done` 和 `tree.restore.done`；PG 写入失败或目标会话不存在会让恢复 HTTP 请求失败。

## 已验证

- Web 单测验证未处理 Promise 拒绝进入浏览器 logger。
- Gateway 单测覆盖客户端伪造 userId 覆盖、URL/堆栈脱敏、本人查询和超量批次拒绝。
- Agent 单测覆盖工程树对话导入等待 PG upsert，并将 PG 失败向调用方传播。
- 8787 真实 gateway 验证：客户端 error 可写入并通过 JWT 查询回读，伪造身份没有生效，URL query 与敏感错误字段已脱敏。

## 仍有的跨边界限制

bdy-core 的文件恢复先于 agent-service 对话 PG 持久化。如果后者失败，HTTP 不会报告恢复成功，也不会记录 `tree.restore.done`，但文件恢复可能已经发生。完整原子回滚需要扩展 bdy-core / agent-service 协议为“预检对话持久化或可补偿恢复事务”；本轮没有伪装为已实现。
