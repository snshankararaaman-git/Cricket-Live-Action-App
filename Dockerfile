FROM python:3.12-slim

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    DATA_DIR=/data \
    FORCE_HTTPS=1

RUN mkdir -p /data

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app.py auth_util.py seed_players.py serve.py ./
COPY templates ./templates
COPY static ./static
COPY data/access_bootstrap.json ./data/access_bootstrap.json

EXPOSE 5050
# Cloud platforms set PORT; default for local docker
CMD ["sh", "-c", "python serve.py"]
