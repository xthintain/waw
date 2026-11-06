---
name: waw-spec-tasks
description: 规格阶段 tasks（spec-kit）：把计划拆成按用户故事分组、带编号与并行标记、每项可独立验收的任务清单。
---

# 规格阶段：任务拆分

进入条件：`scaffoldStep === 'spec-tasks'`，plan（及按需的 data-model/contracts）已就绪。
产出 `tasks.md`——实现阶段的唯一执行清单。

## 输入（按需，读节不读篇）

```
spec::read { artifact: "plan", section: "technical-context" }
spec::read { artifact: "plan", section: "project-structure" }
spec::read { artifact: "spec", section: "user-scenarios-testing" }
spec::read { artifact: "data-model" }
spec::index { feature }     // 看 contracts 有没有内容
```

## 组织方式

按阶段分组，组内按依赖排序：

1. **Phase 1 Setup**：目录、依赖、配置、lint/test 骨架。
2. **Phase 2 Foundational**：所有故事都依赖的基础（schema、路由、日志、错误处理）。
   **此阶段完成前不开工任何用户故事。**
3. **Phase 3+ 每个用户故事一组**：P1 在前，标注 🎯 MVP；组内按
   "测试（若 spec 要求）→ 数据 → 服务 → 接口 → 接线" 排。
4. **Phase 末 Checkpoint**：写明这一组做完可以独立验证什么。

## 任务行格式

```
- [ ] T012 [P] [US1] 在 services/api/src/x.controller.ts 实现 Y
```

- `T###` 全局递增、不重复；`[P]` 仅当与其它任务不同文件且无依赖；
  `[USn]` 对应 spec 的用户故事。
- 每条写**确切文件路径**，动词开头，粒度是一轮可完成、可验证的改动。
- 测试任务：spec 明确要求测试时才加，且排在对应实现之前；用例编号来自
  `spec::tests` 写出的 `tests.md`（先写用例，再排实现任务）。
- 依赖关系写进描述（`依赖 T012`），不要靠顺序暗示。

## 自检

- 每个 `FR-###` / `SC-###` 至少被一个任务覆盖；没有任务对应的需求回到 spec 处理。
- P1 的任务集合单独完成时就是一个可交付的 MVP。
- 没有"优化一下""完善相关逻辑"这种不可验收的条目。

## 出口

`spec::tasks { mode: "overwrite", content }`；测试用例用 `spec::tests` 单独写；todo 完成。
