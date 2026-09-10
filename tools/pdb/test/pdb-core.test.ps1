# pdb-core 纯函数自含断言（不依赖 Pester）
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\pdb-core.ps1')
$fail = 0
function Assert-Equal($got, $want, $label) {
  if ("$got" -ne "$want") { Write-Host "FAIL $label : got=$got want=$want"; $script:fail++ }
  else { Write-Host "ok   $label" }
}

$c = Parse-PdbCommand 'run claude'
Assert-Equal $c.type 'run' 'run.type'
Assert-Equal $c.program 'claude' 'run.program'
Assert-Equal $c.args.Count 0 'run.args-empty'

$c2 = Parse-PdbCommand 'run pwsh -NoProfile -Command "x"'
Assert-Equal $c2.program 'pwsh' 'run2.program'
Assert-Equal $c2.args.Count 3 'run2.args-count'

Assert-Equal (Parse-PdbCommand 'snapshot my' ).type 'snapshot' 'snap.type'
Assert-Equal (Parse-PdbCommand 'snapshot my' ).name 'my' 'snap.name'
Assert-Equal (Parse-PdbCommand 'replay last').type 'replay' 'replay.type'
Assert-Equal (Parse-PdbCommand 'resize 120x40').type 'resize' 'resize.type'
Assert-Equal (Parse-PdbCommand 'exit').type 'exit' 'exit.type'
Assert-Equal (Parse-PdbCommand 'run').type 'error' 'run-noargs.error'
Assert-Equal (Parse-PdbCommand 'bogus').type 'unknown' 'unknown'
Assert-Equal (Parse-PdbCommand '   ').type $null 'blank.null'

$st = New-PdbState
Add-PdbOutput $st 'abc'
Add-PdbOutput $st 'def'
Assert-Equal $st.screen 'abcdef' 'screen.append'
Save-PdbSnapshot $st 's1'
$st2 = New-PdbState
Add-PdbOutput $st2 'xyz'
Assert-Equal (Get-PdbReplay $st 's1') 'abcdef' 'replay.snapshot'
Assert-Equal (Get-PdbReplay $st 'last') 'abcdef' 'replay.last-uses-current'

$st = New-PdbState
Start-PdbRun $st 'claude' @('--version')
Assert-Equal $st.mode 'run' 'start.mode'
Assert-Equal $st.program 'claude' 'start.program'
Add-PdbOutput $st 'abc'
Pdb-Detach $st
Assert-Equal $st.mode 'pdb' 'detach.mode'
Assert-Equal $st.screen 'abc' 'detach.retains-screen'
Start-PdbRun $st 'pwsh' @()
Pdb-AfterExit $st 3
Assert-Equal $st.mode 'pdb' 'exit.mode'
Assert-Equal $st.lastExit 3 'exit.code'

if ($fail -gt 0) { exit 1 }
Write-Host "ALL OK"
