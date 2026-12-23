import assert from 'node:assert/strict';
import test from 'node:test';
import { allows, targetSchema, projectSchema } from '../src/platform-schema.js';
const runtime = {
  name: 'Staging app',
  kind: 'staging',
  environment: 'staging',
  accessTypes: ['runtime'],
  scope: [
    {
      scheme: 'https',
      host: 'app.example.test',
      port: 443,
      pathPrefixes: ['/app'],
      excludedPaths: ['/app/logout'],
    },
  ],
  repositories: [],
  credentialRefs: [],
};
test('target metadata accepts supported runtime environments without contacting hosts', () => {
  for (const kind of ['public', 'staging', 'docker', 'private'])
    assert.equal(targetSchema.safeParse({ ...runtime, kind }).success, true);
  assert.equal(
    targetSchema.safeParse({
      ...runtime,
      kind: 'localhost',
      scope: [{ ...runtime.scope[0], host: '127.0.0.1' }],
    }).success,
    true,
  );
});
test('repository-only targets need an immutable repository and no runtime scope', () => {
  const repository = {
    url: 'https://example.test/team/repo',
    revision: 'a'.repeat(40),
    paths: ['/'],
  };
  assert.equal(
    targetSchema.safeParse({
      ...runtime,
      kind: 'repository-only',
      scope: [],
      accessTypes: ['repository'],
      repositories: [repository],
    }).success,
    true,
  );
  for (const url of [
    'https://user:password@example.test/repo',
    'https://example.test/repo?token=secret',
    'file:///tmp/repo',
    'git@example.test:team/repo',
  ])
    assert.equal(
      targetSchema.safeParse({
        ...runtime,
        accessTypes: ['runtime', 'repository'],
        repositories: [{ ...repository, url }],
      }).success,
      false,
    );
  assert.equal(
    targetSchema.safeParse({ ...runtime, kind: 'repository-only' }).success,
    false,
  );
});
test('invalid scope, injected privileges and plaintext credential fields are rejected', () => {
  for (const host of [
    '*.example.test',
    'https://example.test',
    'example.test:443',
    'user:password@example.test',
    'example.test/path',
  ])
    assert.equal(
      targetSchema.safeParse({
        ...runtime,
        scope: [{ ...runtime.scope[0], host }],
      }).success,
      false,
    );
  for (const path of [
    '/../admin',
    '/%2e%2e/admin',
    '/app?token=x',
    '/app#section',
    '/app\\admin',
  ])
    assert.equal(
      targetSchema.safeParse({
        ...runtime,
        scope: [{ ...runtime.scope[0], pathPrefixes: [path] }],
      }).success,
      false,
    );
  for (const port of [0, 65536, 1.5])
    assert.equal(
      targetSchema.safeParse({
        ...runtime,
        scope: [{ ...runtime.scope[0], port }],
      }).success,
      false,
    );
  for (const extra of [
    { password: 'secret' },
    { token: 'secret' },
    { approval: {} },
    { orgId: 'fake' },
  ])
    assert.equal(
      targetSchema.safeParse({ ...runtime, ...extra }).success,
      false,
    );
  assert.equal(
    targetSchema.safeParse({
      ...runtime,
      credentialRefs: ['plaintext-password'],
    }).success,
    false,
  );
  assert.equal(
    projectSchema.safeParse({ name: 'Project', orgId: 'injected' }).success,
    false,
  );
});
test('role policy defaults to denial', () => {
  for (const role of ['owner', 'admin', 'assessor', 'viewer', 'unknown']) {
    assert.equal(allows(role, 'manage'), ['owner', 'admin'].includes(role));
    assert.equal(
      allows(role, 'assess'),
      ['owner', 'admin', 'assessor'].includes(role),
    );
    assert.equal(allows(role, 'delete-org'), role === 'owner');
  }
});
