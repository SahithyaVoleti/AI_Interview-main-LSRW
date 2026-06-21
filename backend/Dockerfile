# Use an official Python runtime as a parent image
FROM python:3.10-slim

# Set environment variables
ENV PYTHONDONTWRITEBYTECODE 1
ENV PYTHONUNBUFFERED 1

# Set the working directory in the container
WORKDIR /app

# Install system dependencies
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    libgl1 \
    libglib2.0-0 \
    libsm6 \
    libxext6 \
    libxrender-dev \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

# Copy only the requirements file first for better caching
COPY requirements.txt .

# Install Python dependencies
# Using --no-cache-dir to keep the image slim
RUN pip install --no-cache-dir -r requirements.txt

# Pre-download YOLO weights so proctoring works offline in containers
RUN python -c "from ultralytics import YOLO; YOLO('yolov8n.pt')"

# Copy the rest of the backend application code
COPY . .

ENV EVIDENCE_DIR=/data/evidence
RUN mkdir -p /data/evidence

# Expose the port the app runs on
EXPOSE 5000

# Run the application
# We use Gunicorn for production instead of the Flask dev server
CMD ["sh", "-c", "gunicorn --bind 0.0.0.0:5000 --workers ${GUNICORN_WORKERS:-2} --timeout 120 api:app"]
