# pdb — pwsh + node-pty 交互调试环境

给交互式 CLI（如 `claude`）一个 ConPTY，实时看到整屏「页面」、键盘直通、原始字节快照/回放。

## 安装

```

cd tools/pdb && npm install # 安装 node-pty（需 VS build tools / node-gyp）

```

## 运行

```

pwsh ./tools/pdb/pdb.ps1

```

## 命令（pdb> 提示）

- `run <prog> [args…]` — 启动交互式程序进透传态
- `snapshot [name]` — 把当前屏幕存为标签快照（默认 last）
- `replay <name|last>` — 重放原始字节重建整屏
- `resize <cols>x<rows>` — 改变 pty 尺寸
- `pause` / `resume` — 暂停/恢复输出转发
- `history` / `exit`

## 透传态按键

- 键盘/方向键/滚轮直通目标程序
- `Ctrl-x d` — detach（回 pdb>，屏幕保留）
- `Ctrl-x q` — quit 目标并回 pdb>

## Dry-run（CI / 无显示）

```

echo "run pwsh -NoProfile -Command 'hello dry'" | pwsh ./tools/pdb/pdb.ps1 -DryRun

```

## 测试

```

cd tools/pdb && npm test # pdb-pty 协议单测
pwsh -NoProfile -File test/pdb-core.test.ps1 # pdb-core 纯函数
pwsh -NoProfile -File test/pdb-dryrun.test.ps1 # dry-run 数据流

```

## 验收清单

1. `run claude` 整屏出现、键盘可交互
2. `Ctrl-x d` 回 pdb>，`replay last` 整屏重现
3. `run pwsh` 起交互 pwsh 页面，`exit` 正常回 pdb>
4. `resize 120x40` 生效
5. `run nope` 单行错误回执不崩溃
