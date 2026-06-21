FROM python:3.10-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY shared /app/shared
COPY interview-service /app/interview-service
RUN pip install --no-cache-dir -e /app/shared \
    && pip install --no-cache-dir -r /app/interview-service/requirements.txt
WORKDIR /app/interview-service
EXPOSE 5005
CMD ["gunicorn", "--bind", "0.0.0.0:5005", "--workers", "2", "--timeout", "180", "app:app"]
