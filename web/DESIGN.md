# DESIGN.md — Chat shell + Sidebar

> Scope: 仅聊天壳与侧栏。不改登录 / 设置 / Models / 工作流页。  
> Intake: Utilitarian dense · Spatial/canvas-first · Workspace switcher · CSS moderate

## Product

Agent 工作台：每个「项目根」= 本地项目根目录（primaryRoot）；对话挂在对应根下；新建对话归属当前选中的项目根。

## Outcome benchmark

- Density / workspace nesting: shadcn sidebar workspace blocks + shadboard chat sidebar persistence
- Canvas feel: message stream as primary plane (IDE-like), not a card stack dashboard
- Avoid VoltAgent cinematic green-on-black (user chose utilitarian, keep warm sand system)

## Principles

- Workspace switcher is the interaction signature
- Message canvas dominates vertical space; chrome is thin and sticky
- No explanatory UI copy
- Dynamic CSS: tokens, fluid spacing, state transitions, reduced-motion; moderate weight

## Tokens (chat shell)

| Token                        | Role                             |
| ---------------------------- | -------------------------------- |
| `--color-ink` / muted        | Primary text                     |
| `--color-panel` / panel-deep | Sidebar plane                    |
| `--color-surface`            | Chat canvas                      |
| `--color-accent`             | Selection / primary actions      |
| `--shell-sidebar-w`          | Fixed sidebar width (~16.5rem)   |
| `--chat-canvas-max`          | Stream column max width (~46rem) |

## Layout

```
┌──────── sidebar ────────┬──────── chat canvas ────────┐
│ brand + actions         │ thin status chrome           │
│ compact nav             │ model / remote / tokens      │
│ ▾ 项目根 (primaryRoot)  │                              │
│   · /path/to/alpha      │     message canvas           │
│     对话…               │     (centered column)        │
│   · /path/to/beta       │                              │
│     对话…               │                              │
│ Archive                 │ composer dock                │
└─────────────────────────┴──────────────────────────────┘
```

## Interaction signature

- 项目根 = primaryRoot；其下挂靠对话树
- 选中项目根 → 新建对话写入该根；点对话自动切到对应根
- Hover/focus/selected states on project rows and threads

## Anti-patterns

- Purple gradients, glow, pill clusters
- Explanatory empty-state essays
- Cards wrapping the whole chat stream
- Soft marketing hero inside chat

## Motion

- 120–180ms opacity/background transitions on selection
- `prefers-reduced-motion: reduce` disables non-essential motion
