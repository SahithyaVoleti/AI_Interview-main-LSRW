FROM python:3.10-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY shared /app/shared
COPY code-service /app/code-service
RUN pip install --no-cache-dir -e /app/shared \
    && pip install --no-cache-dir -r /app/code-service/requirements.txt
WORKDIR /app/code-service
EXPOSE 5006
CMD ["gunicorn", "--bind", "0.0.0.0:5006", "--workers", "2", "--timeout", "120", "app:app"]
