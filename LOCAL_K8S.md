# Local Kubernetes (Docker Desktop) — Classroom / WiFi Testing

Deploy the full stack on **Docker Desktop Kubernetes** and let students on the **same WiFi** open the app using your PC’s LAN IP.

**Entry URL:** `http://<YOUR_LAN_IP>:30080`

---

## Prerequisites

1. **Docker Desktop** with **Kubernetes enabled**  
   Settings → Kubernetes → Enable Kubernetes → Apply

2. **Resources** (Settings → Resources): recommend **8 CPUs**, **16 GB RAM**

3. **kubectl** (included with Docker Desktop)

4. **Groq API key** in `k8s/local/secrets.yaml`

---

## Quick start

From the repo root in PowerShell:

```powershell
# 1. Build all images (~10–20 min first time)
.\scripts\k8s-local-build.ps1

# 2. Deploy to Kubernetes
.\scripts\k8s-local-deploy.ps1

# 3. Expose gateway on Windows (keep this window open)
.\scripts\k8s-local-portforward.ps1

# 4. Allow other PCs on WiFi (run as Administrator, separate window)
.\scripts\k8s-local-firewall.ps1
```

**Why step 3?** Docker Desktop Kubernetes runs inside WSL2. NodePort `30080` is not forwarded to Windows `localhost` automatically, so the browser shows `ERR_CONNECTION_REFUSED` until you run port-forward.

Find your LAN IP:

```powershell
ipconfig
# Look for IPv4 under Wi-Fi, e.g. 192.168.1.42
```

Students open: **`http://192.168.1.42:30080`**

---

## Configure secrets

On first deploy, `secrets.yaml` is copied from `04-secrets.example.yaml`.

Edit `k8s/local/secrets.yaml`:

```yaml
GROQ_API_KEY: your-real-groq-key
JWT_SECRET: use-a-long-random-string
```

Re-apply after changes:

```powershell
kubectl apply -f k8s/local/secrets.yaml
kubectl rollout restart deployment/backend deployment/proctor-service -n interviewai
```

---

## Architecture (local profile)

| Component | Replicas | Notes |
|-----------|----------|--------|
| gateway (nginx) | 1 | **NodePort 30080** — single LAN entry |
| frontend | 1 | `same-origin` API URLs |
| backend | 1 | 2 Gunicorn workers, shared upload PVC |
| proctor-service | 1 | Per-session proctor isolation |
| postgres | 1 | PVC `postgres-data` |
| redis | 1 | OTP, rate limits, caches |
| proxy services | 1 each | auth, interview, code, etc. |

All browser traffic goes through **one port** (30080). Nginx routes `/api/*`, `/proctor/*` to the correct service.

---

## Verify deployment

```powershell
kubectl get pods -n interviewai
kubectl logs deployment/backend -n interviewai --tail=50

# port-forward must be running in another terminal:
.\scripts\k8s-local-portforward.ps1

curl http://localhost:30080/api/health
```

Smoke test all services from the host:

```powershell
$env:GATEWAY_URL="http://localhost:30080/api/health"
python scripts/smoke_all_services.py
```

---

## Teardown

```powershell
.\scripts\k8s-local-teardown.ps1
```

To delete database/uploads volumes:

```powershell
kubectl delete pvc postgres-data backend-uploads -n interviewai
```

---

## Troubleshooting

### `localhost:30080` — connection refused

Kubernetes pods are running, but Docker Desktop on Windows does not expose NodePort to the host.

```powershell
.\scripts\k8s-local-portforward.ps1
```

Keep that terminal open, then reload http://localhost:30080

### Other laptops cannot connect

- PC and students must be on the **same WiFi** (not guest network)
- Run `k8s-local-firewall.ps1` as Administrator
- Confirm port: `Test-NetConnection -ComputerName localhost -Port 30080`

### Pods stuck Pending

- Increase Docker Desktop CPU/RAM
- `kubectl describe pod <name> -n interviewai`

### Backend CrashLoopBackOff

- Check Postgres is ready: `kubectl get pods -l app=postgres -n interviewai`
- Check secrets: `kubectl get secret backend-secrets -n interviewai`
- Logs: `kubectl logs deployment/backend -n interviewai`

### Interview works but proctor is slow

- Proctor is CPU-heavy; stagger interview starts
- 20 concurrent camera streams may saturate one PC — test with 5, then 10, then 20

### Camera/mic not working on student laptops

Browsers **block webcam/microphone on plain HTTP** except for `localhost`.  
`http://192.168.x.x:30080` loads the app but **camera will fail**.

**Fix: use HTTPS.** Pick one option:

#### Option A — ngrok (fastest, recommended)

```powershell
# After k8s-local-deploy.ps1 — install ngrok + authtoken first
.\scripts\k8s-local-ngrok.ps1
```

Share the **HTTPS** URL (e.g. `https://abc123.ngrok-free.app`) with students.

#### Option B — mkcert HTTPS on LAN IP

```powershell
winget install FiloSottile.mkcert
mkcert -install
.\scripts\k8s-local-https.ps1 -LanIp 192.168.1.42   # your WiFi IP
```

Students open **`https://192.168.1.42:30443`** and accept the certificate once.

Open firewall port 30443 (Admin):

```powershell
New-NetFirewallRule -DisplayName "InterviewAI HTTPS 30443" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 30443
```

#### Option C — IT-managed lab PCs (Chrome policy only)

Policy `InsecureOriginsTreatAsSecure` = `http://192.168.1.42:30080` — use HTTPS (A or B) instead if possible.

---

## Files

| Path | Purpose |
|------|---------|
| `k8s/local/` | Local K8s manifests |
| `scripts/k8s-local-build.ps1` | Build `interviewai/*:local` images |
| `scripts/k8s-local-deploy.ps1` | Apply manifests + print LAN URL |
| `scripts/k8s-local-portforward.ps1` | **Required on Windows** — tunnel gateway to localhost/LAN |
| `scripts/k8s-local-firewall.ps1` | Open Windows firewall port 30080 |
| `scripts/k8s-local-ngrok.ps1` | HTTPS tunnel for camera/mic (recommended) |
| `scripts/k8s-local-https.ps1` | mkcert HTTPS on LAN (port 30443) |
| `scripts/k8s-local-teardown.ps1` | Remove deployments |

---

## Differences from AWS `k8s/` manifests

The `k8s/deployments.yaml` + ALB ingress target **AWS production**.  
Use **`k8s/local/`** for Docker Desktop classroom testing — it includes Postgres, Redis, nginx gateway, 1 replica each, and local secrets.
