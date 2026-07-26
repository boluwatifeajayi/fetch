"""Validates event payloads against the shared JSON Schema contracts in
/shared/events at the repo root — see payment-service's identical-in-
spirit module for the full rationale. Not shared code (separate service,
separate venv), same convention and same underlying schema files.
"""

import json
from pathlib import Path

import jsonschema

# services/driver-matching-service/app/core/schema_validator.py -> repo
# root is 4 levels up (core -> app -> driver-matching-service -> services -> fetch).
SCHEMA_DIR = Path(__file__).resolve().parents[4] / "shared" / "events"

SCHEMA_INDEX: dict[str, dict[int, str]] = {
    "payment.succeeded": {1: "payment.succeeded.v1.schema.json"},
    "driver.assigned": {1: "driver.assigned.v1.schema.json"},
    "driver.assignment_failed": {1: "driver.assignment_failed.v1.schema.json"},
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
    pass


def validate_event(routing_key: str, schema_version: int, payload: dict) -> None:
    versions = SCHEMA_INDEX.get(routing_key)
    if not versions:
        raise SchemaContractViolationError(f"no schema contract registered for routing key {routing_key!r}")
    schema_file = versions.get(schema_version)
    if not schema_file:
        raise SchemaContractViolationError(
            f"no schema contract registered for {routing_key} schemaVersion {schema_version} "
            f"(known versions: {sorted(versions)})"
        )
    validator = _load_validator(schema_file)
    errors = sorted(validator.iter_errors(payload), key=lambda e: list(e.path))
    if errors:
        messages = "; ".join(f"{'.'.join(str(p) for p in e.path) or '(root)'}: {e.message}" for e in errors)
        raise SchemaContractViolationError(f"{routing_key} v{schema_version} failed schema validation: {messages}")
