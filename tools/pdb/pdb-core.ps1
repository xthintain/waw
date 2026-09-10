# pdb-core.ps1 — 纯逻辑（命令解析/快照存取/状态机），无 TTY，可无 Pester 自含断言。
function Parse-PdbCommand([string]$line) {
  $line = $line.Trim()
  if ([string]::IsNullOrEmpty($line)) { return $null }
  $parts = [System.Collections.Generic.List[string]]::new()
  $cur = ''
  $inQ = $false
  foreach ($ch in $line.ToCharArray()) {
    if ($ch -eq '"') { $inQ = -not $inQ }
    elseif ($ch -eq ' ' -and -not $inQ) {
      if ($cur) { $parts.Add($cur); $cur = '' }
    }
    else { $cur += $ch }
  }
  if ($cur) { $parts.Add($cur) }
  $cmd = $parts[0].ToLower()
  switch ($cmd) {
    'run' {
      if ($parts.Count -lt 2) { return [pscustomobject]@{ type = 'error'; message = 'run requires a program' } }
      return [pscustomobject]@{ type = 'run'; program = $parts[1]; args = @($parts | Select-Object -Skip 2) }
    }
    'snapshot' { return [pscustomobject]@{ type = 'snapshot'; name = if ($parts.Count -gt 1) { $parts[1] } else { '' } } }
    'replay'   { return [pscustomobject]@{ type = 'replay';   name = if ($parts.Count -gt 1) { $parts[1] } else { '' } } }
    'resize'   { return [pscustomobject]@{ type = 'resize';   spec = if ($parts.Count -gt 1) { $parts[1] } else { '' } } }
    'pause'    { return [pscustomobject]@{ type = 'pause' } }
    'resume'   { return [pscustomobject]@{ type = 'resume' } }
    'history'  { return [pscustomobject]@{ type = 'history' } }
    'exit'     { return [pscustomobject]@{ type = 'exit' } }
    default    { return [pscustomobject]@{ type = 'unknown'; message = "unknown command: $cmd" } }
  }
}

function New-PdbState {
  return [pscustomobject]@{
    mode = 'pdb'
    program = $null
    screen = ''
    snapshots = @{}
    paused = $false
    args = @()
    lastExit = $null
    cols = 80
    rows = 24
  }
}

function Add-PdbOutput($state, [string]$data) {
  $state.screen += $data
}

function Save-PdbSnapshot($state, [string]$name) {
  if ([string]::IsNullOrEmpty($name)) { $name = 'last' }
  $state.snapshots[$name] = $state.screen
}

function Get-PdbReplay($state, [string]$name) {
  if ([string]::IsNullOrEmpty($name)) { $name = 'last' }
  if ($name -eq 'last') { return $state.screen }
  if ($state.snapshots.ContainsKey($name)) { return $state.snapshots[$name] }
  return $null
}

function Start-PdbRun($state, [string]$program, [string[]]$cmdArgs) {
  $state.mode = 'run'
  $state.program = $program
  $state.args = @($cmdArgs)
  $state.screen = ''
}

function Pdb-Detach($state) {
  $state.mode = 'pdb'
}

function Pdb-AfterExit($state, $code) {
  $state.mode = 'pdb'
  $state.lastExit = $code
}
