# pdb.ps1 — pwsh 交互环入口。`-DryRun` 走内存/子进程数据流不做真实 TTY 泵，供 CI 验证。
# 交互模式（人工验收）：起 node pdb-pty.mjs 子进程，`run` 进入透传态，把目标 output 原样写回
# 真实终端、把用户按键转发给目标；Ctrl-X 前缀进入命令态（d=detach / q=quit）。
param([switch]$DryRun)
. "$PSScriptRoot/pdb-core.ps1"

# --- 程序解析 ---

# node-pty 的 ConPTY 原生解析器不能解析无扩展名的裸命令名（如 `pwsh`），需归一化为可执行文件路径。
function Resolve-PdbProgram([string]$program) {
  if ([string]::IsNullOrEmpty($program)) { return $program }
  $cmd = Get-Command $program -ErrorAction SilentlyContinue
  if ($null -ne $cmd -and $cmd.Source) { return $cmd.Source }
  return $program
}

# 生成真正交给 node-pty 的 (program, args)。若解析出 `.cmd`/`.bat` 批处理（如 npm shim），
# node-pty 无法直接 spawn，改为经 `cmd.exe /c` 包裹，否则 `run claude` 这类程序起不来。
# 注意：参数名不能叫 `$args`（与 PowerShell 自动变量冲突导致数组不绑定），故用 `$cmdArgs`。
function Get-PdbSpawnCommand([string]$program, [string[]]$cmdArgs) {
  $resolved = Resolve-PdbProgram $program
  if ([string]::IsNullOrEmpty($resolved)) { $resolved = $program }
  $ext = [System.IO.Path]::GetExtension($resolved).ToLower()
  if ($ext -eq '.cmd' -or $ext -eq '.bat') {
    return @{ Program = $env:ComSpec; Args = @('/c', $resolved) + @($cmdArgs) }
  }
  return @{ Program = $resolved; Args = @($cmdArgs) }
}

# --- Dry-run（CI / 无 TTY）：经 pdb-pty-runone.mjs 收集原始字节，不做真实泵 ---

function Invoke-PdbDryRun([string[]]$lines) {
  $st = New-PdbState
  foreach ($line in $lines) {
    $c = Parse-PdbCommand $line
    if ($null -eq $c) { continue }
    switch ($c.type) {
      'run' {
        Start-PdbRun $st $c.program $c.args
        $spawn = Get-PdbSpawnCommand $c.program $c.args
        $runArgs = @($spawn.Args)
        $out = & node "$PSScriptRoot/pdb-pty-runone.mjs" $spawn.Program @runArgs 2>$null
        $st.screen = [string]$out
        Pdb-AfterExit $st $LASTEXITCODE
      }
      'replay' { $r = Get-PdbReplay $st $c.name; if ($null -ne $r) { Write-Host $r } }
    }
  }
  return $st
}

# --- 真实交互环（人工验收）---

function Start-PdbChild {
  $node = (Get-Command node -ErrorAction Stop).Source
  if ([string]::IsNullOrEmpty($node)) { throw 'pdb: node not found' }
  $psi = [System.Diagnostics.ProcessStartInfo]::new()
  $psi.FileName = $node
  $psi.Arguments = ('"{0}"' -f (Join-Path $PSScriptRoot 'pdb-pty.mjs'))
  $psi.WorkingDirectory = $PSScriptRoot
  $psi.UseShellExecute = $false
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.CreateNoWindow = $true
  $p = [System.Diagnostics.Process]::new()
  $p.StartInfo = $psi
  if (-not $p.Start()) { throw 'pdb: failed to start node pdb-pty.mjs' }
  return $p
}

# 后台 runspace 持续读子进程 stdout（JSON-Lines），把 `output` 入队、把 `exit/error/spawned/...`
# 落到同步 hashtable 标志位；主线程在透传态消费队列并转发用户按键。
function Start-PdbOutputPump($child, $sync) {
  $rs = [runspacefactory]::CreateRunspace()
  $rs.Open()
  $ps = [powershell]::Create()
  $ps.Runspace = $rs
  [void]$ps.AddScript({
    param($child, $sync)
    try {
      $reader = $child.StandardOutput
      while ($true) {
        $line = $reader.ReadLine()
        if ($null -eq $line) { break }
        if ([string]::IsNullOrWhiteSpace($line)) { continue }
        $doc = $null
        try { $doc = [System.Text.Json.JsonDocument]::Parse($line) } catch { continue }
        $root = $doc.RootElement
        $type = $root.GetProperty('type').GetString()
        switch ($type) {
          'output'  { $sync.queue.Enqueue($root.GetProperty('data').GetString()) }
          'spawned' { $sync.spawned = $true; $sync.exited = $false }
          'exit'    { $sync.exitCode = $root.GetProperty('code').GetInt32(); $sync.exited = $true }
          'killed'  { $sync.exited = $true }
          'error'   { $sync.spawnError = $root.GetProperty('message').GetString(); $sync.exited = $true }
          'resized' { $sync.resizedCols = $root.GetProperty('cols').GetInt32(); $sync.resizedRows = $root.GetProperty('rows').GetInt32(); $sync.resized = $true }
        }
        $doc.Dispose()
      }
    } catch {
      $sync.pumpError = [string]$_
    } finally {
      $sync.crashed = $true
    }
  }).AddArgument($child).AddArgument($sync)
  $handle = $ps.BeginInvoke()
  return @{ rs = $rs; ps = $ps; handle = $handle }
}

