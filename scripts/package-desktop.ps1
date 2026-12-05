# 叙光 Studio · 桌面客户端打包（Electron 绿色版）
# 用法（仓库根目录）：
#   pwsh scripts/package-desktop.ps1 -Version 0.6.0
# 产物：
#   _release/叙光Studio-v<Version>-win64/        解压即用目录（双击「叙光 Studio.exe」）
#   _release/叙光Studio-v<Version>-win64.zip     绿色压缩包
#
# 说明：
#   · 不生成安装包，不做 exe 图标替换（需要 electron-builder + rcedit，另开一条线）
#   · 内置 node.exe 负责跑本地 API 服务，Electron 只做窗口与进程托管
param(
  [string]$Version = "0.6.0",
  [string]$NodeExe = "C:\Program Files\nodejs\node.exe",
  [string]$OutDir = "",
  [string]$Registry = "https://registry.npmmirror.com",
  [switch]$SkipZip
)

$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
if (-not $OutDir) { $OutDir = Join-Path $repo "_release" }
$pkgName = "叙光Studio-v$Version-win64"
$stage = Join-Path $OutDir $pkgName
$electronDist = Join-Path $repo "node_modules\electron\dist"

Write-Host "==> 检查 Electron" -ForegroundColor Cyan
if (-not (Test-Path (Join-Path $electronDist "electron.exe"))) {
  Write-Host "缺少 Electron 运行时。先执行：" -ForegroundColor Yellow
  Write-Host '  $env:electron_config_cache="$PWD\.electron-cache"; $env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"; npm i -D electron' -ForegroundColor Yellow
  throw "未找到 node_modules\electron\dist\electron.exe"
}

Write-Host "==> 构建前端" -ForegroundColor Cyan
Push-Location $repo
try {
  & "$env:ProgramFiles\nodejs\npm.cmd" run build
  if ($LASTEXITCODE -ne 0) { throw "前端构建失败" }
} finally {
  Pop-Location
}

Write-Host "==> 组装 $pkgName" -ForegroundColor Cyan
if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
New-Item -ItemType Directory -Force $stage | Out-Null

# 1) Electron 运行时（整个 dist 目录）
Copy-Item (Join-Path $electronDist "*") $stage -Recurse -Force
Rename-Item (Join-Path $stage "electron.exe") "叙光 Studio.exe"

# 2) 应用主体：resources/app
$appDir = Join-Path $stage "resources\app"
New-Item -ItemType Directory -Force $appDir | Out-Null
Copy-Item (Join-Path $repo "desktop\main.cjs") $appDir
Copy-Item (Join-Path $repo "desktop\icon.png") $appDir
Copy-Item (Join-Path $repo "server") (Join-Path $appDir "server") -Recurse
Copy-Item (Join-Path $repo "shared") (Join-Path $appDir "shared") -Recurse
Copy-Item (Join-Path $repo "dist") (Join-Path $appDir "dist") -Recurse
Copy-Item (Join-Path $repo "mcp") (Join-Path $appDir "mcp") -Recurse
Copy-Item (Join-Path $repo "LICENSE") (Join-Path $appDir "LICENSE")
Copy-Item $NodeExe (Join-Path $appDir "node.exe")

# package.json 加上 main 入口，其余保持与 lock 一致，便于 npm ci 安装运行期依赖
$pkg = Get-Content (Join-Path $repo "package.json") -Raw -Encoding UTF8 | ConvertFrom-Json
$pkg | Add-Member -NotePropertyName "main" -NotePropertyValue "main.cjs" -Force
$pkg | Add-Member -NotePropertyName "name" -NotePropertyValue "xuguang-studio-desktop" -Force
$pkg | Add-Member -NotePropertyName "version" -NotePropertyValue $Version -Force
$pkg.description = "叙光 Studio · 本地 AIGC 短剧制片台（桌面客户端）"
[IO.File]::WriteAllText((Join-Path $appDir "package.json"), ($pkg | ConvertTo-Json -Depth 10), (New-Object System.Text.UTF8Encoding($false)))

# npm ci 需要 lock 与 package.json 匹配：用原 lock（依赖集合未变，仅 name/version/main 变化）
Copy-Item (Join-Path $repo "package-lock.json") (Join-Path $appDir "package-lock.json")

Write-Host "==> 安装运行期依赖（sharp + ffmpeg，约 120MB）" -ForegroundColor Cyan
Push-Location $appDir
try {
  # 缓存目录放在仓库内，避免默认的 %LOCALAPPDATA%\npm-cache 在受限环境里写不进去
  & "$env:ProgramFiles\nodejs\npm.cmd" ci --omit=dev --no-audit --no-fund --registry=$Registry --cache="$repo\.npm-cache"
  if ($LASTEXITCODE -ne 0) { throw "运行期依赖安装失败" }
} finally {
  Pop-Location
}

