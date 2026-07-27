FROM python:3.11-slim

WORKDIR /app

COPY requirements.txt .

# Runs as root (default) — needs to write into system site-packages,
# which the unprivileged user created below deliberately can't.
RUN pip install --no-cache-dir -r requirements.txt

# python:3.11-slim has no pre-made unprivileged user the way node:alpine
# does, so one is created explicitly here, before the chown'd copy below
# so the app's own files land owned by it rather than root.
RUN useradd --create-home --shell /bin/bash appuser
COPY --chown=appuser:appuser . .

EXPOSE 3005

ENV PORT=3005
ENV HOST=0.0.0.0

USER appuser
CMD ["sh", "-c", "uvicorn app.main:app --host $HOST --port $PORT"]
