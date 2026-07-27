// Validates event payloads against the shared JSON Schema contracts in
// /shared/events at the repo root — see order-service's identical-in-
// spirit module for the full rationale. notification-service is
// consumer-only (order.created, order.confirmed, order.cancelled): pure
// defense-in-depth here, an extra safety net in case the producer's own
// validation was bypassed or an older service is still running. Not
// shared code with order-service (separate package), same convention
// and same underlying schema files.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// Named import, not `import Ajv from "ajv"` — under real ESM (NodeNext
// resolution) the default import resolves to ajv's module namespace
// object rather than the constructable class.
import { Ajv } from 'ajv';
import type { ValidateFunction } from 'ajv';
import { metrics } from '@opentelemetry/api';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// services/notification-service/src/events -> repo root is 4 levels up
// (events -> src -> notification-service -> services -> fetch) — true
// in local dev, but not inside a Docker image (only this one service's
// directory gets copied). SCHEMA_DIR lets the Dockerfile override this
// with wherever it actually staged a copy of shared/events — see
// order-service's identical-in-spirit module for the full rationale.
const SCHEMA_DIR = process.env.SCHEMA_DIR || path.resolve(__dirname, '../../../../shared/events');

const ajv = new Ajv({ allErrors: true });
const compiledValidators = new Map<string, ValidateFunction>();

// metrics.getMeter() directly, not an imported config/metrics.js
// singleton — see order-service's identical-in-spirit module for why
// (this service is single-process today, but this is the robust
// convention regardless: it defers to whatever provider is globally
// registered in the calling process, rather than assuming it knows).
const meter = metrics.getMeter('schema-validator');
const contractValidationFailuresTotal = meter.createCounter('contract_validation_failures_total', {
  description: 'Events rejected by JSON Schema contract validation',
});
const eventSchemaVersionTotal = meter.createCounter('event_schema_version_total', {
  description: 'Events that passed contract validation, by routing key and schema version',
});

const SCHEMA_INDEX: Record<string, Record<number, string>> = {
  'order.created': { 1: 'order.created.v1.schema.json', 2: 'order.created.v2.schema.json' },
  'order.confirmed': { 1: 'order.confirmed.v1.schema.json' },
  'order.cancelled': { 1: 'order.cancelled.v1.schema.json' },
};

export class SchemaContractViolationError extends Error {}

function loadValidator(schemaFile: string): ValidateFunction {
  let validator = compiledValidators.get(schemaFile);
  if (validator) return validator;
  const schema = JSON.parse(readFileSync(path.join(SCHEMA_DIR, schemaFile), 'utf-8'));
  validator = ajv.compile(schema);
  compiledValidators.set(schemaFile, validator);
  return validator;
}

export function validateEvent(routingKey: string, schemaVersion: number, payload: unknown): void {
  const versions = SCHEMA_INDEX[routingKey];
  if (!versions) {
    contractValidationFailuresTotal.add(1, { routing_key: routingKey, reason: 'unregistered_routing_key' });
    throw new SchemaContractViolationError(`no schema contract registered for routing key '${routingKey}'`);
  }
  const schemaFile = versions[schemaVersion];
  if (!schemaFile) {
    contractValidationFailuresTotal.add(1, { routing_key: routingKey, reason: 'unregistered_version' });
    throw new SchemaContractViolationError(
      `no schema contract registered for ${routingKey} schemaVersion ${schemaVersion} ` +
        `(known versions: ${Object.keys(versions).join(', ')})`
    );
  }
  const validate = loadValidator(schemaFile);
  if (!validate(payload)) {
    contractValidationFailuresTotal.add(1, { routing_key: routingKey, reason: 'schema_mismatch' });
    const errors = (validate.errors || [])
      .map((e) => `${e.instancePath || '(root)'} ${e.message}`)
      .join('; ');
    throw new SchemaContractViolationError(`${routingKey} v${schemaVersion} failed schema validation: ${errors}`);
  }

  eventSchemaVersionTotal.add(1, { routing_key: routingKey, schema_version: String(schemaVersion) });
}
