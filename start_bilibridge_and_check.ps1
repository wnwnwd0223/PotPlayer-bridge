[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$OutputEncoding = [Text.UTF8Encoding]::new($false)
$ErrorActionPreference = 'Stop'

Write-Host '============================================================' -ForegroundColor Cyan
Write-Host '  抖音 + B站 -> PotPlayer 协议自检 + BiliBridge + 弹幕面板  ' -ForegroundColor Cyan
Write-Host '============================================================' -ForegroundColor Cyan
Write-Host ''

$root        = Split-Path -Parent $MyInvocation.MyCommand.Path
$urlProtoExe = Join-Path $root 'URLProtocol\URLProtocol.exe'
$bbExe       = Join-Path $root 'BiliBridge\bin\BiliBridgeDesktop.exe'
$hubScript   = Join-Path $root 'danmaku-hub\danmaku_hub.py'
$potExe      = 'E:\Moive\PotPlayer(new)\PotPlayer\PotPlayerMini64.exe'

foreach ($f in @($urlProtoExe, $bbExe, $hubScript, $potExe)) {
    if (-not (Test-Path -LiteralPath $f)) {
        Write-Host "[错误] 找不到文件: $f" -ForegroundColor Red
        Read-Host '按回车退出'
        exit 1
    }
}

# 1. 确保 potplayer: 协议注册在当前用户 HKCU（不碰 PotPlayer 自身配置）
$baseKey = 'HKCU:\Software\Classes\potplayer'
$cmdKey  = 'HKCU:\Software\Classes\potplayer\shell\open\command'
New-Item -Path $cmdKey -Force | Out-Null
Set-ItemProperty -LiteralPath $baseKey -Name '(default)'    -Value 'URL:potplayer Protocol'
Set-ItemProperty -LiteralPath $baseKey -Name 'URL Protocol' -Value ''
Set-ItemProperty -LiteralPath $cmdKey  -Name '(default)'    -Value "`"$urlProtoExe`" `"%1`""
Set-ItemProperty -LiteralPath $cmdKey  -Name 'Target'       -Value "`"$potExe`""
Write-Host '[1/3] potplayer: 协议已就绪 -> PotPlayerMini64.exe' -ForegroundColor Green

# 2. 启动 BiliBridge 托盘程序（若未运行）
$running = Get-Process -Name 'BiliBridgeDesktop' -ErrorAction SilentlyContinue
if ($running) {
    Write-Host '[2/3] BiliBridgeDesktop 已在右下角托盘运行中。' -ForegroundColor Green
} else {
    Start-Process -FilePath $bbExe -WorkingDirectory (Split-Path -Parent $bbExe)
    Start-Sleep -Milliseconds 600
    Write-Host '[2/3] 已启动 BiliBridgeDesktop（请看右下角系统托盘图标）。' -ForegroundColor Green
}

# 3. 启动统一弹幕本地服务（支持 Alt+D 全局快捷键 + 控制面板 127.0.0.1:17864）
$hubUp = $false
try {
    $r = Invoke-RestMethod -Uri 'http://127.0.0.1:17864/api/state' -TimeoutSec 1
    if ($r.ok) { $hubUp = $true }
} catch {}

if ($hubUp) {
    Write-Host '[3/3] 统一弹幕控制服务已在运行中 (http://127.0.0.1:17864)。' -ForegroundColor Green
} else {
    $pyDir = & python -c "import sys, os; print(os.path.dirname(sys.executable))"
    $pythonw = Join-Path $pyDir 'pythonw.exe'
    if (-not (Test-Path -LiteralPath $pythonw)) { $pythonw = (Get-Command python).Source }
    Start-Process -FilePath $pythonw -ArgumentList @("`"$hubScript`"") -WorkingDirectory (Split-Path -Parent $hubScript) -WindowStyle Hidden
    Start-Sleep -Milliseconds 900
    try {
        $r = Invoke-RestMethod -Uri 'http://127.0.0.1:17864/api/state' -TimeoutSec 2
        if ($r.ok) {
            $hk = $r.config.hotkey
            Write-Host "[3/3] 统一弹幕控制服务已启动！全局弹幕开关快捷键：$hk" -ForegroundColor Green
        }
    } catch {
        Write-Host '[3/3] 弹幕服务启动较慢，可稍后访问 http://127.0.0.1:17864 确认。' -ForegroundColor Yellow
    }
}

Write-Host ''
Write-Host '控制面板地址：http://127.0.0.1:17864 （也可双击 Open_Danmaku_Panel.bat 打开）' -ForegroundColor Cyan
Write-Host '提示：更新扩展代码后，记得在 Edge 的 edge://extensions 点一下「抖音 → PotPlayer」的刷新按钮。' -ForegroundColor Yellow
Write-Host ''
Read-Host '全部完成，按回车关闭此窗口'