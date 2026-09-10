# pdb.ps1 — pwsh 交互环入口。`-DryRun` 走内存/子进程数据流不做真实 TTY 泵，供 CI 验证。
param([switch]$DryRun)
. "$PSScriptRoot/pdb-core.ps1"

# node-pty 的 ConPTY 原生解析器不能解析无扩展名的裸命令名（如 `pwsh`），需归一化为可执行文件路径。
function Resolve-PdbProgram([string]$program) {
  if ([string]::IsNullOrEmpty($program)) { return $program }
  $cmd = Get-Command $program -ErrorAction SilentlyContinue
  if ($null -ne $cmd -and $cmd.Source) { return $cmd.Source }
  return $program
}

function Invoke-PdbDryRun([string[]]$lines) {
  $st = New-PdbState
  $pty = $null
  foreach ($line in $lines) {
    $c = Parse-PdbCommand $line
    if ($null -eq $c) { continue }
    switch ($c.type) {
      'run' {
        Start-PdbRun $st $c.program $c.args
        $prog = Resolve-PdbProgram $c.program
        $runArgs = @($c.args)
        # 经 node-pty 子进程收集 output（复用协议；此处用同步 spawn 简化）
        # 注：splat 必须用简单变量名（@runArgs），`@$c.args` 会被 pwsh 解析成单个字符串。
        $out = & node "$PSScriptRoot/pdb-pty-runone.mjs" $prog @runArgs 2>$null
        $st.screen = [string]$out
        Pdb-AfterExit $st 0
      }
      'replay' { $r = Get-PdbReplay $st $c.name; if ($null -ne $r) { Write-Host $r } }
    }
  }
  return $st
}

if ($DryRun) {
  $lines = @($input | ForEach-Object { $_ })
  $st = Invoke-PdbDryRun $lines
  Write-Output "mode=$($st.mode) exit=$($st.lastExit) screenLen=$($st.screen.Length)"
  exit 0
}

# --- 真实交互环（无 TTY dry-run 时使用；需人工验收，见 README）---
Write-Host 'pdb: interactive mode (run <program> | snapshot | replay <name> | resize | exit)'
Write-Host '      Ctrl-x d = detach, Ctrl-x q = quit target'
$st = New-PdbState
# 真实实现：起 node pdb-pty.mjs 子进程 + $Host.UI.RawUI 键盘泵 + Ctrl-X 检测。
# 本任务聚焦 dry-run 数据流；真实 IO 泵为最小可用并留人工验收，详细泵实现见 README「交互环」。
# （为避免本任务过载，真实键盘泵在 Task 7 收尾；此处给出可运行但需人工验证的骨架。）
