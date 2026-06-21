# Enterprise Project Audit Report

**Project:** Interview.AI + LSRW Platform  
**Audit Date:** 2026-06-02  
**Audience:** Technical Review Panel, CTO, Investors, Clients, Interviewers, DevOps, Cloud Architects  
**Scope:** Full repository deep audit (application code, configs, infrastructure artifacts, storage paths, and deployment readiness)

---

## 1) Executive Summary

Interview.AI is an interview preparation and assessment platform that combines resume upload/analysis, AI-guided interview rounds, proctoring, coding evaluation, reporting, and admin analytics. A separate LSRW module extends language skill capabilities.

- **Business objective:** Improve candidate readiness and provide institutions/admins with measurable evaluation outputs.
- **End users:** Candidates/students, admins/reviewers, training/placement teams.
- **Key features:** signup/login, resume upload + ATS scoring, face verification, interview workflow, coding tasks, proctoring alerts/evidence capture, payment plans, report generation/download, admin dashboards.
- **Tech stack:** Next.js (frontend), Flask (backend), PostgreSQL, Docker Compose, Python CV/AI tooling, Groq/Judge0/Razorpay/Brevo integrations.
- **Current architecture pattern:** "split-port microservices" in Docker, but most service apps are proxy wrappers to a central backend monolith.

### Executive Risk Snapshot

| Area | Score (/10) | Status |
|---|---:|---|
| Security | 4.5 | High risk |
| Reliability | 5.0 | Moderate-high risk |
| Scalability | 5.5 | Moderate risk |
| Operability/Observability | 4.0 | High risk |
| Cloud readiness | 5.0 | Moderate-high risk |
| Product completeness | 7.0 | Strong feature breadth |

---

## 2) Complete Project Discovery

## Folder Structure Analysis

| Folder | Purpose | Why It Exists | Key Dependencies |
|---|---|---|---|
| `backend` | Core Flask API + business logic + DB + workflow | Main platform engine | PostgreSQL, Groq, Judge0, Brevo, report/CV libs |
| `frontend` | Next.js UI (App Router) | User/admin interface and orchestration | backend APIs, browser media APIs, Razorpay |
| `auth-service` | Auth route proxy service | Service boundary split by route | `shared/interview_shared` + monolith URL |
| `admin-service` | Admin route proxy | Route ownership split | shared proxy layer |
| `payment-service` | Payment route proxy | Route ownership split | Razorpay-related backend routes |
| `interview-service` | Interview route proxy | Route ownership split | backend interview routes |
| `code-service` | Coding route proxy | Route ownership split | Judge0-facing routes via backend |
| `resume-service` | Resume route proxy | Route ownership split | resume/report routes via backend |
| `media-service` | TTS/STT/video/static route proxy | Route ownership split | media/report assets from backend |
| `proctor-service` | Standalone proctor app | Isolates heavy proctor runtime | backend manager/proctor components |
| `shared/interview_shared` | Shared proxy/config/db/workflow code | Avoid duplication across service wrappers | Flask, requests, env config |
| `LSRW` | Separate React/Vite app + server | Extended language module | own frontend/server deps |
| `scripts` | Utility automation | Health checks and ops shortcuts | requests/python runtime |
| `static`, `backend/evidence`, `backend/resumes` | Runtime file storage | Report/media/evidence persistence | local filesystem |

### Critical File Responsibilities

- `docker-compose.yml`: Orchestrates 10 containers; exposes all services publicly by port.
- `backend/api.py`: Primary API surface and workflow coordinator.
- `backend/database.py`: Postgres schema + CRUD + account/interview/resume ops.
- `backend/workflow.py`: State machine constraints.
- `backend/services/proctor_routes.py`: Proctor endpoints.
- `backend/manager.py`: Interview/report/resume processing.
- `frontend/app/page.tsx`: Main interview UX orchestration.
- `frontend/lib/apiBase.ts`: Route-to-service URL mapping.
- `frontend/next.config.ts`: Build/runtime env wiring (including public key injection concern).
- `shared/interview_shared/proxy_app.py`: Reverse proxy helper for split services.

### Noise/Generated Artifacts Detected

- Python caches: `__pycache__`, `.pytest_cache`
- Next build cache: `frontend/.next`
- Runtime captures: `backend/evidence/*`, `backend/tts_*.wav`, generated PDFs
- These should stay ignored and not be part of release artifacts.

---

