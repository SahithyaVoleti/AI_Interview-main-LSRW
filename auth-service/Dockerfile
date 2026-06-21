FROM python:3.10-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY shared /app/shared
COPY auth-service /app/auth-service
RUN pip install --no-cache-dir -e /app/shared \
    && pip install --no-cache-dir -r /app/auth-service/requirements.txt
WORKDIR /app/auth-service
EXPOSE 5002
CMD ["gunicorn", "--bind", "0.0.0.0:5002", "--workers", "2", "--timeout", "120", "app:app"]
