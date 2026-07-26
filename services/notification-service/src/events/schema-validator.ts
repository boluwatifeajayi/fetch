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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// services/notification-service/src/events -> repo root is 4 levels up
// (events -> src -> notification-service -> services -> fetch).
const SCHEMA_DIR = path.resolve(__dirname, '../../../../shared/events');

const ajv = new Ajv({ allErrors: true });
const compiledValidators = new Map<string, ValidateFunction>();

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
    throw new SchemaContractViolationError(`no schema contract registered for routing key '${routingKey}'`);
  }
  const schemaFile = versions[schemaVersion];
  if (!schemaFile) {
    throw new SchemaContractViolationError(
      `no schema contract registered for ${routingKey} schemaVersion ${schemaVersion} ` +
        `(known versions: ${Object.keys(versions).join(', ')})`
    );
  }
  const validate = loadValidator(schemaFile);
  if (!validate(payload)) {
    const errors = (validate.errors || [])
      .map((e) => `${e.instancePath || '(root)'} ${e.message}`)
      .join('; ');
    throw new SchemaContractViolationError(`${routingKey} v${schemaVersion} failed schema validation: ${errors}`);
  }
}