## 3) Complete Module Analysis

### Module: Authentication & Account
- **Purpose:** Candidate/admin onboarding, login, OTP reset, profile.
- **Business value:** Access control and user lifecycle.
- **Implementation:** Flask endpoints in `backend/api.py`; persistence in `users` table; OTP in in-memory map.
- **Data flow:** UI forms -> `/api/auth/*` -> DB lookup/update -> local session data in browser.
- **APIs used:** Brevo (email OTP), bcrypt for password hash.
- **DB tables:** `users`.
- **Storage:** DB + in-memory OTP storage.
- **Security controls:** Password hashing, role field check.
- **Gaps:** reset-password not transactionally bound to OTP verification; header/session trust model weak.

### Module: Interview Orchestration
- **Purpose:** End-to-end interview lifecycle with state transitions.
- **Business value:** Core product assessment flow.
- **Implementation:** `backend/api.py` + `backend/workflow.py` + `backend/manager.py`.
- **Data flow:** session init -> resume upload -> face verify -> questions/answers -> finish/report.
- **APIs used:** LLM providers and internal evaluators.
- **DB tables:** `workflow_sessions`, `interviews`, `users`.
- **Storage:** DB + local report/evidence files.
- **Security controls:** workflow state guards on key routes.
- **Gaps:** many endpoints still callable without robust auth enforcement.

### Module: Proctoring
- **Purpose:** Monitor violations and preserve proof.
- **Business value:** Assessment integrity.
- **Implementation:** `proctor_routes.py` + `proctoring_engine/service.py`; optional separate `proctor-service`.
- **Data flow:** browser frame/event -> proctor route -> violation detection -> evidence image save -> interview details.
- **APIs used:** CV model stack.
- **DB tables:** evidence paths embedded in `interviews.details`.
- **Storage:** `backend/evidence`, `backend/evidence/videos`.
- **Security controls:** stage/event tracking.
- **Gaps:** media routes exposed; retention/compliance policy not formalized.

### Module: Coding Assessment
- **Purpose:** Execute/evaluate candidate code.
- **Business value:** Technical skill measurement.
- **Implementation:** `/api/run_code`, `/api/submit_code`, problem loader in `code_engine`.
- **Data flow:** UI submission -> Judge0/provider -> score + interview context.
- **APIs used:** Judge0 (RapidAPI or self-hosted).
- **DB tables:** results become part of `interviews.details`.
- **Storage:** transient runtime objects.
- **Gaps:** rate limiting/abuse controls not visible.

### Module: Resume Intelligence + Builder
- **Purpose:** ATS scoring, polishing, resume CRUD/PDF generation.
- **Business value:** Candidate preparation and conversion.
- **Implementation:** `/api/upload_resume`, `/api/analyze-resume`, `/api/resume*`.
- **Data flow:** file/json upload -> parser/analyzer -> DB + PDF outputs.
- **APIs used:** LLM integrations.
- **DB tables:** `users.resume_path`, `resumes`.
- **Storage:** `backend/resumes`.
- **Gaps:** local file storage unsuitable for cloud scale/compliance.

### Module: Payments
- **Purpose:** Plan purchase + credit updates.
- **Business value:** Revenue.
- **Implementation:** `/api/payment/create-order`, `/api/payment/verify`.
- **APIs used:** Razorpay.
- **DB tables:** `orders`, `users.plan_id`, `users.interviews_remaining`.
- **Gaps:** bypass paths/testing logic can be exploited if shipped.

### Module Dependency Diagram

```mermaid
graph TD
  FE[Next.js Frontend] --> GW[Backend API Gateway/Monolith]
  FE --> AS[Auth Service Proxy]
  FE --> ADS[Admin Service Proxy]
  FE --> PS[Payment Service Proxy]
  FE --> IS[Interview Service Proxy]
  FE --> CS[Code Service Proxy]
  FE --> RS[Resume Service Proxy]
  FE --> MS[Media Service Proxy]
  FE --> PRS[Proctor Service]

  AS --> GW
  ADS --> GW
  PS --> GW
  IS --> GW
  CS --> GW
  RS --> GW
  MS --> GW

  GW --> DB[(PostgreSQL)]
  GW --> FS[(Local File Storage)]
  GW --> GROQ[Groq]
  GW --> JUDGE0[Judge0]
  GW --> BREVO[Brevo]
  GW --> RAZORPAY[Razorpay]
```

---

## 4) Database Analysis

