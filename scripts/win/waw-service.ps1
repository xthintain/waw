# WAW Windows 服务管理：注册/注销开机自启计划任务，启动/停止/状态
# 用法（pwsh）：
#   pwsh -File scripts/win/waw-service.ps1 register    # 注册登录自启（默认动作）
#   pwsh -File scripts/win/waw-service.ps1 unregister  # 注销自启
#   pwsh -File scripts/win/waw-service.ps1 start|stop|status
param([ValidateSet('register', 'unregister', 'start', 'stop', 'status')] [string]$Action = 'register')

$ErrorActionPreference = 'Stop'
$TaskName = 'WAW-Agent-Stack'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$Vbs = Join-Path $Root 'scripts\win\run-hidden.vbs'
$PidFile = Join-Path $Root 'logs\win\waw-service.pid'

switch ($Action) {
  'register' {
    schtasks /Create /TN $TaskName /SC ONLOGON /TR "wscript.exe //B `"$Vbs`"" /F | Out-Null
    Write-Host "已注册计划任务 $TaskName（登录时自启）"
  }
  'unregister' {
    schtasks /Delete /TN $TaskName /F | Out-Null
    Write-Host "已注销计划任务 $TaskName"
  }
  'start' {
    schtasks /Run /TN $TaskName | Out-Null
    Write-Host "已触发 $TaskName"
  }
  'stop' {
    schtasks /End /TN $TaskName 2>$null | Out-Null
    if (Test-Path $PidFile) {
      $pid_ = [int](Get-Content $PidFile)
      taskkill /PID $pid_ /T /F 2>$null | Out-Null
      Remove-Item $PidFile -ErrorAction SilentlyContinue
    }
    Write-Host "已停止服务进程树"
  }
  'status' {
    schtasks /Query /TN $TaskName
    foreach ($port in 3000, 3001, 3002, 8080) {
      $up = (Test-NetConnection -ComputerName 127.0.0.1 -Port $port -InformationLevel Quiet -WarningAction SilentlyContinue)
      Write-Host ("port {0}: {1}" -f $port, $(if ($up) { 'LISTENING' } else { 'down' }))
    }
  }
}
