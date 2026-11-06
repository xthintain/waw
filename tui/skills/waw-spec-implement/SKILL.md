---
name: waw-spec-implement
description: 规格阶段 implement（spec-kit）：按 tasks.md 逐项实现、勾选、每阶段过 checkpoint；不跳阶段、不顺手扩范围。
---

# 规格阶段：实现

进入条件：`scaffoldStep === 'spec-implement'`，analyze 无阻塞项。

## 开局检查

- `spec::read { artifact: "tasks" }` 拿完整清单（这一本通常值得整篇）。
- checklist / contracts 有就按需读对应节。
- 若任务里引用的依赖或路径与仓库现状不符，先停下来改 tasks.md，不要边做边改口径。

## 执行规则

1. **按阶段推进**：Phase 1 → 2 → 用户故事分组；前一阶段 checkpoint 没过，不开下一阶段。
2. **一次一项**：做完一项立刻在 `tasks.md` 把 `[ ]` 改成 `[x]`（用
   `spec::write` 的 section 替换，或直接编辑该行），再开下一项。
3. **测试优先**：spec 要求测试的任务，先写测试并确认失败，再实现。
4. **最小改动**：只改任务点名的文件；需要扩大范围时先更新 tasks.md 并说明原因。
5. **每项可验证**：任务完成前跑对应的最小验证（单测 / 类型检查 / 手动命令），
   把结果记在该任务行旁或 todo 完成依据里。
6. **不伪造完成**：失败就如实记录，修不了就换方案或回上一步，不要勾掉。

## 与仓库规则的关系

根 `CLAUDE.md` / `AGENTS.md` 的硬规则（分层、命名、日志、验证门槛）优先于本清单；
两者冲突时按更严格者执行，并在 plan 里记一笔。

## 出口

tasks.md 全勾选、checkpoint 全过 → `stage: "verify"`；todo 完成。
