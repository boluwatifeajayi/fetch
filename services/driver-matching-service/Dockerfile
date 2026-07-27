# Build context is the repo root (see docker-compose.yml), not this
# directory — needed so shared/events (below) is reachable at all.
FROM python:3.11-slim

WORKDIR /app

COPY services/driver-matching-service/requirements.txt .

# Runs as root (default) — needs to write into system site-packages,
# which the unprivileged user created below deliberately can't.
RUN pip install --no-cache-dir -r requirements.txt

# python:3.11-slim has no pre-made unprivileged user the way node:alpine
# does, so one is created explicitly here, before the chown'd copy below
# so the app's own files land owned by it rather than root.
RUN useradd --create-home --shell /bin/bash appuser
COPY --chown=appuser:appuser services/driver-matching-service/. .
# Message contracts (see app/core/schema_validator.py) — see
# payment-service's identical-in-spirit Dockerfile for the full
# rationale (SCHEMA_DIR below points at this copy instead of the
# default parents[]-climbing resolution, which breaks in a
# single-service image).
COPY --chown=appuser:appuser shared/events ./shared/events

EXPOSE 3004

ENV PORT=3004
ENV HOST=0.0.0.0
ENV SCHEMA_DIR=/app/shared/events

USER appuser
CMD ["sh", "-c", "uvicorn app.main:app --host $HOST --port $PORT"]
