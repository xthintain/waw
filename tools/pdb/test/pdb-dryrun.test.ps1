# pdb-dryrun.test.ps1 — dry-run 数据流验证（spawn→screen→replay 不丢字节）
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\pdb-core.ps1')
. (Join-Path $PSScriptRoot '..\pdb.ps1')
$fail = 0
function Assert-Equal($got, $want, $label) {
  if ("$got" -ne "$want") { Write-Host "FAIL $label : got=$got want=$want"; $script:fail++ }
  else { Write-Host "ok   $label" }
}

# 用真实 node-pty 子进程跑 dry-run 数据流（Windows 本地有 node/pwsh）
# 引号已在 Parse-PdbCommand 剥离：-Command 参数去掉外层双引号后为 `Write-Output 'hello dry'`，
# pwsh -Command "Write-Output 'hello dry'" 可执行并打印 hello dry。
$lines = @('run pwsh -NoProfile -Command "Write-Output ''hello dry''"', 'replay last')
$st = Invoke-PdbDryRun $lines
Assert-Equal $st.mode 'pdb' 'dryrun.ends-pdb'
Assert-Equal $st.lastExit 0 'dryrun.exit0'
if (-not ($st.screen -match 'hello dry')) { Write-Host "FAIL dryrun.screen"; $script:fail++ }
else { Write-Host 'ok   dryrun.screen' }

if ($fail -gt 0) { exit 1 }
Write-Host 'ALL OK'