# 向 node 子进程写一条 JSON-Lines 消息。
function Send-PdbMsg($child, [hashtable]$msg) {
  if ($null -eq $child -or $child.HasExited) { return }
  try {
    $child.StandardInput.WriteLine(($msg | ConvertTo-Json -Compress))
    $child.StandardInput.Flush()
  } catch { }
}

function Send-PdbSpawn($child, [string]$program, [string[]]$cmdArgs, [int]$cols, [int]$rows) {
  $spawn = Get-PdbSpawnCommand $program $cmdArgs
  Send-PdbMsg $child @{ type = 'spawn'; program = $spawn.Program; args = @($spawn.Args); cols = $cols; rows = $rows }
}

function Send-PdbInput($child, [string]$data) {
  if ([string]::IsNullOrEmpty($data)) { return }
  Send-PdbMsg $child @{ type = 'input'; data = $data }
}

function Send-PdbResize($child, [int]$cols, [int]$rows) {
  Send-PdbMsg $child @{ type = 'resize'; cols = $cols; rows = $rows }
}

function Send-PdbKill($child) {
  Send-PdbMsg $child @{ type = 'kill' }
}

# 把一次按键翻译成投给目标的原始字节（方向键/制表/回车/退格 → 对应转义，其余 → 其字符）。
function ConvertTo-PdbKeyBytes($k) {
  $esc = [char]27
  if ($k.Character -eq [char]0) {
    switch ([int]$k.VirtualKeyCode) {
      37 { return "$esc[D" }
      38 { return "$esc[A" }
      39 { return "$esc[C" }
      40 { return "$esc[B" }
      36 { return "$esc[H" }
      35 { return "$esc[F" }
      33 { return "$esc[5~" }
      34 { return "$esc[6~" }
      46 { return "$esc[3~" }
      default { return '' }
    }
  }
  switch ([int]$k.Character) {
    13  { return "`r" }
    10  { return "`r" }
    9   { return "`t" }
    27  { return $esc }
    8   { return [string][char]0x7f }
    127 { return [string][char]0x7f }
    default {
      if ([int]$k.Character -ge 1) { return [string]$k.Character }
      return ''
    }
  }
}

# 退出 alt-screen 并重绘 pdb 自身页面（避免目标 alt-screen 吞掉 pdb 的 UI）。
function Invoke-PdbRestoreScreen {
  $esc = [char]27
  [Console]::Out.Write("$esc[?1049l$esc[2J$esc[H")
  [Console]::Out.Flush()
}

function Invoke-PdbReplay($st, [string]$name) {
  $r = Get-PdbReplay $st $name
  if ($null -eq $r) { Write-Host "pdb: no snapshot: $name"; return }
  $esc = [char]27
  [Console]::Out.Write("$esc[2J$esc[H")
  [Console]::Out.Write($r)
  [Console]::Out.Flush()
  Write-Host ''
  Write-Host "pdb: replay '$name' — press any key to return"
  [void]$Host.UI.RawUI.ReadKey([System.Management.Automation.Host.ReadKeyOptions]::NoEcho)
  Invoke-PdbRestoreScreen
}

# 杀掉目标后等它确实退出（或超时），避免残留 pty / 迟到的 exit 事件污染下一次 run。
# 先等 `exited`（killed 已回执），再等被 kill 的 pty 的异步 onExit（{exit} 事件）落地、
# exitCode 就绪——否则其迟到的 exit 可能在下次 run 的 spawned 之后才置位 exited，
# 用旧目标的退出码误杀新目标。
function Wait-PdbDead($sync) {
  $t0 = (Get-Date)
  while (-not $sync.exited -and -not $sync.crashed -and ((Get-Date) - $t0).TotalSeconds -lt 2) {
    Start-Sleep -Milliseconds 20
  }
  $t1 = (Get-Date)
  while ($null -eq $sync.exitCode -and -not $sync.crashed -and ((Get-Date) - $t1).TotalSeconds -lt 1) {
    Start-Sleep -Milliseconds 20
  }
}

