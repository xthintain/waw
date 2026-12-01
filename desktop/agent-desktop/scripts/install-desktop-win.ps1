<#
  Windows 安装脚本（install-local.sh 的对应物）

  做什么：
  - 准备运行时：自包含 TUI 宿主 bundle（~/.local/share/waw/host）与 extras
    （bdy-core.exe / waw-remote-agent.exe，~/.local/share/waw/extras；不带插件）
  - 构建并复制 WAW.exe 到 %LOCALAPPDATA%\Programs\WAW
  - 在开始菜单创建快捷方式

  宿主查找顺序（src-tauri/src/tui_host.rs）：WAW_HOST_BUNDLE → 数据目录/家目录下的
  waw/host → WAW_REPO_ROOT → 编译期路径 → 从 exe 向上找。安装版走 bundle。

  用法：
    pwsh -NoProfile -ExecutionPolicy Bypass -File scripts\install-desktop-win.ps1
    ... -SkipBuild      已有 target\release\WAW.exe，只安装
    ... -SkipExtras     不重建 Go 二进制/插件（需要已安装过）
    ... -SkipBundle     不重打自包含宿主（需要已安装过）
#>
[CmdletBinding()]
param(
	[switch]$SkipBuild,
	[switch]$SkipExtras,
	[switch]$SkipBundle
)

$ErrorActionPreference = 'Stop'

$desktopRoot = Split-Path -Parent $PSScriptRoot          # desktop\agent-desktop
$builtExe = Join-Path $desktopRoot 'src-tauri\target\release\WAW.exe'
$installDir = Join-Path $env:LOCALAPPDATA 'Programs\WAW'
$installExe = Join-Path $installDir 'WAW.exe'

function Invoke-In([string]$dir, [scriptblock]$action) {
	Push-Location $dir
	try { & $action } finally { Pop-Location }
}

# 已有的目标二进制是否比它的输入旧：壳把编译后的前端（dist）打进 exe，
# 所以源码、tauri 配置、图标、Cargo 清单或 dist 的任何一处更新都要重建 ——
# 否则「重新安装」会安静地装回旧壳。显式 -SkipBuild 才跳过这个判断。
function Test-StaleBinary([string]$exe, [string]$root) {
	if (-not (Test-Path $exe)) { return $true }
	$built = (Get-Item $exe).LastWriteTimeUtc
	$inputs = @(
		(Join-Path $root 'src'),
		(Join-Path $root 'public'),
		(Join-Path $root 'src-tauri\src'),
		(Join-Path $root 'src-tauri\icons'),
		(Join-Path $root 'src-tauri\tauri.conf.json'),
		(Join-Path $root 'src-tauri\Cargo.toml'),
		(Join-Path $root 'package.json'),
		(Join-Path $root 'dist\index.html')
	)
	foreach ($input in $inputs) {
		if (-not (Test-Path $input)) { continue }
		$newest = Get-ChildItem $input -Recurse -File -ErrorAction SilentlyContinue |
			Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
		if ($newest -and $newest.LastWriteTimeUtc -gt $built) { return $true }
	}
	return $false
}

# 1) extras：Go 二进制（插件不随包分发）。先于构建，因为 tauri:build 的
#    check-bdy-core 需要 native/bdy-core/dist/bdy-core.exe。
if (-not $SkipExtras) {
	Write-Host '==> 构建并安装 extras（bdy-core / waw-remote-agent；插件不随包分发）'
	Invoke-In $desktopRoot { node scripts/install-extras.mjs }
	if ($LASTEXITCODE -ne 0) { throw 'install-extras 失败' }
}

# 2) 自包含宿主 bundle：安装版靠它启动，不依赖仓库树。
if (-not $SkipBundle) {
	Write-Host '==> 打包自包含 TUI 宿主'
	Invoke-In $desktopRoot { node scripts/pack-tui-host.mjs }
	if ($LASTEXITCODE -ne 0) { throw 'pack-tui-host 失败' }
}

# 3) 桌面壳二进制（--no-bundle：不生成 MSI/NSIS，安装位置由本脚本决定）。
if ($SkipBuild) {
	if (-not (Test-Path $builtExe)) {
		throw "缺少 $builtExe；去掉 -SkipBuild 重新构建"
	}
} elseif (Test-StaleBinary $builtExe $desktopRoot) {
	Write-Host '==> 构建桌面壳（tauri build --no-bundle）'
	Invoke-In $desktopRoot { pnpm tauri:build:bin }
	if ($LASTEXITCODE -ne 0) { throw 'tauri:build:bin 失败' }
}
if (-not (Test-Path $builtExe)) { throw "构建后仍找不到 $builtExe" }

# 4) 复制到用户程序目录。运行中的 exe 不能覆盖，给出明确提示。
New-Item -ItemType Directory -Force -Path $installDir | Out-Null
try {
	Copy-Item -Path $builtExe -Destination $installExe -Force
} catch {
	throw "复制失败：$($_.Exception.Message)（先退出正在运行的 WAW）"
}

# 5) 开始菜单快捷方式
$startMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
New-Item -ItemType Directory -Force -Path $startMenu | Out-Null
$shortcutPath = Join-Path $startMenu 'WAW.lnk'
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $installExe
$shortcut.WorkingDirectory = $installDir
$shortcut.IconLocation = "$installExe,0"
$shortcut.Description = 'WAW desktop'
$shortcut.Save()

Write-Host ''
Write-Host "已安装:    $installExe"
Write-Host "快捷方式:  $shortcutPath"
if (-not $SkipBundle) {
	Write-Host "宿主 bundle: $(Join-Path $env:USERPROFILE '.local\share\waw\host')"
}
