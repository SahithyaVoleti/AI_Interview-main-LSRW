FROM python:3.10-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY shared /app/shared
COPY resume-service /app/resume-service
RUN pip install --no-cache-dir -e /app/shared \
    && pip install --no-cache-dir -r /app/resume-service/requirements.txt
WORKDIR /app/resume-service
EXPOSE 5007
CMD ["gunicorn", "--bind", "0.0.0.0:5007", "--workers", "2", "--timeout", "120", "app:app"]
