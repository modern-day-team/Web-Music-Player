# MusicWeb 一键启动
# 用法:
#   .\start.ps1                      # Demo 模式（无需 MySQL）
#   .\start.ps1 -Dsn "user:pass@tcp(127.0.0.1:3306)/music?charset=utf8mb4&parseTime=true&loc=Local"
#   .\start.ps1 -SkipBuild           # 跳过前端构建（dist 已存在时）
#   .\start.ps1 -AdminPass "s3cret"  # 同时开启 /admin 管理后台
param(
  [string]$Dsn = "",
  [string]$Addr = "127.0.0.1:8787",
  [string]$MediaRoot = "",
  [string]$AdminUser = "admin",
  [string]$AdminPass = "",
  [switch]$SkipBuild
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path

# 1) Go 路径
if (-not (Get-Command go -ErrorAction SilentlyContinue)) {
  if (Test-Path "D:\Go\bin\go.exe") { $env:Path = "D:\Go\bin;$env:Path" }
  else { throw "找不到 go，请安装 Go 1.23+ 或把 Go 加入 PATH" }
}

# 2) 前端构建
if (-not $SkipBuild) {
  Push-Location (Join-Path $root "web")
  if (-not (Test-Path "node_modules")) {
    Write-Host "[1/3] npm install ..." -ForegroundColor Cyan
    npm install
  }
  Write-Host "[2/3] npm run build ..." -ForegroundColor Cyan
  npm run build
  Pop-Location
}

# 3) 后端构建并启动
Push-Location (Join-Path $root "server")
Write-Host "[3/3] go build ..." -ForegroundColor Cyan
go build -o musicweb.exe .
$env:MUSIC_ADDR = $Addr
$env:MUSIC_WEB_DIST = "../web/dist"
if ($Dsn) { $env:MUSIC_DB_DSN = $Dsn } else { Remove-Item Env:\MUSIC_DB_DSN -ErrorAction SilentlyContinue }
if ($MediaRoot) { $env:MUSIC_MEDIA_ROOT = $MediaRoot }

# 管理后台：设置了密码才会开启 /api/admin（否则返回 503 admin_disabled）
if ($AdminPass) {
  $env:MUSIC_ADMIN_USER = $AdminUser
  $env:MUSIC_ADMIN_PASSWORD = $AdminPass
} else {
  Remove-Item Env:\MUSIC_ADMIN_USER -ErrorAction SilentlyContinue
  Remove-Item Env:\MUSIC_ADMIN_PASSWORD -ErrorAction SilentlyContinue
}

$mode = if ($Dsn) { "MySQL" } else { "Demo" }
Write-Host ""
Write-Host "MusicWeb 启动中（$mode 模式） → http://$Addr/" -ForegroundColor Green
if ($AdminPass) {
  Write-Host "管理后台: http://$Addr/admin （用户 $AdminUser）" -ForegroundColor Green
} else {
  Write-Host "管理后台未开启（未提供 -AdminPass）" -ForegroundColor DarkGray
}
Write-Host "按 Ctrl+C 停止" -ForegroundColor DarkGray
.\musicweb.exe
Pop-Location
