# 构建 bdy-core 到 dist/（stdio JSON-RPC 纯库入口，CGO 关闭，静态链接）
# Windows 默认 GOOS=windows 产出 dist/bdy-core.exe；$env:GOOS=linux 交叉构建（无后缀，供远端使用）。
# 与 build.sh 语义对齐（镜像），build.sh 保留供 POSIX/CI 使用。
$ErrorActionPreference = 'Stop'

$Root = $PSScriptRoot
# build.sh 同样把 /usr/local/go/bin 补进 PATH；Windows 常见安装目录为 C:\Program Files\Go\bin
$env:PATH = "${env:PATH};C:\Program Files\Go\bin"

New-Item -ItemType Directory -Force -Path (Join-Path $Root 'dist') | Out-Null

# $IsWindows 只有 PowerShell 7+ 定义；Windows PowerShell 5.1 下它是 $null，
# 直接判断会产出 Linux 二进制。先看变量是否存在，再用 $env:OS 兜底。
$onWindows = if (Test-Path Variable:\IsWindows) { $IsWindows } else { $env:OS -eq 'Windows_NT' }
if (-not $env:GOOS) { $env:GOOS = if ($onWindows) { 'windows' } else { 'linux' } }
if (-not $env:GOARCH) { $env:GOARCH = 'amd64' }
$env:CGO_ENABLED = '0'

$Artifact = Join-Path $Root "dist/bdy-core-$($env:GOOS)-$($env:GOARCH)"
if ($env:GOOS -eq 'windows') { $Artifact += '.exe' }
$Final = Join-Path $Root 'dist/bdy-core'
if ($env:GOOS -eq 'windows') { $Final += '.exe' }

Push-Location $Root
try {
    go build -trimpath "-ldflags=-s -w" -o $Artifact ./cmd/bdy-core
} finally {
    Pop-Location
}

Copy-Item -Force $Artifact $Final
Write-Host "built $Final"
