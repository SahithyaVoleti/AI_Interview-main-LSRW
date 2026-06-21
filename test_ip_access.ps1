# Interview.AI - IP-only access diagnostic (no ngrok)
Write-Host "========== Interview.AI IP diagnostic ==========" -ForegroundColor Cyan

$lan = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object {
    $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*'
} | Select-Object IPAddress, InterfaceAlias)

Write-Host "`n[1] Your LAN addresses (same-building WiFi):" -ForegroundColor Yellow
$lan | ForEach-Object { Write-Host "    http://$($_.IPAddress):3000  ($($_.InterfaceAlias))" }

try {
    $pub = Invoke-RestMethod -Uri "https://api.ipify.org" -TimeoutSec 8
    Write-Host "`n[2] Your public IP (internet / remote friend):" -ForegroundColor Yellow
    Write-Host "    http://${pub}:3000"
} catch {
    Write-Host "`n[2] Could not fetch public IP" -ForegroundColor Red
}

Write-Host "`n[3] Servers on this PC:" -ForegroundColor Yellow
foreach ($port in 5000, 3000) {
    $listen = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
    if ($listen) {
        $addrs = $listen | ForEach-Object { $_.LocalAddress } | Sort-Object -Unique
        Write-Host "    Port $port LISTENING on: $($addrs -join ', ')" -ForegroundColor Green
    } else {
        Write-Host "    Port $port NOT listening - run start_all.bat" -ForegroundColor Red
    }
}

Write-Host "`n[4] Quick local test:" -ForegroundColor Yellow
try {
    $b = (Invoke-WebRequest -Uri "http://127.0.0.1:5000/proctor/status" -UseBasicParsing -TimeoutSec 4).StatusCode
    Write-Host "    Backend 127.0.0.1:5000 -> $b" -ForegroundColor Green
} catch { Write-Host "    Backend DOWN" -ForegroundColor Red }
try {
    $f = (Invoke-WebRequest -Uri "http://127.0.0.1:3000" -UseBasicParsing -TimeoutSec 8).StatusCode
    Write-Host "    Frontend 127.0.0.1:3000 -> $f" -ForegroundColor Green
} catch { Write-Host "    Frontend DOWN" -ForegroundColor Red }

Write-Host "`n[5] CGNAT check (if WAN IP != public IP, port forward will NOT work):" -ForegroundColor Yellow
Write-Host "    - Open router: http://172.21.43.1"
Write-Host "    - Find WAN / Internet IP and compare to public IP above"
Write-Host "    - If different -> ISP/campus uses CGNAT; IP-only from internet blocked"

Write-Host "`n[6] IP-only rules for remote friend:" -ForegroundColor Yellow
Write-Host "    - Forward TCP 3000 AND 5000 -> 172.21.43.5 on the router that owns the public IP"
Write-Host "    - Firewall already done if you ran setup_public_firewall.ps1"
Write-Host "    - Friend must use MOBILE DATA to test (not your WiFi)"
Write-Host "    - On campus network (172.21.x): you may need IT to open ports - home router login often will NOT help"

Write-Host "`n========================================`n" -ForegroundColor Cyan
