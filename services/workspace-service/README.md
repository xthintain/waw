# workspace-service（预留）

会话 / 项目 / 工具 / 记忆管理服务。

骨架阶段**留空**，不实现，避免提前堆代码。待 agent-service 与 auth-service 闭环稳定、
会话/项目数据模型确定后再填充。

## 规划职责

- 会话（Session）CRUD 与归属隔离
- 项目（Project）组织 agent 与会话
- 工具（Tool）注册与配置
- 记忆（Memory）读写

## 接入时机（按 Q74 计划先行）

1. 确定会话/项目数据模型（与 auth-service User 关联）
2. 设计对 agent-service 的工具调用协议
3. 编排进 docker-compose
4. 经 Nacos 注册服务发现
