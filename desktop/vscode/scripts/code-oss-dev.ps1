<#
  Code-OSS web-agent dev 实例启动/重启脚本

  与 code.bat 的差异：
  - 先杀掉旧实例（仅限 desktop\vscode 路径下的 Code 进程）
  - 注入全部 dev 环境变量（VSCODE_DEV / WAW_REPO_ROOT 等，见下）
  - 运行时 stdout/stderr 一律重定向到 .build\run-logs\ 时间戳日志文件，不落终端
  - 等待 CDP(9222) 就绪后报告 PID 与日志路径

  用法:
    pwsh -NoProfile -ExecutionPolicy Bypass -File scripts\code-oss-dev.ps1 [-NoKill]
#>
[CmdletBinding()]
param(
	# 不杀现有实例：仅在没有实例时启动
	[switch]$NoKill
)

$ErrorActionPreference = 'Stop'

$codeRoot = Split-Path -Parent $PSScriptRoot        # desktop\vscode
# web-agent 仓库根：布局为 <repo>/desktop/vscode，需上提两级；用 .git 目录兜底校验
$repoRoot = Split-Path -Parent (Split-Path -Parent $codeRoot)
if (-not (Test-Path (Join-Path $repoRoot '.git'))) {
	Write-Error "未找到仓库根(无 .git): $repoRoot"
	exit 1
}
$exe = Join-Path $codeRoot '.build\electron\Code - OSS.exe'

if (-not (Test-Path $exe)) {
	# 与 code.bat 一致：缺产物时先跑 preLaunch（拉 Electron、编译内置扩展）。
	Write-Host "未找到 Electron 可执行文件，先运行 preLaunch 准备产物…"
	Push-Location $codeRoot
	try {
		node build/lib/preLaunch.ts
	} finally {
		Pop-Location
	}
	if ($LASTEXITCODE -ne 0 -or -not (Test-Path $exe)) {
		Write-Error "preLaunch 未产出 Electron 可执行文件: $exe"
		exit 1
	}
}

# 1) 杀旧实例（访问受保护进程的 .Path 会抛异常，逐个容错）
if (-not $NoKill) {
	$old = Get-Process -ErrorAction SilentlyContinue | Where-Object {
		try { $_.Path -and $_.Path -like "*$codeRoot*" } catch { $false }
	}
	if ($old) {
		$old | Stop-Process -Force -ErrorAction SilentlyContinue
		Write-Host "已停止旧实例: $($old.Count) 个进程"
		Start-Sleep -Seconds 2
	}
}

# 2) 注入 dev env（与 code.bat 相同 + web-agent 专属）
$env:VSCODE_DEV = '1'
$env:NODE_ENV = 'development'
$env:VSCODE_CLI = '1'
$env:ELECTRON_ENABLE_LOGGING = '1'
$env:ELECTRON_ENABLE_STACK_DUMPING = '1'
$env:WAW_REPO_ROOT = $repoRoot
$env:VSCODE_SKIP_PRELAUNCH = '1'

# 3) 日志文件：每次启动新建，时间戳命名
$logDir = Join-Path $codeRoot '.build\run-logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$outLog = Join-Path $logDir "code-oss-$stamp.out.log"
$errLog = Join-Path $logDir "code-oss-$stamp.err.log"

# 4) 启动（stdout/stderr 重定向到文件，不落终端）
# 用户目录跟随当前用户；写死 Administrator 会让其他账号直接起不来。
$userDataDir = Join-Path $env:USERPROFILE '.vscode-oss-dev'
$launchArgs = @(
	$codeRoot,
	'--disable-extension=vscode.vscode-api-tests',
	"--user-data-dir=$userDataDir",
	'--remote-debugging-port=9222'
)
# Start-Process -ArgumentList 只是用空格拼接、不加引号；逐个加引号，仓库路径含空格时
# 参数才不会被拆开。
$argLine = ($launchArgs | ForEach-Object { '"' + ($_ -replace '"', '\"') + '"' }) -join ' '
$p = Start-Process -FilePath $exe -ArgumentList $argLine -RedirectStandardOutput $outLog -RedirectStandardError $errLog -PassThru

Write-Host "PID: $($p.Id)"
Write-Host "stdout -> $outLog"
Write-Host "stderr -> $errLog"

# 5) 等待 CDP 就绪
$ready = $false
foreach ($i in 1..40) {
	try {
		$r = Invoke-WebRequest -Uri 'http://127.0.0.1:9222/json' -UseBasicParsing -TimeoutSec 2
		if ($r.StatusCode -eq 200) { $ready = $true; break }
	} catch { }
	Start-Sleep -Seconds 1
}
if ($ready) {
	Write-Host "CDP 就绪 (http://127.0.0.1:9222)"
} else {
	Write-Warning "CDP 未就绪，请查看日志: $errLog"
}
