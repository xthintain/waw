$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
cargo build --release --manifest-path (Join-Path $root 'Cargo.toml')
if ($LASTEXITCODE -ne 0) { throw "cargo build --release failed with exit code $LASTEXITCODE" }
$dist = Join-Path $root 'dist'
New-Item -ItemType Directory -Force -Path $dist | Out-Null
$tmp = Join-Path $dist ".waw-tools.$PID.tmp.exe"
# A running .exe cannot be replaced on Windows; fail with the same advice the
# installer gives instead of leaving a mix of old and new files.
try {
  Copy-Item (Join-Path $root 'target\release\waw-tools.exe') $tmp -Force
  Move-Item $tmp (Join-Path $dist 'waw-tools.exe') -Force
} catch {
  throw "could not replace waw-tools.exe; close WAW and retry: $($_.Exception.Message)"
} finally {
  Remove-Item $tmp -Force -ErrorAction SilentlyContinue
}
Write-Output "built $dist\waw-tools.exe"
