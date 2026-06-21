# Deploy local Kubernetes stack (Docker Desktop Kubernetes)
$ErrorActionPreference = "Stop"
$Root = Resolve-Path (Join-Path $PSScriptRoot "..")
$Local = Join-Path $Root "k8s\local"
$Secrets = Join-Path $Local "secrets.yaml"
$Example = Join-Path $Local "04-secrets.example.yaml"

if (-not (Get-Command kubectl -ErrorAction SilentlyContinue)) {
    Write-Error "kubectl not found. Enable Kubernetes in Docker Desktop."
}

if (-not (Test-Path $Secrets)) {
    Copy-Item $Example $Secrets
    Write-Host "Created $Secrets - edit GROQ_API_KEY before students connect."
}

$groq = Select-String -Path $Secrets -Pattern "GROQ_API_KEY:" | ForEach-Object { $_.Line }
if ($groq -match "REPLACE_WITH") {
    Write-Warning "GROQ_API_KEY is still a placeholder in k8s/local/secrets.yaml"
}

Write-Host "Applying manifests..."
kubectl apply -f (Join-Path $Local "00-namespace.yaml")
kubectl apply -f (Join-Path $Local "01-pvc.yaml")
kubectl apply -f (Join-Path $Local "02-postgres.yaml")
kubectl apply -f (Join-Path $Local "03-redis.yaml")
kubectl apply -f $Secrets
kubectl apply -f (Join-Path $Local "10-services.yaml")
kubectl apply -f (Join-Path $Local "11-apps.yaml")
kubectl apply -f (Join-Path $Local "12-gateway.yaml")

Write-Host "Waiting for postgres..."
kubectl wait --for=condition=ready pod -l app=postgres -n interviewai --timeout=180s

Write-Host "Waiting for gateway..."
kubectl wait --for=condition=ready pod -l app=gateway -n interviewai --timeout=300s

Write-Host ""
Write-Host "Pod status:"
kubectl get pods -n interviewai

$lanIp = (
    Get-NetIPAddress -AddressFamily IPv4 |
    Where-Object { $_.IPAddress -notmatch '^127\.' -and $_.PrefixOrigin -ne 'WellKnown' } |
    Select-Object -First 1 -ExpandProperty IPAddress
)

Write-Host ""
Write-Host "========================================"
Write-Host " IMPORTANT (Docker Desktop on Windows)"
Write-Host " NodePort 30080 is NOT reachable until you run port-forward."
Write-Host " In a NEW PowerShell window (keep it open):"
Write-Host '   .\scripts\k8s-local-portforward.ps1'
Write-Host ""
Write-Host " Then open:  http://localhost:30080"
if ($lanIp) {
    Write-Host (" WiFi / LAN: http://{0}:30080" -f $lanIp)
}
Write-Host "========================================"
Write-Host ""
Write-Host "If other PCs cannot connect, run as Admin:"
Write-Host '  scripts/k8s-local-firewall.ps1'
Write-Host ""
Write-Host "For camera/mic on student devices, use ngrok HTTPS:"
Write-Host '  scripts/k8s-local-ngrok.ps1'
