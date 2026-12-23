import assert from 'node:assert/strict';
import test from 'node:test';
import { ObjectId } from 'mongodb';
import { checkedTarget } from '../src/local-assessment/worker.js';
import type { Target } from '../src/platform-models.js';
import type { LocalJob } from '../src/local-assessment/service.js';
const id = () => new ObjectId();
const orgId = id(), projectId = id(), actorId = id();
const target: Target = {
  _id: id(), orgId, projectId, name: 'Isolated target', kind: 'localhost', environment: 'production',
  accessTypes: ['runtime'], scope: [{ scheme: 'http', host: '127.0.0.1', port: 3123, pathPrefixes: ['/app'], excludedPaths: ['/app/private'] }],
  repositories: [], credentialRefs: [], version: 1,
  approval: { actorId, approvedAt: new Date(), expiresAt: new Date(Date.now() + 10000), targetVersion: 1, evidenceRef: 'evidence://test' },
  createdAt: new Date(), updatedAt: new Date(),
};
const profile = { id: 'web', environment: 'production', network: 'localhost', scheme: 'http', host: '127.0.0.1', includeSubdomains: false,
  ports: [3123], pathPrefixes: ['/app'], excludedPaths: ['/app/private'], credentialRefs: [], capabilities: { api: ['http.head'] } };
const job: LocalJob = { _id: id(), orgId, projectId, userId: actorId, runnerId: crypto.randomUUID(), targetId: 'web', targetVersion: 1,
  command: 'http.head', url: 'http://127.0.0.1:3123/app', timeoutMs: 1000, state: 'queued', revision: 1, attempt: 0,
  availableAt: new Date(), leaseUntil: new Date(), events: [] };
test('worker enforces exact approved scope and advertised capability', () => {
  assert.doesNotThrow(() => checkedTarget(target, profile, job));
  for (const url of [
    'http://127.0.0.1:3124/app', 'http://127.0.0.1:3123/app/private',
    'http://127.0.0.1:3123/application', 'http://127.0.0.1:3123/app/%2e%2e/private',
    'http://169.254.169.254:3123/app',
  ]) assert.throws(() => checkedTarget(target, profile, { ...job, url }));
  assert.throws(() => checkedTarget(target, { ...profile, includeSubdomains: true }, job));
  assert.throws(() => checkedTarget(target, { ...profile, ports: [3123, 3124] }, job));
  assert.throws(() => checkedTarget(target, { ...profile, capabilities: { api: [] } }, job));
});
