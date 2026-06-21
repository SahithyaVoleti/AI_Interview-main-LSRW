# Expose the Kubernetes gateway on Windows (Docker Desktop does not forward NodePort to localhost).
# Keep this window open while testing. Students use http://YOUR_LAN_IP:30080
$ErrorActionPreference = "Stop"

if (-not (Get-Command kubectl -ErrorAction SilentlyContinue)) {
    Write-Error "kubectl not found. Enable Kubernetes in Docker Desktop."
}

$existing = Get-NetTCPConnection -LocalPort 30080 -State Listen -ErrorAction SilentlyContinue
if ($existing) {
    Write-Host "Port 30080 is already in use (port-forward may already be running)."
    Write-Host "Open http://localhost:30080 in your browser."
    exit 0
}

$lanIp = (
    Get-NetIPAddress -AddressFamily IPv4 |
    Where-Object { $_.IPAddress -notmatch '^127\.' -and $_.PrefixOrigin -ne 'WellKnown' } |
    Select-Object -First 1 -ExpandProperty IPAddress
)

Write-Host ""
Write-Host "Starting gateway tunnel: 0.0.0.0:30080 -> gateway-svc:80"
Write-Host "Leave this window open."
Write-Host ""
Write-Host "  Local:  http://localhost:30080"
if ($lanIp) {
    Write-Host ("  WiFi:   http://{0}:30080" -f $lanIp)
}
Write-Host ""
Write-Host "If WiFi clients cannot connect, run as Admin: scripts/k8s-local-firewall.ps1"
Write-Host ""

kubectl port-forward --address 0.0.0.0 svc/gateway-svc 30080:80 -n interviewai
