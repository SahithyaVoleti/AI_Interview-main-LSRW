# Allow LAN access to Kubernetes NodePort 30080 (run PowerShell as Administrator)
$ErrorActionPreference = "Stop"

$ruleName = "InterviewAI K8s Gateway 30080"
$existing = Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue
if ($existing) {
    Write-Host "Firewall rule already exists: $ruleName"
} else {
    New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Action Allow -Protocol TCP -LocalPort 30080 | Out-Null
    Write-Host "Created firewall rule for TCP port 30080"
}

Write-Host "Students on the same WiFi can use: http://YOUR_LAN_IP:30080"
