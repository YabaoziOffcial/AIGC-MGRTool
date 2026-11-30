# 叙光 Studio · 便携版打包脚本
# 用法（在仓库根目录）：
#   pwsh scripts/package-release.ps1 -Version 0.1.0
# 产物：
#   _release/xuguang-studio-v0.1.0-win64.zip   内置 Node 运行时，双击即用
#   _release/AIGC-MGRTool-v0.1.0-source.zip    源码
#   _release/SHA256SUMS.txt
param(
  [string]$Version = "0.1.0",
  [string]$NodeExe = "C:\Program Files\nodejs\node.exe",
  [string]$OutDir = ""
)

$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
if (-not $OutDir) { $OutDir = Join-Path $repo "_release" }
$pkgName = "xuguang-studio-v$Version-win64"
$stage = Join-Path $OutDir $pkgName

Write-Host "==> 构建前端" -ForegroundColor Cyan
Push-Location $repo
try {
  npm run build
} finally {
  Pop-Location
}

Write-Host "==> 组装 $pkgName" -ForegroundColor Cyan
if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
New-Item -ItemType Directory -Force (Join-Path $stage "app") | Out-Null

Copy-Item (Join-Path $repo "server") (Join-Path $stage "app\server") -Recurse
Copy-Item (Join-Path $repo "shared") (Join-Path $stage "app\shared") -Recurse
Copy-Item (Join-Path $repo "dist") (Join-Path $stage "app\dist") -Recurse
Copy-Item (Join-Path $repo "mcp") (Join-Path $stage "mcp") -Recurse
Copy-Item (Join-Path $repo "README.md") (Join-Path $stage "app\README.md")
Copy-Item (Join-Path $repo "LICENSE") (Join-Path $stage "app\LICENSE")
Copy-Item $NodeExe (Join-Path $stage "node.exe")

# 运行期依赖（sharp / @ffmpeg-installer）随包安装，保证双击即用
Copy-Item (Join-Path $repo "package.json") (Join-Path $stage "app\package.json")
Copy-Item (Join-Path $repo "package-lock.json") (Join-Path $stage "app\package-lock.json")
Write-Host "==> 安装运行时依赖（sharp + ffmpeg，约 120MB）" -ForegroundColor Cyan
Push-Location (Join-Path $stage "app")
try {
  npm ci --omit=dev --no-audit --no-fund
} finally {
  Pop-Location
}

$launcher = @'
@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set "AIGC_DATA_DIR=%~dp0data"
set "PORT=4317"
title 叙光 Studio · 本地 AIGC 短剧制片台
echo.
echo   叙光 Studio · 本地 AIGC 短剧制片台
echo   ==================================
echo   正在启动，浏览器会自动打开...
echo   地址: http://127.0.0.1:4317
echo   数据: %AIGC_DATA_DIR%
echo.
if not exist "%~dp0node.exe" (
  echo   [错误] 缺少 node.exe，请重新解压完整压缩包。
  pause
  exit /b 1
)
start "" powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 2; Start-Process 'http://127.0.0.1:4317'"
"%~dp0node.exe" "%~dp0app\server\index.ts"
echo.
echo   服务已停止。按任意键关闭窗口。
pause >nul
'@
[IO.File]::WriteAllText((Join-Path $stage "启动叙光Studio.bat"), $launcher, (New-Object System.Text.UTF8Encoding($false)))

$readme = @"
叙光 Studio · 本地 AIGC 短剧制片台  v$Version
================================================

一款本地优先的 AIGC 短剧创作管理工具：剧本 → 资产 → 分镜 → 无限画布 → 交付。
绿色便携版，无需安装、无需登录、无需联网（生成内容由内置演示引擎产出）。

【怎么用】
1. 双击「启动叙光Studio.bat」。
2. 等待约 2 秒，浏览器会自动打开 http://127.0.0.1:4317
   （如果没有自动打开，请手动在浏览器访问这个地址）。
3. 首次启动会自动创建示例项目「雨夜追光」：2 集剧本、15 条分镜、
   8 个资产、1 张画布，可直接点通生成、版本、交付全流程。
4. 用完直接关闭黑色命令行窗口即可停止服务。

【数据在哪】
  本目录下的 data\ 文件夹：
    data\projects\<项目>\project.json / drama.db / assets / renders / exports
  备份 = 复制整个 data 文件夹；换电脑 = 复制整个便携包目录。
  删除项目时先隐藏，下次启动会把文件夹移到 data\trash\，可手动找回。

