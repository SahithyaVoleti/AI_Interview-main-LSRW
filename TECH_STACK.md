# Technology stack & routing reference

This document summarizes the **frontend**, **backend**, **database**, and **routing** layout for the **Interview.AI** codebase (main Flask app under `backend/` and Next.js under `frontend/`).

---

## 1. Frontend

| Layer | Technology | Notes |
|--------|------------|--------|
| **Framework** | **Next.js** `^16.2.4` | App Router (`app/` directory). |
| **UI library** | **React** `19.2.3`, **React DOM** `19.2.3` | Client components where `"use client"` is used. |
| **Language** | **TypeScript** `^5` | Strict typing optional (`ignoreBuildErrors` may be set in `next.config`). |
| **Styling** | **Tailwind CSS** `^4` | With `@tailwindcss/postcss`. |
| **Icons** | **lucide-react** | Icon set. |
| **Charts** | **recharts** `^3.7.0` | Dashboard analytics. |
| **Code editor** | **@monaco-editor/react** `^4.7.0` | Coding round / practice. |
| **Animation** | **framer-motion** `^12.30.0` | UI motion. |
| **AI / APIs (client)** | **openai** `^6.33.0` | Used from the browser for OpenAI-backed features where wired. |
| **TTS helper** | **google-tts-api** `^0.0.6` | Legacy/helper usage where referenced. |
| **Linting** | **ESLint** `^9`, **eslint-config-next** `16.1.1` | Next.js ESLint preset. |
| **Payments (browser)** | **Razorpay Checkout** | Loaded via `<script src="https://checkout.razorpay.com/v1/checkout.js">` in `app/layout.tsx`. |

### Frontend routing (Next.js App Router)

Routes are **file-based** under `app/`. Each folder with a `page.tsx` is a URL path.

| Path | Purpose (typical) |
|------|-------------------|
| `/` | Landing / interview flow (`page.tsx`) |
| `/login`, `/signup`, `/signup-manual` | Auth |
| `/forgot-password` | Password recovery |
| `/dashboard`, `/dashboard/resume-builder` | User dashboard & resume tools |
| `/resume-upload`, `/resume-builder` | Resume flows |
| `/instructions` | Pre-interview instructions |
| `/pricing`, `/features`, `/about`, `/contact` | Marketing / info |
| `/privacy`, `/terms` | Legal |
| `/code` | Practice coding |
| `/admin`, `/admin-login`, `/admin-signup` | Admin |
| `/test-payment` | Payment testing |

### Next.js API routes (edge/server handlers)

| Route | File | Role |
|-------|------|------|
| `POST /api/tts` | `app/api/tts/route.ts` | Server-side TTS proxy for the UI (avoids exposing keys in the browser). |

> Other backend capabilities (resume upload, interview, proctoring, reports, etc.) are provided by the **Python Flask API** (see below), not by Next.js route handlers—except this TTS route.

### Environment (frontend)

| Variable | Purpose |
|----------|---------|
| `NEXT_PUBLIC_API_URL` | Browser → Flask base URL (e.g. `http://127.0.0.1:5000`). |
| `INTERNAL_BACKEND_URL` | Server-side Next.js → backend (e.g. Docker service name). |

---

## 2. Backend (primary production path)

| Layer | Technology | Notes |
|--------|------------|--------|
| **Framework** | **Flask** | Main application in `backend/api.py`. |
| **Server** | **Werkzeug** (dev), **gunicorn** (production per `requirements.txt`) | `python api.py` runs the dev server (default **port 5000** in typical setup). |
| **HTTP / WSGI** | **werkzeug**, **gunicorn** | |
| **Auth / passwords** | **flask-bcrypt** | Password hashing. |
| **CORS** | **flask-cors** | Cross-origin access for the Next.js origin. |
| **Multipart uploads** | **python-multipart** (also listed for FastAPI-style stacks) | Resume/file uploads. |
| **Payments** | **razorpay** | Server-side order creation / verification. |
| **Config** | **python-dotenv** | `.env` loading. |

### Optional second backend process

| Component | Technology | Notes |
|-----------|------------|--------|
| **Standalone proctor worker** | `backend/run_proctor_server.py` | Can host **`/proctor/*`** on a separate port (e.g. `PROCTOR_PORT=5051`) for split deployment. Normally the **same proctor blueprint** is registered on the main Flask app. |

### AI / ML / media (Flask ecosystem)

| Area | Libraries (from `backend/requirements.txt`) |
|------|---------------------------------------------|
| **LLM / fast inference** | **groq** |
| **PDF reports** | **reportlab**, **pdfminer.six**, **pypdf2**, **pymupdf** |
| **Vision / proctoring** | **opencv-python**, **numpy**, **mediapipe**, **face-recognition**, **ultralytics** (YOLO), **deepface**, **tensorflow** |
| **PyTorch (CPU wheels)** | **torch**, **torchvision**, **torchaudio** |
| **TTS** | **gtts**, **pyttsx3**, **edge-tts** |
| **Plotting** | **matplotlib** |
| **HTTP client** | **requests** |
| **Video** | **imageio-ffmpeg**, **scikit-image** |
| **Testing** | **pytest** |

---

## 3. Database

### Primary app (`backend/database.py`)

| Aspect | Detail |
|--------|--------|
| **Primary DB** | **PostgreSQL** via **psycopg2** / **psycopg2-binary** |
| **Connection** | Env vars: `DB_HOST`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `DB_PORT`, or **`DATABASE_URL`** |
| **Password hashing** | **Flask-Bcrypt** (`bcrypt`) integrated with the Flask app |