## ER Overview

```mermaid
erDiagram
  USERS ||--o{ INTERVIEWS : has
  USERS ||--o{ ORDERS : places
  USERS ||--o{ RESUMES : owns
  USERS ||--o{ WORKFLOW_SESSIONS : starts

  USERS {
    int id PK
    text name
    text email UNIQUE
    text phone UNIQUE
    text password
    text photo
    text resume_path
    text role
    text plan_id
    int interviews_remaining
    timestamp created_at
  }

  INTERVIEWS {
    int id PK
    int user_id FK
    timestamp date
    float overall_score
    jsonb details
    text video_path
    text status
    text module_name
  }

  ORDERS {
    int id PK
    int user_id FK
    text order_id
    text payment_id
    float amount
    text status
    timestamp created_at
  }

  RESUMES {
    int id PK
    int user_id FK
    text name
    text email
    text phone
    jsonb skills
    jsonb experience
    jsonb education
    jsonb projects
    float ats_score
    timestamp created_at
  }

  WORKFLOW_SESSIONS {
    text session_id PK
    int user_id FK
    text current_state
    jsonb context
    timestamp created_at
    timestamp updated_at
    timestamp expires_at
  }
```

### Table Notes

- **`users`:** identity + profile + plan/credits. Growth proportional to user onboarding.
- **`interviews`:** high-growth fact table; JSONB details can become large and expensive to query.
- **`orders`:** billing audit trail.
- **`resumes`:** structured resume builder snapshots.
- **`workflow_sessions`:** runtime interview state management.

### Optimization Opportunities

- Add explicit indexes: `interviews(user_id, date DESC)`, `interviews(status)`, `orders(user_id, created_at DESC)`, `workflow_sessions(expires_at)`.
- Consider table partitioning/archival for `interviews`.
- Move bulky evidence/report blobs out of JSON where possible; keep URI references.

---

## 5) Complete Data Storage Trace

## Lifecycle Patterns

### Resume PDF
1. Browser upload (`FormData`)  
2. `/api/upload_resume`  
3. file validation + local write to `backend/resumes`  
4. DB update `users.resume_path`  
5. parser/ATS analysis  
6. retrieval via `/resumes/<filename>` or report generation

### Proctor Screenshots / Evidence Images
1. Browser camera frame/event  
2. `/proctor/process_frame` or `/proctor/event`  
3. violation analysis  
4. image write to `backend/evidence`  
5. reference added in interview details/report  
6. admin/report retrieval

### Videos
1. Browser recording upload  
2. `/api/upload_video`  
3. local save `backend/evidence/videos`  
4. path saved to `interviews.video_path`  
5. stream/download endpoints read path

### Audio (TTS/STT)
1. Upload audio blob -> `/api/transcribe` -> temp file -> Groq Whisper -> temp cleanup  
2. TTS request -> `/api/tts` -> generated `tts_*.wav` local file -> returned/served

### Logs & Audit-like Events
- App logs to stdout logger; some explicit debug file output seen (`debug_error.log` path usage).
- No immutable audit log subsystem or SIEM sink configured.

### Tokens, Sessions, OTP, Cache
- Session-like data primarily client-side (`localStorage`) + server workflow sessions table.
- OTPs are stored in in-memory dict (`otp_storage`) in backend process.
- No Redis/session store present.

### Other Data Types (from requested checklist)

| Data Type | Current State |
|---|---|
| Notifications/Emails | Brevo outbound (OTP/report mail paths) |
| Chats | Not found |
| Analytics Data | Basic stats computed from DB; no analytics warehouse |
| Search Indexes | Not found |
| ML Models | Local CV model asset in backend (`models/`) |
| AI Embeddings/RAG/Vector DB | Not found |
| Temporary Files | Used in transcribe/report generation flows |
| Generated Files | PDF reports, resumes, audio, evidence media |

---

## 6) API Analysis (Complete Surface from Backend Route Inventory)

## Endpoint Groups

