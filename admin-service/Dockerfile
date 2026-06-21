FROM python:3.10-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY shared /app/shared
COPY admin-service /app/admin-service
RUN pip install --no-cache-dir -e /app/shared \
    && pip install --no-cache-dir -r /app/admin-service/requirements.txt
WORKDIR /app/admin-service
EXPOSE 5003
CMD ["gunicorn", "--bind", "0.0.0.0:5003", "--workers", "2", "--timeout", "120", "app:app"]