The module still defines `DB_NAME = "ai_interviewer.db"` for legacy naming; **runtime access is PostgreSQL-first** per `get_db_connection()` (SQLite import exists at top of file for older paths—confirm your deployed branch).

---

## 4. Flask HTTP API routes (reference)

Base URL example: `http://127.0.0.1:5000`. All paths below are **relative** to that origin.

### Authentication & user

| Method | Path |
|--------|------|
| POST | `/api/auth/signup`, `/api/auth/login`, `/api/auth/logout` |
| POST | `/api/auth/verify_face`, `/api/auth/forgot-password`, `/api/auth/resend-otp`, `/api/auth/verify-otp`, `/api/auth/reset-password` |
| GET | `/api/user/<user_id>` |
| POST | `/api/user/profile/update`, `/api/user/delete` |
| GET | `/api/user/dashboard/<user_id>` |

### Admin

| Method | Path |
|--------|------|
| POST | `/api/admin/signup`, `/api/admin/login`, `/api/admin/verify_otp` |
| GET | `/api/admin/candidates`, `/api/admin/interviews`, `/api/admin/stats` |
| DELETE | `/api/admin/candidate/<user_id>` |
| GET | `/api/admin/download-resume/<user_id>`, `/api/admin/resume/<user_id>` |
| GET | `/api/admin/candidate/<user_id>/best_report` |

### Payments

| Method | Path |
|--------|------|
| POST | `/api/payment/create-order`, `/api/payment/verify` |

### Interview session & flow

| Method | Path |
|--------|------|
| POST | `/api/init_session`, `/api/upload_resume`, `/api/upload_video` |
| GET | `/api/check_resume`, `/api/session/state` |
| GET | `/api/interview/question` |
| POST | `/api/interview/answer`, `/api/interview/finish`, `/api/interview/reset`, `/api/interview/save`, `/api/interview/terminate` |
| POST | `/api/generate_video` |
| GET | `/api/report`, `/api/download_report`, `/api/download_report/<interview_id>` |

### Coding & drills

| Method | Path |
|--------|------|
| GET | `/api/get_problems`, `/api/prep_drills` |
| POST | `/api/submit_code`, `/api/report_violation` |

### Resume & ATS

| Method | Path |
|--------|------|
| POST | `/api/analyze-resume`, `/api/resume/polish`, `/api/resume/builder` |
| GET/POST | `/api/analyze_resume_ats` |
| GET/POST/PUT/DELETE | `/api/resume` |

### Media & static

| Method | Path |
|--------|------|
| GET | `/resumes/<filename>`, `/static/<filename>` |
| GET | `/api/tts`, `/api/video/<filename>`, `/api/audio/<filename>` |
| GET | `/api/video/stream/<interview_id>`, `/api/video/download/<interview_id>` |

### Health & root

| Method | Path |
|--------|------|
| GET | `/`, `/api/health` |

> **Note:** The interview UI (`app/page.tsx`) may call **`POST /api/transcribe`** for audio transcription. That route is **not** registered in `backend/api.py` in this tree—if transcription fails in dev, add or proxy that endpoint to your STT provider.

---

## 6. Proctoring HTTP routes (Flask blueprint)

Registered from `backend/services/proctor_routes.py` (same Flask app as `api.py`, or standalone `run_proctor_server.py`).

| Method | Path | Aliases |
|--------|------|---------|
| POST | `/proctor/start` | `/api/start_monitoring` |
| POST | `/proctor/identity` | — |
| GET | `/proctor/status` | — |
| POST | `/proctor/reset` | — |
| POST | `/proctor/stage` | — |
| POST | `/proctor/event` | — |
| POST | `/proctor/stop` | `/api/stop_monitoring` |
| POST | `/proctor/process_frame` | — |

**Proctoring engine** implementation: `backend/proctoring_engine/service.py` (MediaPipe, YOLO, OpenCV, etc., per requirements).

---

## 7. End-to-end request flow (typical)

1. **Browser** loads **Next.js** (port **3000** in dev).
2. Client calls **`NEXT_PUBLIC_API_URL`** (Flask **:5000**) for REST APIs: auth, resume, interview, reports, payments.
3. **Proctoring** uses **`/proctor/*`** on the same Flask origin (or a dedicated proctor port if split).
4. **TTS** may go to **`POST /api/tts`** on the **Next.js** server (proxy), depending on page implementation.
5. **Razorpay** checkout runs in the browser; verification hits Flask **`/api/payment/verify`**.

---

## 8. Repository layout (high level)

```
frontend/          # Next.js App Router
backend/           # Flask api.py, manager, database, proctoring_engine
```

---

*Generated from the repository layout and dependency files. Adjust ports and env vars to match your `.env` and deployment.*

---

## Microservice split layout (June 2026)

The backend is now split into deployable folders (LSRW-style), each with its own `app.py`, `Dockerfile`, and port:

- `auth-service` (`5002`) for `/api/auth/*`, `/api/user/*`
- `admin-service` (`5003`) for `/api/admin/*`
- `payment-service` (`5004`) for `/api/payment/*`
- `interview-service` (`5005`) for interview/session/report flows
- `code-service` (`5006`) for coding APIs
- `resume-service` (`5007`) for resume and ATS APIs
- `media-service` (`5009`) for TTS/STT/media APIs
- `proctor-service` (`5051`) for `/proctor/*`

Shared modules are in `shared/interview_shared`.
