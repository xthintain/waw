---
name: waw-spec-research
description: 规格阶段 research（spec-kit）：把 plan 里的每个 NEEDS CLARIFICATION 变成一条可核对的研究结论。
---

# 规格阶段：研究项

进入条件：`scaffoldStep === 'spec-plan'`，plan 的 Technical Context 已列出待定项。
产出 `research.md`——每条研究一项，只写结论与依据，不写实现。

## 输入

```
spec::read { artifact: "plan", section: "technical-context" }
spec::read { artifact: "spec", section: "requirements" }
```

需要确认现状时读代码/文档（`codemap` / `rg`），不要凭印象。

## 写法

每条一节：

```markdown
## R1 · <问题>

- **结论**：<选定的做法>
- **依据**：<代码路径 / 文档 / 实测命令与结果>
- **备选与放弃原因**：<一句话>
- **影响**：<改了 plan/spec 的哪一条>
```

- 结论必须能指导实现；"看情况"不是结论。
- 一个待定项对应一条研究；没有待定项时写一行"无需研究"。
- 查不到证据就保留 `NEEDS CLARIFICATION` 并写清缺什么，不要编。

## 出口

`spec::research { feature, mode: "overwrite", content }`；todo 完成。