【系统要求】
  Windows 10 / 11 x64。
  已内置 Node.js 运行时（node.exe），不需要另装 Node、Python 或显卡驱动。
  杀毒软件 / SmartScreen 若拦截，请选择「仍要运行」或添加信任。

【MCP / Agent 控制】
  本包内置 MCP 服务：mcp\server.mjs（零依赖，通过本机 API 控制平台）。
  先启动叙光 Studio，再在 MCP 客户端配置：
    command = 本目录\node.exe
    args    = ["本目录\mcp\server.mjs"]
    env     = { "AIGC_BASE_URL": "http://127.0.0.1:4317" }
  Agent 可生成定妆照/场景/道具、先出分镜静帧、图生视频、导出交付包。
  详细工具与示例见 mcp\README.md。

【注意】
  · 只监听本机 127.0.0.1:4317，不要在公网暴露。
  · 未配置真实模型时，画面由演示引擎生成；设置 → 模型管理 可接入 ComfyUI / 云端 API。
  · 首次导出成片 mp4 需要几十秒；再次导出会复用缩略图缓存，速度更快。
  · 如果 4317 端口被占用，请先关闭占用程序（或修改 bat 里的 PORT）。

【卸载】
  关闭服务后，删除整个文件夹即可（先备份 data 如果需要）。
"@
[IO.File]::WriteAllText((Join-Path $stage "使用说明.txt"), $readme, (New-Object System.Text.UTF8Encoding($true)))

$notices = @"
Third-party notices
===================

This portable build bundles the following third-party components:

1) Node.js (node.exe)
   Copyright Node.js contributors. Licensed under the MIT License.
   https://github.com/nodejs/node/blob/main/LICENSE

2) React / React DOM
   Copyright (c) Meta Platforms, Inc. and affiliates. MIT License.
   https://github.com/facebook/react/blob/main/LICENSE

3) lucide-react (icons)
   Copyright (c) Lucide Contributors. ISC License.
   https://github.com/lucide-icons/lucide/blob/main/LICENSE

4) sharp (libvips)
   Copyright (c) Lovell Fuller and contributors. Apache-2.0 License.
   https://github.com/lovell/sharp

5) FFmpeg (ffmpeg.exe, via @ffmpeg-installer/ffmpeg)
   Copyright (c) FFmpeg developers. GPL/LGPL (build-specific).
   https://ffmpeg.org/legal.html

6) Vite (build-time only)
   Copyright (c) Evan You and Vite contributors. MIT License.

Application code: MIT (see app/LICENSE).
Fonts are system fonts and are not distributed with this package.
"@
[IO.File]::WriteAllText((Join-Path $stage "THIRD_PARTY_NOTICES.txt"), $notices, (New-Object System.Text.UTF8Encoding($true)))

Write-Host "==> 压缩便携版" -ForegroundColor Cyan
$portableZip = Join-Path $OutDir "$pkgName.zip"
if (Test-Path $portableZip) { Remove-Item -Force $portableZip }
Compress-Archive -Path (Join-Path $stage "*") -DestinationPath $portableZip -CompressionLevel Optimal

Write-Host "==> 导出源码包" -ForegroundColor Cyan
$sourceZip = Join-Path $OutDir "AIGC-MGRTool-v$Version-source.zip"
if (Test-Path $sourceZip) { Remove-Item -Force $sourceZip }
Push-Location $repo
try {
  git archive --format=zip --prefix="AIGC-MGRTool-v$Version/" HEAD -o $sourceZip
} finally {
  Pop-Location
}

Write-Host "==> 计算 SHA256" -ForegroundColor Cyan
$lines = @()
foreach ($file in @($portableZip, $sourceZip)) {
  $hash = (Get-FileHash -Algorithm SHA256 $file).Hash.ToLower()
  $lines += "$hash  $(Split-Path $file -Leaf)"
}
$sumFile = Join-Path $OutDir "SHA256SUMS.txt"
[IO.File]::WriteAllText($sumFile, ($lines -join "`n") + "`n", (New-Object System.Text.UTF8Encoding($false)))

Get-ChildItem $OutDir -File | Select-Object Name, @{ n = "MB"; e = { [math]::Round($_.Length / 1MB, 1) } } | Format-Table
Write-Host "完成。把 _release 下的 zip 与 SHA256SUMS.txt 上传到 Releases 即可。" -ForegroundColor Green
