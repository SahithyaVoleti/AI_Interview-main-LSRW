# Stage 1: Building the app (Next.js 16 requires Node >= 20.9)
# Build context must be repo root so LSRW/ is available (see docker-compose.yml).
FROM node:20-alpine AS builder

WORKDIR /app

# NEXT_PUBLIC_* are inlined into the client bundle at build time (not at container run time).
ARG NEXT_PUBLIC_API_URL=http://localhost:5000
ARG NEXT_PUBLIC_AUTH_API_URL=http://localhost:5002
ARG NEXT_PUBLIC_ADMIN_API_URL=http://localhost:5003
ARG NEXT_PUBLIC_PAYMENT_API_URL=http://localhost:5004
ARG NEXT_PUBLIC_INTERVIEW_API_URL=http://localhost:5005
ARG NEXT_PUBLIC_CODE_API_URL=http://localhost:5006
ARG NEXT_PUBLIC_RESUME_API_URL=http://localhost:5007
ARG NEXT_PUBLIC_MEDIA_API_URL=http://localhost:5009
ARG NEXT_PUBLIC_PROCTOR_API_URL=http://localhost:5051

ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
ENV NEXT_PUBLIC_AUTH_API_URL=$NEXT_PUBLIC_AUTH_API_URL
ENV NEXT_PUBLIC_ADMIN_API_URL=$NEXT_PUBLIC_ADMIN_API_URL
ENV NEXT_PUBLIC_PAYMENT_API_URL=$NEXT_PUBLIC_PAYMENT_API_URL
ENV NEXT_PUBLIC_INTERVIEW_API_URL=$NEXT_PUBLIC_INTERVIEW_API_URL
ENV NEXT_PUBLIC_CODE_API_URL=$NEXT_PUBLIC_CODE_API_URL
ENV NEXT_PUBLIC_RESUME_API_URL=$NEXT_PUBLIC_RESUME_API_URL
ENV NEXT_PUBLIC_MEDIA_API_URL=$NEXT_PUBLIC_MEDIA_API_URL
ENV NEXT_PUBLIC_PROCTOR_API_URL=$NEXT_PUBLIC_PROCTOR_API_URL

COPY frontend/package.json frontend/package-lock.json* ./
RUN npm install --frozen-lockfile

COPY frontend/ .
COPY LSRW /LSRW
# LSRW sources import npm packages; resolve via frontend node_modules
RUN ln -s /app/node_modules /LSRW/node_modules

ENV NEXT_TELEMETRY_DISABLED=1

# ===== INSERT THESE TWO VARIABLES =====
ARG NEXT_PUBLIC_GROQ_API_KEY
ENV NEXT_PUBLIC_GROQ_API_KEY=$NEXT_PUBLIC_GROQ_API_KEY

ARG NEXT_PUBLIC_LSRW_API_URL
ENV NEXT_PUBLIC_LSRW_API_URL=$NEXT_PUBLIC_LSRW_API_URL
# =====================================

RUN npm run build

# Stage 2: Run the app
FROM node:20-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME=0.0.0.0

COPY --from=builder /app/public ./public
COPY --from=builder /app/.next ./.next
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json

EXPOSE 3000

CMD ["npm", "start"]