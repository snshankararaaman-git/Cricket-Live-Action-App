FROM python:3.12-slim

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    DATA_DIR=/data \
    FORCE_HTTPS=1 \
    PORT=8080

RUN mkdir -p /data /app/data

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app.py auth_util.py seed_players.py serve.py ./
COPY templates ./templates
COPY static ./static
COPY data/access_bootstrap.json ./data/access_bootstrap.json

EXPOSE 8080

# Bind 0.0.0.0:8080 — must match fly.toml internal_port
CMD ["python", "serve.py"]