- **Auth:** `/api/auth/signup`, `/api/auth/login`, `/api/auth/forgot-password`, `/api/auth/resend-otp`, `/api/auth/verify-otp`, `/api/auth/reset-password`, `/api/auth/logout`, `/api/auth/verify_face`, `/api/auth/invalidate_face_verification`
- **User:** `/api/user/<id>`, `/api/user/profile/update`, `/api/user/profile/photo`, `/api/user/delete`, `/api/user/dashboard/<id>`
- **Interview:** `/api/init_session`, `/api/session/state`, `/api/check_resume`, `/api/interview/question`, `/api/interview/answer`, `/api/interview/save`, `/api/interview/finish`, `/api/interview/terminate`, `/api/interview/reset`
- **Resume:** `/api/upload_resume`, `/api/analyze-resume`, `/api/analyze_resume_ats`, `/api/resume`, `/api/resume/polish`, `/api/resume/builder`, `/resumes/<path>`
- **Code:** `/api/get_problems`, `/api/run_code`, `/api/submit_code`, `/api/report_violation`
- **Proctor:** `/proctor/start`, `/proctor/identity`, `/proctor/status`, `/proctor/reset`, `/proctor/stage`, `/proctor/event`, `/proctor/stop`, `/proctor/process_frame` (+ aliases under `/api/*`)
- **Admin:** `/api/admin/login`, `/api/admin/verify_otp`, `/api/admin/signup`, `/api/admin/candidates`, `/api/admin/interviews`, `/api/admin/stats`, `/api/admin/candidate/<id>`, `/api/admin/download-resume/<id>`, `/api/admin/candidate/<id>/best_report`
- **Payment:** `/api/payment/create-order`, `/api/payment/verify`
- **Media:** `/api/transcribe`, `/api/tts`, `/api/upload_video`, `/api/video/<path>`, `/api/audio/<path>`, `/api/video/stream/<id>`, `/api/video/download/<id>`, `/static/<path>`
- **Health:** `/`, `/api/health`

## API Flow Diagram

```mermaid
sequenceDiagram
  participant U as User Browser
  participant FE as Frontend
  participant API as Backend API
  participant DB as PostgreSQL
  participant FS as File Storage
  participant EXT as External APIs

  U->>FE: Login/Upload/Interview actions
  FE->>API: REST requests
  API->>DB: Read/write user/interview/order/session
  API->>FS: Save/resume/evidence/video/report
  API->>EXT: Groq/Judge0/Razorpay/Brevo
  API-->>FE: JSON/stream/PDF/media URL
  FE-->>U: UI updates + downloads
```

---

## 7) Security Audit

## Security Score: **4.5 / 10**

### Critical Issues
1. **Authorization gaps:** many sensitive endpoints rely on caller-provided IDs or weak header trust.
2. **Password reset flow weakness:** reset endpoint can update by email without bound OTP session proof.
3. **Payment bypass/test logic exposure:** verification bypass conditions present.
4. **Path traversal vector:** `/api/audio/<path:filename>` checks raw path existence.
5. **Secret exposure risk:** `NEXT_PUBLIC_GROQ_API_KEY` injection path in frontend config.

### Medium Issues
- In-memory OTP storage (no persistence/throttling).
- Client `localStorage` sessions are tamper-prone if not strongly server-validated.
- CORS/public-server settings geared for LAN exposure, not strict production policy.
- Local filesystem storage of sensitive evidence and resumes without hardened controls.

### Low Issues
- Duplicate function definitions (`delete_user`) reduce maintainability.
- `typescript.ignoreBuildErrors: true` weakens quality gates.

### Recommended Fixes (Priority)
1. Enforce JWT/cookie auth middleware on all protected routes.
2. Add RBAC policy layer (`candidate`, `admin`, service scopes).
3. Bind OTP verification to signed, short-lived reset tokens.
4. Remove all payment bypass paths from production builds.
5. Fix path canonicalization and serve only whitelisted directories.
6. Move secrets to AWS Secrets Manager; never expose provider keys to browser.
7. Introduce rate limiting, WAF rules, and brute-force protection.

---

## 8) Performance Analysis

### Bottlenecks
- Single large `backend/api.py` and `frontend/app/page.tsx` increase latency/regression risk.
- JSON-heavy `interviews.details` can become expensive for analytics.
- Local file I/O for evidence/report/video becomes a scale bottleneck.
- No caching layer (Redis) for hot metadata/session/rate limits.

### Optimization Recommendations
- Add Redis for session/rate-limit/cache.
- Add DB indexes and query profiling on interview/admin dashboards.
- Move media to object storage + CDN.
- Decompose oversized files into service modules.
- Add async/background job queue for heavy report/media tasks.

### Expected Scaling Limits (Current Design)
- Good for low-to-moderate concurrent usage in a single region.
- Will degrade under high proctoring/media throughput without queue/object storage and horizontal scaling.

