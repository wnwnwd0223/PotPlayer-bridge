[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$OutputEncoding = [Text.UTF8Encoding]::new($false)
$ErrorActionPreference = 'Stop'

Write-Host '======================================================' -ForegroundColor Cyan
Write-Host '  抖音 + B站 -> PotPlayer 协议自检与 BiliBridge 启动  ' -ForegroundColor Cyan
Write-Host '======================================================' -ForegroundColor Cyan
Write-Host ''

$root        = Split-Path -Parent $MyInvocation.MyCommand.Path
$urlProtoExe = Join-Path $root 'URLProtocol\URLProtocol.exe'
$bbExe       = Join-Path $root 'BiliBridge\bin\BiliBridgeDesktop.exe'
$potExe      = 'E:\Moive\PotPlayer(new)\PotPlayer\PotPlayerMini64.exe'

foreach ($f in @($urlProtoExe, $bbExe, $potExe)) {
    if (-not (Test-Path -LiteralPath $f)) {
        Write-Host "[错误] 找不到文件: $f" -ForegroundColor Red
        Read-Host '按回车退出'
        exit 1
    }
}

# 1. 确保 potplayer: 协议注册在当前用户 HKCU（不需管理员权限，不碰 PotPlayer 自身配置）
$baseKey = 'HKCU:\Software\Classes\potplayer'
$cmdKey  = 'HKCU:\Software\Classes\potplayer\shell\open\command'
New-Item -Path $cmdKey -Force | Out-Null
Set-ItemProperty -LiteralPath $baseKey -Name '(default)'    -Value 'URL:potplayer Protocol'
Set-ItemProperty -LiteralPath $baseKey -Name 'URL Protocol' -Value ''
Set-ItemProperty -LiteralPath $cmdKey  -Name '(default)'    -Value "`"$urlProtoExe`" `"%1`""
Set-ItemProperty -LiteralPath $cmdKey  -Name 'Target'       -Value "`"$potExe`""
Write-Host '[1/2] potplayer: 协议已就绪 -> PotPlayerMini64.exe' -ForegroundColor Green

# 2. 启动 BiliBridge 托盘程序（若未运行）
$running = Get-Process -Name 'BiliBridgeDesktop' -ErrorAction SilentlyContinue
if ($running) {
    Write-Host '[2/2] BiliBridgeDesktop 已在右下角托盘运行中。' -ForegroundColor Green
} else {
    Start-Process -FilePath $bbExe -WorkingDirectory (Split-Path -Parent $bbExe)
    Start-Sleep -Milliseconds 600
    Write-Host '[2/2] 已启动 BiliBridgeDesktop（请看右下角系统托盘图标）。' -ForegroundColor Green
}

Write-Host ''
Write-Host '下一步提醒（仅首次需要）：' -ForegroundColor Yellow
Write-Host '  1) 右键托盘 BiliBridge -> PotPlayer 路径 -> 选择 PotPlayerMini64.exe'
Write-Host '  2) 打开 Edge 访问 edge://extensions，开启「开发人员模式」，加载以下扩展文件夹：'
Write-Host "     - B站:   $root\BiliBridge\browser-extension"
Write-Host "     - 抖音:  $root\douyin-potplayer-ext"
Write-Host "     - 兜底:  $root\cat-catch (可选)"
Write-Host ''
Read-Host '全部完成，按回车关闭此窗口'