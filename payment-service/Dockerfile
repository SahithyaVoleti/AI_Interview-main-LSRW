FROM python:3.10-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY shared /app/shared
COPY payment-service /app/payment-service
RUN pip install --no-cache-dir -e /app/shared \
    && pip install --no-cache-dir -r /app/payment-service/requirements.txt
WORKDIR /app/payment-service
EXPOSE 5004
CMD ["gunicorn", "--bind", "0.0.0.0:5004", "--workers", "2", "--timeout", "120", "app:app"]
