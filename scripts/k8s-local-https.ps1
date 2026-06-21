# Enable HTTPS on the local K8s gateway using mkcert (camera/mic on LAN WiFi).
#
# One-time on your PC:
#   choco install mkcert   OR   scoop install mkcert
#   mkcert -install
#
# Then run this script (pass your WiFi LAN IP):
#   .\scripts\k8s-local-https.ps1 -LanIp 192.168.1.42
#
param(
    [Parameter(Mandatory = $true)]
    [string]$LanIp
)

$ErrorActionPreference = "Stop"
$Root = Resolve-Path (Join-Path $PSScriptRoot "..")
$CertDir = Join-Path $Root "k8s\local\certs"
$Local = Join-Path $Root "k8s\local"

if (-not (Get-Command mkcert -ErrorAction SilentlyContinue)) {
    Write-Error @"
mkcert not found. Install it first:
  winget install FiloSottile.mkcert
  mkcert -install
"@
}

New-Item -ItemType Directory -Force -Path $CertDir | Out-Null
Push-Location $CertDir
try {
    mkcert -cert-file tls.crt -key-file tls.key localhost 127.0.0.1 $LanIp
} finally {
    Pop-Location
}

kubectl create namespace interviewai --dry-run=client -o yaml | kubectl apply -f -
kubectl delete secret gateway-tls -n interviewai --ignore-not-found
kubectl create secret tls gateway-tls -n interviewai `
    --cert="$CertDir\tls.crt" `
    --key="$CertDir\tls.key"

kubectl apply -f (Join-Path $Local "13-gateway-https.yaml")

Write-Host ""
Write-Host "HTTPS enabled on NodePort 30443"
Write-Host "  Host PC:     https://localhost:30443"
Write-Host "  Students:    https://${LanIp}:30443"
Write-Host ""
Write-Host "Students must trust the certificate once:"
Write-Host "  - Best: run 'mkcert -install' on lab PCs (IT installs mkcert root CA), OR"
Write-Host "  - Click Advanced -> Proceed (Chrome) on first visit (works for a quick test)"
Write-Host ""
Write-Host "Open firewall (Admin):"
Write-Host "  New-NetFirewallRule -DisplayName 'InterviewAI HTTPS 30443' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 30443"
