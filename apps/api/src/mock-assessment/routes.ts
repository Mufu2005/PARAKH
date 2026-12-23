import type { Request, Router, RequestHandler } from 'express';
import { ObjectId, type Db, type ClientSession } from 'mongodb';
import { z } from 'zod';
import { AppError } from '../errors.js';
import { AssessmentService, jobs, missing, terminal } from './service.js';

type Context = {
  orgId: ObjectId;
  actorId: ObjectId;
  tx: ClientSession;
};

type Scoped = <T>(
  req: Request,
  permission: 'read' | 'assess',
  work: (c: Context) => Promise<T>,
) => Promise<T>;

function id(raw: unknown) {
  if (typeof raw !== 'string' || !/^[a-f0-9]{24}$/i.test(raw))
    throw new AppError(400, 'INVALID_ID', 'Invalid ID.');

  return new ObjectId(raw);
}

export function mountMockRoutes(
  router: Router,
  trusted: RequestHandler,
  scoped: Scoped,
  database: () => Db,
) {
  const base = '/:orgId/projects/:projectId/assessments/:assessmentId/mock-job';

  const parent = (req: Request, c: Context) => ({
    _id: id(req.params.assessmentId),
    orgId: c.orgId,
    projectId: id(req.params.projectId),
  });

  async function status(req: Request) {
    return scoped(req, 'read', async (c) => {
      const j = await jobs(database()).findOne(parent(req, c), {
        session: c.tx,
      });

      if (!j) throw missing();

      return {
        state: j.state,
        revision: j.revision,
        attempt: j.attempt,
        events: j.events,
        runId: j.runId ?? null,
      };
    });
  }

  router.post(base, trusted, async (req, res) => {
    const body = z
      .strictObject({
        timeoutMs: z.int().min(50).max(10000).default(5000),
      })
      .safeParse(req.body);

    if (!body.success)
      throw new AppError(
        400,
        'INVALID_INPUT',
        'Expected an optional timeout of 50–10000 ms.',
      );

    const j = await scoped(req, 'assess', (c) =>
      new AssessmentService(database()).enqueue(
        parent(req, c),
        c.actorId,
        body.data.timeoutMs,
        c.tx,
      ),
    );

    res.status(202).json({ state: j.state, revision: j.revision });
  });

  router.get(base, async (req, res) => {
    res.json(await status(req));
  });

  router.post(base + '/cancel', trusted, async (req, res) => {
    await scoped(req, 'assess', (c) =>
      new AssessmentService(database()).cancel(
        parent(req, c),
        c.actorId,
        c.tx,
      ),
    );

    res.status(204).end();
  });

  router.get(base + '/events', async (req, res) => {
    let snapshot = await status(req);

    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();

    let revision = Number(req.get('Last-Event-ID') ?? 0);

    try {
      while (!res.destroyed) {
        if (snapshot.revision !== revision || terminal(snapshot.state)) {
          revision = snapshot.revision;
          res.write(
            'id: ' +
              revision +
              '\ndata: ' +
              JSON.stringify(snapshot) +
              '\n\n',
          );
        } else {
          res.write(': heartbeat\n\n');
        }

        if (terminal(snapshot.state)) break;

        await new Promise((resolve) => setTimeout(resolve, 1000));
        if (res.destroyed) break;

        snapshot = await status(req);
      }
    } finally {
      res.end();
    }
  });
}