# Ctrl-X 前缀后的命令态：d=detach、q=quit，其它一律回到透传态。
# 需循环跳过 key-up 事件（Ctrl-X 松开时 Character 仍为 0x18），直到读到 key-down 的 d/q。
# 返回 `@{ action; key }`：action 为 detach/quit/resume，key 为用户在 Ctrl-X 之后实际按下的键，
# 以便 resume 时转发真实按键而非 0x18 字节。
function Invoke-PdbCtrlXCommand {
  Write-Host ''
  Write-Host 'pdb: [d]etach  [q]uit target  (other=resume)'
  $opt = [System.Management.Automation.Host.ReadKeyOptions]::NoEcho
  $k = $Host.UI.RawUI.ReadKey($opt)
  while (-not $k.KeyDown) { $k = $Host.UI.RawUI.ReadKey($opt) }
  if ([int]$k.Character -eq [int][char]'d') { return @{ action = 'detach'; key = $k } }
  if ([int]$k.Character -eq [int][char]'q') { return @{ action = 'quit'; key = $k } }
  return @{ action = 'resume'; key = $k }
}

# 透传态：读子进程 output 原样写回 + 转发按键；Ctrl-X 进入命令态；目标退出/spawn 失败即返回。
function Invoke-PdbPassThrough($child, $sync, $st) {
  $sync.spawned = $false
  $sync.exited = $false
  $sync.spawnError = $null
  $sync.exitCode = $null
  $sync.crashed = $false
  $sync.pumpError = $null
  $d = $null
  while ($sync.queue.TryDequeue([ref]$d)) { }
  Send-PdbSpawn $child $st.program $st.args $st.cols $st.rows
  try { [Console]::TreatControlCAsInput = $true } catch { }
  try {
    $opt = [System.Management.Automation.Host.ReadKeyOptions]::NoEcho
    while ($true) {
      $item = $null
      while ($sync.queue.TryDequeue([ref]$item)) {
        if (-not $sync.paused) { [Console]::Out.Write($item) }
        $st.screen += $item
      }
      if ($sync.crashed -or $child.HasExited) { return 'child' }
      if ($null -ne $sync.spawnError) { return 'error' }
      if ($sync.exited) { return 'exit' }
      try {
        if ($Host.UI.RawUI.KeyAvailable) {
          $k = $Host.UI.RawUI.ReadKey($opt)
          if (-not $k.KeyDown) { continue }
          if ([int]$k.Character -eq 0x18) {
            $r = Invoke-PdbCtrlXCommand
            if ($r.action -eq 'detach') { Send-PdbKill $child; Wait-PdbDead $sync; return 'detach' }
            if ($r.action -eq 'quit') { Send-PdbKill $child; Wait-PdbDead $sync; return 'quit' }
            # resume：转发用户实际按下的键，绝不转发 0x18（Ctrl-X）字节
            $k = $r.key
          }
          $bytes = ConvertTo-PdbKeyBytes $k
          if ($bytes) { Send-PdbInput $child $bytes }
        } else {
          Start-Sleep -Milliseconds 5
        }
      } catch {
        Start-Sleep -Milliseconds 20
      }
    }
  } finally {
    try { [Console]::TreatControlCAsInput = $false } catch { }
  }
}

