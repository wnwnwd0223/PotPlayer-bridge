[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$OutputEncoding = [Text.UTF8Encoding]::new($false)
$ErrorActionPreference = 'Continue'

Write-Host '正在停止统一弹幕服务并清理 potplayer: 自定义协议...' -ForegroundColor Yellow

try {
    Invoke-RestMethod -Uri 'http://127.0.0.1:17864/api/shutdown' -Method Post -TimeoutSec 2 | Out-Null
    Write-Host '[已停止] 统一弹幕控制服务 (127.0.0.1:17864)' -ForegroundColor Green
} catch {
    Write-Host '[跳过] 统一弹幕控制服务未在运行' -ForegroundColor Gray
}

$protoKey = 'HKCU:\Software\Classes\potplayer'
if (Test-Path -LiteralPath $protoKey) {
    Remove-Item -LiteralPath $protoKey -Recurse -Force
    Write-Host '[已删除] HKCU\Software\Classes\potplayer' -ForegroundColor Green
} else {
    Write-Host '[跳过] potplayer: 协议原本未注册' -ForegroundColor Gray
}

$potPlayParse = 'E:\Moive\PotPlayer(new)\PotPlayer\Extension\Media\PlayParse'
foreach ($name in @('MediaPlayParse - BiliBridge.as', 'MediaPlayParse - BiliBridge.ico')) {
    $fp = Join-Path $potPlayParse $name
    if (Test-Path -LiteralPath $fp) {
        Remove-Item -LiteralPath $fp -Force
        Write-Host "[已删除] $fp" -ForegroundColor Green
    }
}

Write-Host ''
Write-Host '清理完成！你的 PotPlayer 主设置、LAV、DmitriRender、madVR 均未受影响。' -ForegroundColor Cyan
Read-Host '按回车退出'