# Build all Docker images for local Kubernetes (Docker Desktop)
$ErrorActionPreference = "Stop"
$Root = Resolve-Path (Join-Path $PSScriptRoot "..")

Write-Host "Building images from: $Root"

$SAME = "same-origin"
$frontendArgs = @(
    "--build-arg", "NEXT_PUBLIC_API_URL=$SAME",
    "--build-arg", "NEXT_PUBLIC_AUTH_API_URL=$SAME",
    "--build-arg", "NEXT_PUBLIC_ADMIN_API_URL=$SAME",
    "--build-arg", "NEXT_PUBLIC_PAYMENT_API_URL=$SAME",
    "--build-arg", "NEXT_PUBLIC_INTERVIEW_API_URL=$SAME",
    "--build-arg", "NEXT_PUBLIC_CODE_API_URL=$SAME",
    "--build-arg", "NEXT_PUBLIC_RESUME_API_URL=$SAME",
    "--build-arg", "NEXT_PUBLIC_MEDIA_API_URL=$SAME",
    "--build-arg", "NEXT_PUBLIC_PROCTOR_API_URL=$SAME"
)

docker build -t interviewai/backend:local -f "$Root\backend\Dockerfile" "$Root\backend"
docker build -t interviewai/proctor-service:local -f "$Root\proctor-service\Dockerfile" $Root
docker build -t interviewai/frontend:local -f "$Root\frontend\Dockerfile" @frontendArgs $Root
docker build -t interviewai/auth-service:local -f "$Root\auth-service\Dockerfile" $Root
docker build -t interviewai/admin-service:local -f "$Root\admin-service\Dockerfile" $Root
docker build -t interviewai/payment-service:local -f "$Root\payment-service\Dockerfile" $Root
docker build -t interviewai/interview-service:local -f "$Root\interview-service\Dockerfile" $Root
docker build -t interviewai/code-service:local -f "$Root\code-service\Dockerfile" $Root
docker build -t interviewai/resume-service:local -f "$Root\resume-service\Dockerfile" $Root
docker build -t interviewai/media-service:local -f "$Root\media-service\Dockerfile" $Root

Write-Host ""
Write-Host "Done. Images tagged interviewai/*:local"
docker images --format "table {{.Repository}}\t{{.Tag}}\t{{.Size}}" | Select-String "interviewai"
