"""Validates event payloads against the shared JSON Schema contracts in
/shared/events at the repo root — the single source of truth every
service (Node and Python) validates against, rather than each service
defining order.created's shape in its own head.

Two call sites use this:
- messaging.py's publish_event(), producer-side: an event that doesn't
  match its own contract is never published — fail fast, before
  RabbitMQ ever sees it.
- events/consumer.py, consumer-side: an extra safety net in case another
  producer bypasses validation or an older service is still running.
  A contract violation here becomes a SchemaViolationError, the same
  poison category a malformed/missing field already produces — no new
  failure path needed downstream (DLQ, inbox FAILED all just work).

Not shared code with notification-service or driver-matching-service's
identical-in-spirit module — same convention (routing_key + schemaVersion
-> compiled validator, cached), same underlying schema files, separate
per-service glue, matching how messaging.py/poison.py are already
duplicated per service in this system.
"""

import json
import os
from pathlib import Path

import jsonschema

from app.core.metrics_worker import meter

# services/payment-service/app/core/schema_validator.py -> repo root is
# 4 levels up (core -> app -> payment-service -> services -> fetch) —
# true in local dev, but not inside a Docker image: the build only
# copies this one service's directory, so the same relative climb runs
# out of parent directories entirely (verified live: IndexError on
# parents[4]). SCHEMA_DIR lets the Dockerfile override this with
# wherever it actually staged a copy of shared/events instead of trying
# to recreate the exact same directory depth artificially.
_env_schema_dir = os.environ.get("SCHEMA_DIR")
SCHEMA_DIR = Path(_env_schema_dir) if _env_schema_dir else Path(__file__).resolve().parents[4] / "shared" / "events"

# Both fed by the one choke point every event in this service passes
# through (validate_event below), producer and consumer side alike —
# these are what Dashboard 3 (Messaging) reads for "contract validation
# failures" and "event version usage" instead of scraping logs.
contract_validation_failures_total = meter.create_counter(
    "contract_validation_failures_total", description="Events rejected by JSON Schema contract validation"
)
event_schema_version_total = meter.create_counter(
    "event_schema_version_total", description="Events that passed contract validation, by routing key and schema version"
)

# Only the routing keys this service actually publishes or consumes need
# an entry — an event type with no schema registered here is a bug to
# fix (add the schema and register it), not something to silently skip.
SCHEMA_INDEX: dict[str, dict[int, str]] = {
    "order.created": {1: "order.created.v1.schema.json", 2: "order.created.v2.schema.json"},
    "driver.assignment_failed": {1: "driver.assignment_failed.v1.schema.json"},
    "payment.succeeded": {1: "payment.succeeded.v1.schema.json"},
    "payment.refunded": {1: "payment.refunded.v1.schema.json"},
}

_validators: dict[str, jsonschema.Draft7Validator] = {}


def _load_validator(schema_file: str) -> jsonschema.Draft7Validator:
    validator = _validators.get(schema_file)
    if validator is not None:
        return validator
    schema = json.loads((SCHEMA_DIR / schema_file).read_text())
    validator = jsonschema.Draft7Validator(schema)
    _validators[schema_file] = validator
    return validator


class SchemaContractViolationError(Exception):
    """Not a PoisonMessageError itself — callers on the consumer side
    wrap this into a SchemaViolationError (see consumer.py), and the
    producer side (messaging.py) catches it directly. Kept independent
    of poison.py so this module has no dependency on payment-service's
    own error taxonomy — driver-matching-service's equivalent has no
    poison.py at all and still needs this exact class."""


def validate_event(routing_key: str, schema_version: int, payload: dict) -> None:
    versions = SCHEMA_INDEX.get(routing_key)
    if not versions:
        contract_validation_failures_total.add(1, {"routing_key": routing_key, "reason": "unregistered_routing_key"})
        raise SchemaContractViolationError(f"no schema contract registered for routing key {routing_key!r}")
    schema_file = versions.get(schema_version)
    if not schema_file:
        contract_validation_failures_total.add(1, {"routing_key": routing_key, "reason": "unregistered_version"})
        raise SchemaContractViolationError(
            f"no schema contract registered for {routing_key} schemaVersion {schema_version} "
            f"(known versions: {sorted(versions)})"
        )
    validator = _load_validator(schema_file)
    errors = sorted(validator.iter_errors(payload), key=lambda e: list(e.path))
    if errors:
        contract_validation_failures_total.add(1, {"routing_key": routing_key, "reason": "schema_mismatch"})
        messages = "; ".join(f"{'.'.join(str(p) for p in e.path) or '(root)'}: {e.message}" for e in errors)
        raise SchemaContractViolationError(f"{routing_key} v{schema_version} failed schema validation: {messages}")

    event_schema_version_total.add(1, {"routing_key": routing_key, "schema_version": str(schema_version)})
