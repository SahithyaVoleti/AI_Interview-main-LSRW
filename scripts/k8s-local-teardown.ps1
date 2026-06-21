# Remove local Kubernetes stack (keeps PVC data unless you delete PVCs manually)
$ErrorActionPreference = "Stop"
$Root = Resolve-Path (Join-Path $PSScriptRoot "..")
$Local = Join-Path $Root "k8s\local"

kubectl delete -f (Join-Path $Local "12-gateway.yaml") --ignore-not-found
kubectl delete -f (Join-Path $Local "11-apps.yaml") --ignore-not-found
kubectl delete -f (Join-Path $Local "10-services.yaml") --ignore-not-found
kubectl delete -f (Join-Path $Local "03-redis.yaml") --ignore-not-found
kubectl delete -f (Join-Path $Local "02-postgres.yaml") --ignore-not-found

Write-Host "Apps removed. Postgres/Redis PVCs kept (postgres-data, backend-uploads)."
Write-Host "To wipe data: kubectl delete pvc postgres-data backend-uploads -n interviewai"
