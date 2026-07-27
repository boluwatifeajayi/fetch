# Build context is the repo root (see docker-compose.yml), not this
# directory — needed so shared/events (below) is reachable at all.
FROM python:3.11-slim

WORKDIR /app

COPY services/payment-service/requirements.txt .

# Runs as root (default) — needs to write into system site-packages,
# which the unprivileged user created below deliberately can't.
RUN pip install --no-cache-dir -r requirements.txt

# python:3.11-slim has no pre-made unprivileged user the way node:alpine
# does, so one is created explicitly here, before the chown'd copy below
# so the app's own files land owned by it rather than root.
RUN useradd --create-home --shell /bin/bash appuser
COPY --chown=appuser:appuser services/payment-service/. .
# Message contracts (see app/core/schema_validator.py) validate against
# these — SCHEMA_DIR below points schema_validator.py at this copy
# instead of its default parents[]-climbing resolution, which assumes
# the full monorepo checkout and breaks in a single-service image
# (verified live: IndexError climbing past a nonexistent parent).
COPY --chown=appuser:appuser shared/events ./shared/events

EXPOSE 3005

ENV PORT=3005
ENV HOST=0.0.0.0
ENV SCHEMA_DIR=/app/shared/events

USER appuser
CMD ["sh", "-c", "uvicorn app.main:app --host $HOST --port $PORT"]
