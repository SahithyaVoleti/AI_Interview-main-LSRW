# Run PowerShell as Administrator: right-click -> Run as administrator
# Opens inbound TCP for Interview.AI backend (5000) and frontend (3000, 3001)

$ErrorActionPreference = 'Stop'

function Add-PortRule {
    param([string]$Name, [int]$Port)
    $existing = Get-NetFirewallRule -DisplayName $Name -ErrorAction SilentlyContinue
    if ($existing) {
        Write-Host "Rule already exists: $Name (port $Port)"
        return
    }
    New-NetFirewallRule -DisplayName $Name -Direction Inbound -Protocol TCP -LocalPort $Port -Action Allow | Out-Null
    Write-Host "Added firewall rule: $Name (port $Port)"
}

Add-PortRule -Name 'Interview.AI Backend (5000)' -Port 5000
Add-PortRule -Name 'LSRW Backend (5001)' -Port 5001
Add-PortRule -Name 'Interview.AI Frontend (3000)' -Port 3000
Add-PortRule -Name 'Interview.AI Frontend (3001)' -Port 3001

Write-Host ""
Write-Host "Done. Next: port-forward 5000 and 3000 on your router to this PC's LAN IP."