---

## 9) AWS Deployment Analysis

## Recommended AWS Services

- **Route 53** (DNS), **ACM** (TLS certs)
- **CloudFront** (global CDN for frontend/static/media)
- **WAF** (L7 protection/rate rules)
- **ALB** (ingress to app services)
- **ECS Fargate** (container runtime)
- **ECR** (image registry)
- **RDS PostgreSQL** (managed DB)
- **S3** (resume/evidence/video/report objects)
- **ElastiCache Redis** (session/cache/rate-limit counters)
- **Secrets Manager + SSM Parameter Store** (secret/config governance)
- **CloudWatch + X-Ray/OpenTelemetry** (logs, metrics, traces)
- **GuardDuty + Security Hub + AWS Backup** (security posture + backups)
- **SNS/SQS** (async processing notifications/jobs)
- **SES** (email provider if replacing Brevo in AWS-native mode)

## AWS Architecture Diagram

```mermaid
graph LR
  U[Users] --> R53[Route53]
  R53 --> CF[CloudFront + WAF]
  CF --> ALB[Application Load Balancer]
  ALB --> FE[ECS Fargate: Frontend]
  ALB --> BE[ECS Fargate: API Services]

  BE --> RDS[(RDS PostgreSQL)]
  BE --> S3[(S3 Buckets: resumes/evidence/reports/media)]
  BE --> REDIS[(ElastiCache Redis)]
  BE --> SQS[SQS Jobs]
  SQS --> WRK[ECS Workers]
  WRK --> S3

  BE --> SM[Secrets Manager]
  FE --> CW[CloudWatch]
  BE --> CW
```

---

## 10) Code Changes Required Before AWS Production

| Current | Problem | Required Change | Reason |
|---|---|---|---|
| Local files in `backend/resumes`, `backend/evidence` | Not durable/scalable | Upload/read via S3 SDK + signed URLs | HA, retention, compliance |
| `NEXT_PUBLIC_GROQ_API_KEY` injection | Secret leakage | Remove from public env; backend-only LLM calls | Security |
| In-memory OTP/session caches | Not multi-instance safe | Redis-backed OTP/session store | Horizontal scaling |
| Header-based admin trust | Spoofable | JWT + RBAC middleware | Authorization correctness |
| Payment bypass logic | Fraud risk | Strict production gates; env-controlled test mode | Revenue protection |
| Weak route auth coverage | Privilege abuse | Route protection matrix + middleware | Data protection |
| Monolithic large modules | Maintainability/perf risk | Split into bounded service modules | Reliability |

### Example Migration Snippet (Local File -> S3)

```python
# before
local_path = os.path.join(UPLOAD_FOLDER, filename)
file.save(local_path)

# after
s3_key = f"resumes/{user_id}/{filename}"
s3_client.upload_fileobj(file.stream, S3_BUCKET, s3_key, ExtraArgs={"ServerSideEncryption": "AES256"})
resume_url = f"s3://{S3_BUCKET}/{s3_key}"
database.update_resume_path(user_id, resume_url)
```

---

## 11) Deployment Strategy Recommendation

## Best Model: **ECS Fargate**

Why:
- Matches existing Dockerized services.
- Lower platform complexity than EKS.
- Better control and portability than full serverless for this workload mix (media/proctoring/stateful APIs).

### CI/CD Architecture
- GitHub Actions (or CodePipeline) stages: lint -> test -> security scan -> build -> push ECR -> deploy ECS.
- Blue/green deploy with ALB weighted target groups.
- Auto rollback on health/alarm breach.

### Monitoring & DR
- CloudWatch dashboards/alarms + centralized JSON logs.
- Daily RDS snapshots + PITR.
- S3 versioning + lifecycle + cross-region replication for critical evidence/report buckets.

### Cost Estimate (Initial)
- **Small production footprint (1-2k active users/month):** approx **$700-$1,800/month**
- Components: ECS tasks, RDS, ALB, NAT, S3, CloudWatch, Redis, data transfer.

---

## 12) DevOps Documentation Audit

### Docker/Docker Compose Review
- Dockerfiles exist for all service folders.
- Compose is complete for local orchestration but not production-safe (broad public port exposure, no secret manager integration, no autoscaling).

### Missing Artifacts
- Kubernetes manifests/Helm charts: **Not present**
- Terraform/CloudFormation/CDK: **Not present**
- GitHub Actions/CodePipeline configs: **Not present**

