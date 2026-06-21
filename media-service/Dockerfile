FROM python:3.10-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY shared /app/shared
COPY media-service /app/media-service
RUN pip install --no-cache-dir -e /app/shared \
    && pip install --no-cache-dir -r /app/media-service/requirements.txt
WORKDIR /app/media-service
EXPOSE 5009
CMD ["gunicorn", "--bind", "0.0.0.0:5009", "--workers", "2", "--timeout", "120", "app:app"]
