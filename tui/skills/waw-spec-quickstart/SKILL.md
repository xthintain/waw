---
name: waw-spec-quickstart
description: 规格阶段 quickstart（spec-kit）：写一条最小可跑的验证路径，供 implement/verify 直接复跑。
---

# 规格阶段：快速验证路径

进入条件：`scaffoldStep === 'spec-plan'`，plan 的目录与接口已定。
产出 `quickstart.md`——实现完成后照着跑，就能确认这个 feature 真的可用。

## 写什么

1. **前置**：依赖安装、环境变量、本地服务、测试数据准备。
2. **命令**：一步一步，复制即可执行；写真实路径与真实命令。
3. **预期**：每步应看到的输出/状态码/日志关键字。
4. **清理**：跑完怎么恢复环境（删数据、停服务）。
5. **失败时看哪里**：日志位置、常见错误与含义。

## 硬规则

- 只写已经确认存在的命令与路径；不确定的先跑一遍或标 `NEEDS CLARIFICATION`。
- 不写"启动服务后访问页面"这种无法判定的步骤。
- 验证路径要覆盖 spec 的 P1 验收场景，不追求面面俱到。

## 出口

`spec::quickstart { feature, mode: "overwrite", content }`；todo 完成。