function Invoke-PdbInteractive {
  $st = New-PdbState
  # 初始 pty 尺寸取当前终端；`resize` 命令会覆盖为下一次 spawn 的尺寸。
  try {
    $ws = $Host.UI.RawUI.WindowSize
    if ($null -ne $ws -and $ws.Width -gt 0 -and $ws.Height -gt 0) { $st.cols = $ws.Width; $st.rows = $ws.Height }
  } catch { }
  $hist = [System.Collections.Generic.List[string]]::new()
  $child = $null
  $pump = $null
  try {
    Write-Host 'pdb: interactive mode (run <program> | snapshot | replay <name> | resize | exit)'
    Write-Host '      Ctrl-x d = detach, Ctrl-x q = quit target'
    $child = Start-PdbChild
    $sync = [hashtable]::Synchronized(@{
      queue = [System.Collections.Concurrent.ConcurrentQueue[string]]::new()
      spawned = $false; exited = $false; exitCode = $null
      spawnError = $null; crashed = $false; pumpError = $null
      resized = $false; resizedCols = $null; resizedRows = $null; paused = $false
    })
    $pump = Start-PdbOutputPump $child $sync
    while ($true) {
      if ($st.mode -eq 'run') {
        $r = Invoke-PdbPassThrough $child $sync $st
        switch ($r) {
          'detach' {
            Pdb-Detach $st
            Invoke-PdbRestoreScreen
            Write-Host 'pdb: detached (screen retained)'
          }
          'quit' {
            Pdb-AfterExit $st $null
            Invoke-PdbRestoreScreen
            Write-Host 'pdb: target quit'
          }
          'exit' {
            Pdb-AfterExit $st $sync.exitCode
            Invoke-PdbRestoreScreen
            Write-Host "pdb: target exited ($($sync.exitCode))"
          }
          'error' {
            $msg = $sync.spawnError
            $sync.spawnError = $null
            Pdb-Detach $st
            Invoke-PdbRestoreScreen
            Write-Host "pdb: error: $msg"
          }
          'child' {
            Invoke-PdbRestoreScreen
            Write-Host 'pdb: pty backend exited'
            Pdb-Detach $st
            try { $child.Kill() } catch { }
            if ($null -ne $pump) {
              try { $pump.ps.Stop(); $pump.ps.Dispose(); $pump.rs.Dispose() } catch { }
            }
            try {
              $child = Start-PdbChild
              $pump = Start-PdbOutputPump $child $sync
            } catch {
              Write-Host 'pdb: cannot restart backend; exiting'
              break
            }
          }
        }
      } else {
        Write-Host -NoNewline 'pdb> '
        $line = Read-Host
        if ($null -eq $line) { break }
        $line = $line.Trim()
        if ([string]::IsNullOrEmpty($line)) { continue }
        $c = Parse-PdbCommand $line
        if ($null -eq $c) { continue }
        $hist.Add($line)
        switch ($c.type) {
          'run' { Start-PdbRun $st $c.program $c.args }
          'snapshot' {
            Save-PdbSnapshot $st $c.name
            $sn = $c.name; if ([string]::IsNullOrEmpty($sn)) { $sn = 'last' }
            Write-Host "pdb: snapshot '$sn' saved (screenLen=$($st.screen.Length))"
          }
          'replay' { Invoke-PdbReplay $st $c.name }
          'resize' {
            $m = [regex]::Match($c.spec, '^(\d+)\s*x\s*(\d+)$')
            if ($m.Success) {
              $st.cols = [int]$m.Groups[1].Value
              $st.rows = [int]$m.Groups[2].Value
              # 仅在确有运行中目标时立即推尺寸（detach/quit 已杀目标，pdb> 下通常无 live pty）
              if ($st.mode -eq 'run') { Send-PdbResize $child $st.cols $st.rows }
              Write-Host "pdb: resize $($st.cols)x$($st.rows) (applied to next spawn)"
            } else {
              Write-Host "pdb: invalid resize spec: $($c.spec) (use <cols>x<rows>)"
            }
          }
          'pause'  { $sync.paused = $true;  Write-Host 'pdb: output paused' }
          'resume' { $sync.paused = $false; Write-Host 'pdb: output resumed' }
          'history' { foreach ($h in $hist) { Write-Host $h } }
          'exit' {
            Send-PdbKill $child
            Write-Host 'pdb: bye'
            return
          }
          default { Write-Host "pdb: $($c.message)" }
        }
      }
    }
  } finally {
    # 先关 stdin / kill 子进程，让其 stdout EOF 解开 pump 的阻塞读，再 Stop 后台 runspace，
    # 否则 `$pump.ps.Stop()` 会因 ReadLine 阻塞而挂起。
    if ($null -ne $child) {
      try { $child.StandardInput.Close() } catch { }
      try { $child.Kill() } catch { }
    }
    Start-Sleep -Milliseconds 50
    if ($null -ne $pump) {
      try { $pump.ps.Stop(); $pump.ps.Dispose(); $pump.rs.Dispose() } catch { }
    }
  }
}

if ($DryRun) {
  $lines = @($input | ForEach-Object { $_ })
  $st = Invoke-PdbDryRun $lines
  Write-Output "mode=$($st.mode) exit=$($st.lastExit) screenLen=$($st.screen.Length)"
  exit 0
}

# 仅当被直接执行（而非被测试 dot-source）时才进入交互环；dot-source 时跳过以去掉横幅副作用。
if ($MyInvocation.InvocationName -ne '.') {
  Invoke-PdbInteractive
}
