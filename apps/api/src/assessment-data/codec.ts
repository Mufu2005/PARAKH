import { createHash } from 'node:crypto';
import { ObjectId, type Document } from 'mongodb';
import type { z } from 'zod';

const idFields = new Set([
  'id',
  'orgId',
  'projectId',
  'assessmentId',
  'runId',
  'moduleId',
  'executionId',
  'targetId',
  'actorId',
  'userId',
  'createdBy',
  'resourceId',
  'evidenceId',
  'agentDecisionId',
  'inputEvidenceIds',
  'artifactIds',
]);
const dates = new Set([
  'createdAt',
  'updatedAt',
  'approvedAt',
  'expiresAt',
  'observedAt',
  'verifiedAt',
  'closedAt',
  'purgeAfter',
]);

// Conversion happens only on schema-validated objects. Values in observations
// remain literal, even when a string happens to look like an ObjectId or a date.
function encode(field: string, value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => encode(field, item));
  if (value && typeof value === 'object') return toBson(value);
  if (typeof value === 'string' && idFields.has(field))
    return new ObjectId(value);
  if (typeof value === 'string' && dates.has(field)) return new Date(value);
  return value;
}
export function toBson(value: object): Document {
  return Object.fromEntries(
    Object.entries(value).map(([field, item]) => [
      field === 'id' ? '_id' : field,
      encode(field, item),
    ]),
  );
}
export function toWire(value: unknown): unknown {
  if (value instanceof ObjectId) return value.toHexString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(toWire);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([field, item]) => [
        field === '_id' ? 'id' : field,
        toWire(item),
      ]),
    );
  return value;
}
export function decode<S extends z.ZodType>(
  schema: S,
  row: Document,
): z.output<S> {
  return schema.parse(toWire(row));
}
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonical((value as Record<string, unknown>)[k])]),
    );
  return value;
}
export function digest(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(canonical(value)), 'utf8')
    .digest('hex');
}
