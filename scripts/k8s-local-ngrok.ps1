# Expose K8s gateway (port 30080) via ngrok HTTPS — camera/mic work in student browsers.
# Prerequisite: stack deployed (k8s-local-deploy.ps1) and ngrok installed + authtoken configured.
#
#   ngrok config add-authtoken YOUR_TOKEN
#   https://ngrok.com/download
#
$ErrorActionPreference = "Stop"

if (-not (Get-Command ngrok -ErrorAction SilentlyContinue)) {
    Write-Error "ngrok not found. Install from https://ngrok.com/download then: ngrok config add-authtoken YOUR_TOKEN"
}

$listening = Get-NetTCPConnection -LocalPort 30080 -State Listen -ErrorAction SilentlyContinue
if (-not $listening) {
    Write-Error @"
Port 30080 is not listening. On Docker Desktop (Windows), NodePort does not reach localhost.
Start the gateway tunnel first (keep that window open):
  .\scripts\k8s-local-portforward.ps1
"@
}

Write-Host ""
Write-Host "Starting HTTPS tunnel -> http://localhost:30080 (Kubernetes gateway)"
Write-Host ""
Write-Host "After ngrok starts, copy the 'Forwarding' HTTPS URL (e.g. https://abc123.ngrok-free.app)"
Write-Host "Share THAT link with students — camera/mic require HTTPS (not http://192.168.x.x)."
Write-Host ""
Write-Host "Note: Free ngrok URLs change each restart. One tunnel covers frontend + all /api routes."
Write-Host ""

ngrok http 30080
