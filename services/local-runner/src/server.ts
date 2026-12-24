import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { z } from 'zod';
import { LocalRunner } from './runner.js';

async function body(req: IncomingMessage) {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64 * 1024) throw new Error('Request body too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

function reply(res: ServerResponse, status: number, value: object) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(value));
}

export function createRunnerServer(runner: LocalRunner) {
  let pairFailures = 0;
  return createServer(async (req, res) => {
    try {
      if (
        !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(
          req.socket.remoteAddress ?? '',
        )
      )
        throw new Error('Control connection must be local');
      if (req.headers.origin) throw new Error('Browser origins are denied');
      // Do not let a DNS rebinding hostname reach the unauthenticated setup endpoint.
      if (!/^127\.0\.0\.1:\d+$/.test(req.headers.host ?? ''))
        throw new Error('Loopback host required');
      if (req.url === '/setup' && req.method === 'GET')
        return reply(res, 200, {
          paired: !runner.setupCode,
          code: runner.setupCode,
        });
      if (req.url === '/pair' && req.method === 'POST') {
        if (++pairFailures > 5)
          throw new Error('Pairing attempt limit reached');
        const paired = await runner.pair(await body(req));
        return reply(res, 201, paired);
      }
      const authorization = req.headers.authorization;
      if (!authorization?.startsWith('Bearer '))
        throw new Error('Bearer token required');
      runner.authenticate(authorization.slice(7));
      if (req.url === '/profile' && req.method === 'GET')
        return reply(res, 200, runner.profile());
      if (req.url === '/targets' && req.method === 'POST')
        return reply(res, 201, {
          capabilities: await runner.register(await body(req)),
        });
      if (req.url === '/targets/sync' && req.method === 'POST')
        return reply(res, 200, {
          capabilities: await runner.syncTarget(await body(req)),
        });
      if (req.url === '/execute' && req.method === 'POST') {
        const input = await body(req);
        const audit =
          typeof input === 'object' &&
          input !== null &&
          'command' in input &&
          ['audit.lighthouse', 'audit.axe', 'seo.crawl'].includes(
            String(input.command),
          );
        return reply(
          res,
          200,
          await runner.execute(
            input,
            AbortSignal.timeout(audit ? 120000 : 12000),
          ),
        );
      }
      return reply(res, 404, { error: 'Unknown runner command' });
    } catch (error) {
      const status =
        error instanceof z.ZodError || error instanceof SyntaxError ? 400 : 403;
      reply(res, status, {
        error: error instanceof Error ? error.message : 'Denied',
      });
    }
  });
}
