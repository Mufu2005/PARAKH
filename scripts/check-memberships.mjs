import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const base = 'http://127.0.0.1:3001/v1';
const clients = [];

// Keep cookies in memory. Never print their values.
async function request(client, path, method, body, expected) {
  const headers = {};

  if (client?.cookie) {
    headers.Cookie = client.cookie;
  }

  if (method !== 'GET') {
    headers.Origin = 'http://127.0.0.1:5173';
    headers['X-Parakh-Request'] = '1';
    headers['Content-Type'] = 'application/json';
  }

  const response = await fetch(`${base}${path}`, {
    method,
    headers,
    body: method === 'GET' ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });

  const text = await response.text();

  assert.equal(
    response.status,
    expected,
    `${method} ${path}: expected ${expected}, received ${response.status}`,
  );

  const cookie = response.headers.get('set-cookie');

  if (client && cookie) {
    client.cookie = cookie.split(';')[0];
  }

  console.log(`PASS ${method} ${path} → ${response.status}`);

  return text ? JSON.parse(text) : null;
}

async function register(label) {
  const client = {
    cookie: '',
    email: `rbac-${randomUUID()}@example.test`,
  };

  clients.push(client);

  const result = await request(
    client,
    '/auth/register',
    'POST',
    {
      name: `RBAC Test ${label}`,
      email: client.email,
      password: `${randomUUID()}-${randomUUID()}`,
      organizationName: `RBAC Test Organization ${label}`,
    },
    201,
  );

  client.userId = result.user.id;
  client.orgId = result.organization.id;

  return client;
}

try {
  const owner = await register('A');
  const second = await register('B');
  const third = await register('C');

  const members = `/organizations/${owner.orgId}/members`;

  // An owner of B must not read or change A.
  await request(second, `/organizations/${owner.orgId}`, 'GET', undefined, 404);

  await request(
    second,
    members,
    'POST',
    { email: third.email, role: 'viewer' },
    404,
  );

  // Anonymous access must fail.
  await request(null, members, 'GET', undefined, 401);

  // Owner adds B as viewer in A.
  await request(
    owner,
    members,
    'POST',
    { email: second.email, role: 'viewer' },
    201,
  );

  // Duplicate membership must be rejected.
  await request(
    owner,
    members,
    'POST',
    { email: second.email, role: 'viewer' },
    409,
  );

  // Viewer can read A, but cannot list or add members.
  await request(second, `/organizations/${owner.orgId}`, 'GET', undefined, 200);

  await request(second, members, 'GET', undefined, 403);

  await request(
    second,
    members,
    'POST',
    { email: third.email, role: 'viewer' },
    403,
  );

  // Promote B to admin without logging B in again.
  await request(
    owner,
    `${members}/${second.userId}`,
    'PATCH',
    { role: 'admin' },
    200,
  );

  await request(second, members, 'GET', undefined, 200);

  // Admin can add assessor, but cannot assign admin.
  await request(
    second,
    members,
    'POST',
    { email: third.email, role: 'assessor' },
    201,
  );

  await request(
    second,
    `${members}/${third.userId}`,
    'PATCH',
    { role: 'admin' },
    403,
  );

  // Admin cannot modify their own admin membership.
  await request(
    second,
    `${members}/${second.userId}`,
    'PATCH',
    { role: 'viewer' },
    403,
  );

  // Even the owner cannot demote the owner.
  await request(
    owner,
    `${members}/${owner.userId}`,
    'PATCH',
    { role: 'viewer' },
    403,
  );

  // The API rejects assigning owner.
  await request(
    owner,
    `${members}/${third.userId}`,
    'PATCH',
    { role: 'owner' },
    400,
  );

  // Demotion must apply to B's already-active session.
  await request(
    owner,
    `${members}/${second.userId}`,
    'PATCH',
    { role: 'viewer' },
    200,
  );

  await request(second, members, 'GET', undefined, 403);

  await request(
    second,
    `${members}/${third.userId}`,
    'PATCH',
    { role: 'viewer' },
    403,
  );

  // Failed operations must not have changed the stored roles.
  const result = await request(owner, members, 'GET', undefined, 200);

  assert.equal(
    result.members.find((m) => m.userId === owner.userId)?.role,
    'owner',
  );

  assert.equal(
    result.members.find((m) => m.userId === second.userId)?.role,
    'viewer',
  );

  assert.equal(
    result.members.find((m) => m.userId === third.userId)?.role,
    'assessor',
  );

  console.log('PASS: all membership scenarios passed.');
} catch (error) {
  console.error(
    error instanceof Error ? error.message : 'Membership checks failed.',
  );
  process.exitCode = 1;
} finally {
  // Revoke test sessions without deleting account or audit records.
  for (const client of clients) {
    if (!client.cookie) continue;

    try {
      await request(client, '/auth/logout', 'POST', {}, 204);
    } catch {
      console.error('Test-session logout failed.');
      process.exitCode = 1;
    }
  }
}