### Monitoring Stack (Current vs Target)
- **Current:** app logs, basic health endpoints.
- **Target:** CloudWatch Logs + Metrics + Traces + alerting; structured logs with correlation IDs.

---

## 13) Visual Report (Mermaid)

## Authentication Flow

```mermaid
flowchart TD
  A[Login/Signup Request] --> B[Backend Auth Endpoint]
  B --> C[DB User Lookup/Create]
  C --> D[Password Hash Verify]
  D --> E[Session/JWT Issue - recommended]
  E --> F[Protected API Access]
```

## File Upload Flow

```mermaid
flowchart TD
  U[User Uploads Resume/Media] --> FE[Frontend FormData]
  FE --> API[Upload Endpoint]
  API --> V[Validation + Sanitization]
  V --> S[(Storage: Local now, S3 target)]
  API --> DB[(DB metadata path)]
  DB --> R[Retrieval via signed URL/static route]
```

## Deployment Pipeline Diagram

```mermaid
graph LR
  DEV[Developer Push] --> CI[CI: lint/test/scan]
  CI --> IMG[Build + Push ECR]
  IMG --> DEPLOY[Deploy ECS Blue/Green]
  DEPLOY --> VERIFY[Health + Synthetic checks]
  VERIFY -->|pass| PROD[Production]
  VERIFY -->|fail| ROLLBACK[Auto Rollback]
```

## Data Storage Lifecycle Diagram

```mermaid
flowchart LR
  CREATE[Data Created] --> PROCESS[Validation/Processing]
  PROCESS --> STORE[(DB/S3)]
  STORE --> RETRIEVE[API Retrieval]
  RETRIEVE --> ARCHIVE[Lifecycle/Retention]
  ARCHIVE --> DELETE[Policy-based Deletion]
```

## Security Architecture Diagram

```mermaid
graph TD
  U[Client] --> WAF[WAF + TLS]
  WAF --> ALB[ALB]
  ALB --> APP[API Services]
  APP --> IAM[IAM Role Access]
  APP --> SEC[Secrets Manager]
  APP --> DB[(RDS)]
  APP --> OBJ[(S3 KMS Encrypted)]
  APP --> LOG[CloudWatch + SIEM]
```

---

## 14) Risks, Recommendations, and Roadmap

### Top Risks
1. Authorization and session integrity gaps.
2. Secret exposure and insecure defaults.
3. Payment verification bypass conditions.
4. Local storage of sensitive files in production topology.
5. Missing CI/CD + IaC controls.

### 30/60/90 Day Roadmap

- **30 days:** auth hardening, secret cleanup, payment lockdown, path traversal fix, build gate enforcement.
- **60 days:** S3 migration, Redis integration, observability baseline, CI/CD pipeline + ECR scan.
- **90 days:** ECS blue/green production rollout, DR testing, performance tuning, service boundary refactor.

---

## 15) Production Readiness Checklist

- [ ] JWT/cookie auth middleware and RBAC on all protected routes  
- [ ] No public exposure of provider secrets (`NEXT_PUBLIC_*` cleanup)  
- [ ] S3 object storage migration complete (resumes/evidence/videos/reports)  
- [ ] Redis for OTP/session/rate-limiting  
- [ ] WAF + strict CORS + HTTPS-only  
- [ ] CI/CD with security scanning and rollback  
- [ ] Observability dashboards + alerts + trace IDs  
- [ ] Backup, retention, and DR runbooks tested  
- [ ] Load test and capacity baseline documented  
- [ ] Penetration test and dependency vulnerability review completed

---

## 16) Migration Commands (Reference)

```bash
# Build and push (example)
docker build -t interview-backend:prod ./backend
docker tag interview-backend:prod <account>.dkr.ecr.<region>.amazonaws.com/interview-backend:prod
docker push <account>.dkr.ecr.<region>.amazonaws.com/interview-backend:prod

# ECS deploy (example placeholder)
aws ecs update-service --cluster interview-prod --service backend --force-new-deployment
```

---

## 17) Audit Method and Scope Notes

- Audit covered all meaningful code/config/infrastructure artifacts in the repository and excluded known generated/cache files from deep semantic review.
- Evidence sources include route declarations, DB schema definitions, compose/service wiring, env templates, frontend integration layers, and operational docs/scripts.
- A separate line-by-line review can be produced as an appendix if required for formal governance.

