FROM python:3.10-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential libgl1 libglib2.0-0 libsm6 libxext6 libxrender-dev \
    && apt-get clean && rm -rf /var/lib/apt/lists/*
COPY shared /app/shared
COPY backend /app/backend
COPY proctor-service /app/proctor-service
RUN pip install --no-cache-dir -e /app/shared \
    && pip install --no-cache-dir -r /app/backend/requirements.txt \
    && pip install --no-cache-dir -r /app/proctor-service/requirements.txt \
    && python -c "from ultralytics import YOLO; YOLO('yolov8n.pt')"
WORKDIR /app/proctor-service
ENV EVIDENCE_DIR=/data/evidence
RUN mkdir -p /data/evidence
EXPOSE 5051
CMD ["gunicorn", "--bind", "0.0.0.0:5051", "--workers", "1", "--worker-class", "gthread", "--threads", "4", "--timeout", "180", "app:app"]
