import { resolve } from 'node:path';
import { LocalRunner } from './runner.js';
import { createRunnerServer } from './server.js';

const state = resolve(process.env.PARAKH_RUNNER_STATE ?? '.private/local-runner/state.json');
const coordinator = new URL(process.env.PARAKH_API_URL ?? 'http://127.0.0.1:3001');
if (!['http:', 'https:'].includes(coordinator.protocol) || coordinator.username || coordinator.password)
  throw new Error('Invalid PARAKH_API_URL');
const runner = new LocalRunner(state, async ref => {
  const key = 'PARAKH_RUNNER_SECRET_' + ref.slice('secret://'.length).replace(/[^a-zA-Z0-9]/g, '_').toUpperCase();
  const value = process.env[key];
  if (!value) throw new Error('Credential reference unavailable');
  return value;
}, async (ticket, code) => {
  const response = await fetch(new URL('/v1/organizations/runner-pairing/consume', coordinator), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ticket, code }), signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error('PARAKH pairing verification failed');
  const result = await response.json() as { organizationId: string };
  return result.organizationId;
});
await runner.load();
const port = Number(process.env.PARAKH_RUNNER_PORT ?? 3107);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid runner port');
const server = createRunnerServer(runner);
server.listen(port, '127.0.0.1', () => {
  console.log('Local runner control API on 127.0.0.1:' + port);
  if (runner.setupCode) console.log('One-time pairing code (expires in 10 minutes): ' + runner.setupCode);
});