# 3) 裁剪体积：服务端只用到 sharp / ffmpeg，前端依赖已经打进 dist
Write-Host "==> 裁剪体积" -ForegroundColor Cyan
$keepLocales = @('zh-CN.pak', 'en-US.pak')
Get-ChildItem (Join-Path $stage "locales") -File -ErrorAction SilentlyContinue |
  Where-Object { $keepLocales -notcontains $_.Name } |
  Remove-Item -Force -ErrorAction SilentlyContinue
foreach ($name in @('react', 'react-dom', 'scheduler', 'lucide-react', 'zustand', 'csstype', '@types')) {
  $target = Join-Path $appDir "node_modules\$name"
  if (Test-Path $target) { Remove-Item -Recurse -Force $target -ErrorAction SilentlyContinue }
}
$wasm = Join-Path $appDir "node_modules\@img\sharp-wasm32"
if (Test-Path $wasm) { Remove-Item -Recurse -Force $wasm -ErrorAction SilentlyContinue }
Get-ChildItem $appDir -Recurse -Filter *.map -File -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue

# 4) 说明文件
$readme = @"
叙光 Studio · 本地 AIGC 短剧制片台  v$Version
================================================

桌面客户端（绿色版，免安装）。

【怎么用】
1. 双击「叙光 Studio.exe」。
2. 首次启动会慢几秒（要拉起本地服务），随后直接出现应用窗口。
3. 首次运行会在本目录自动创建 data\ 文件夹，并生成示例项目「雨夜追光」。
4. 关闭窗口即退出；托盘图标可重新唤出。

【数据在哪】
  data\projects\<项目>\project.json / drama.db / assets / renders / exports
  备份 = 复制整个 data 文件夹；换电脑 = 复制整个客户端目录。

【系统要求】
  Windows 10 / 11 x64。
  已内置 Node.js 与 Electron 运行时，不需要另装 Node、Python 或显卡驱动。
  杀毒软件 / SmartScreen 若拦截，请选择「仍要运行」或添加信任。

【常见问题】
  · 窗口白屏：多等几秒；还不行就关掉重开，日志在 data\logs\desktop.log。
  · 端口 4317 被占用：先关闭占用程序（或设置环境变量 AIGC_PORT 换端口）。
  · 只监听 127.0.0.1，不要把本机服务暴露到公网。

【MCP / Agent 控制】
  mcp\ 下是零依赖 MCP 服务；先启动客户端，再在 MCP 客户端里指向：
    command = 本目录\resources\app\node.exe
    args    = ["本目录\resources\app\mcp\server.mjs"]
    env     = { "AIGC_BASE_URL": "http://127.0.0.1:4317" }
"@
[IO.File]::WriteAllText((Join-Path $stage "使用说明.txt"), $readme, (New-Object System.Text.UTF8Encoding($true)))

$notices = @"
Third-party notices
===================

This desktop build bundles:

1) Electron (runtime) - MIT License - https://github.com/electron/electron/blob/main/LICENSE
2) Node.js (node.exe) - MIT License - https://github.com/nodejs/node/blob/main/LICENSE
3) React / React DOM - MIT License
4) lucide-react - ISC License
5) sharp (libvips) - Apache-2.0 License
6) FFmpeg (via @ffmpeg-installer/ffmpeg) - GPL/LGPL (build-specific)
7) Vite (build-time only) - MIT License

Application code: MIT (see resources/app/LICENSE).
"@
[IO.File]::WriteAllText((Join-Path $stage "THIRD_PARTY_NOTICES.txt"), $notices, (New-Object System.Text.UTF8Encoding($true)))

$sizeMb = [math]::Round((Get-ChildItem $stage -Recurse -File | Measure-Object -Property Length -Sum).Sum / 1MB, 1)
Write-Host "==> 目录大小：$sizeMb MB" -ForegroundColor Cyan

if (-not $SkipZip) {
  Write-Host "==> 压缩（Electron 体积大，需要几分钟）" -ForegroundColor Cyan
  $zip = Join-Path $OutDir "$pkgName.zip"
  if (Test-Path $zip) { Remove-Item -Force $zip }
  Compress-Archive -Path (Join-Path $stage "*") -DestinationPath $zip -CompressionLevel Fastest
  $hash = (Get-FileHash -Algorithm SHA256 $zip).Hash.ToLower()
  [IO.File]::WriteAllText((Join-Path $OutDir "$pkgName.zip.sha256"), "$hash  $pkgName.zip`n", (New-Object System.Text.UTF8Encoding($false)))
  Get-Item $zip | Select-Object Name, @{ n = "MB"; e = { [math]::Round($_.Length / 1MB, 1) } } | Format-Table
}

Write-Host "完成：$stage" -ForegroundColor Green
Write-Host "双击「叙光 Studio.exe」即可启动。" -ForegroundColor Green
