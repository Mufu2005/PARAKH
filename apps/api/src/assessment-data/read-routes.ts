import { checkedEvidence, verifyPublishedLinks } from './integrity.js';
import type { Router, Request } from 'express';
import type { Db, ObjectId, ClientSession, Document } from 'mongodb';
import * as c from '@parakh/contracts/assessment-data';
import { AppError } from '../errors.js';
import { toBson, decode } from './codec.js';
import { requireAssessmentData } from './migration.js';
import { z } from 'zod';

type Read = (
  db: Db,
  orgId: ObjectId,
  session: ClientSession,
) => Promise<unknown>;
type Authorize = (req: Request, read: Read) => Promise<unknown>;
const missing = () => new AppError(404, 'NOT_FOUND', 'Resource not found.');
function input<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new AppError(
      400,
      'INVALID_INPUT',
      'Invalid result path or pagination.',
    );
  return result.data;
}
export function mountAssessmentReads(router: Router, authorize: Authorize) {
  const base =
    '/:orgId/projects/:projectId/assessments/:assessmentId/data/runs';
  async function read(req: Request, child: boolean, single: boolean) {
    return authorize(req, async (db, orgId, session) => {
      await requireAssessmentData(db);
      const parent = input(c.scope, {
        orgId: orgId.toHexString(),
        projectId: req.params.projectId,
        assessmentId: req.params.assessmentId,
      });
      const query = input(c.pageQuery, req.query);
      const exists = await db
        .collection('assessments')
        .findOne(
          toBson({
            orgId: parent.orgId,
            projectId: parent.projectId,
            id: parent.assessmentId,
          }),
          { session, projection: { _id: 1 } },
        );
      if (!exists) throw missing();
      const kind = child
        ? input(c.recordKind, req.params.kind)
        : 'assessmentRuns';
      const schema = c.schemas[kind];
      const scope = child
        ? { ...parent, runId: input(c.objectId, req.params.runId) }
        : parent;
      if (
        child &&
        kind !== 'assessmentAuditEvents' &&
        !(await db
          .collection('assessmentRuns')
          .findOne(toBson({ ...parent, id: req.params.runId }), {
            session,
            projection: { _id: 1 },
          }))
      )
        throw missing();
      const collection = db.collection(kind);
      const filter = toBson(scope);
      function view(row: Document) {
        const record = decode(schema, row);
        if (kind === 'evidence') {
          checkedEvidence(record as c.Evidence);
        }
        return record;
      }
      if (single) {
        const id = input(
          c.objectId,
          child ? req.params.recordId : req.params.runId,
        );
        const row = await collection.findOne(
          { ...filter, ...toBson({ id }) },
          { session },
        );
        if (!row) throw missing();
        const item = view(row);
        if (kind === 'findings')
          await verifyPublishedLinks(
            db,
            toBson(scope),
            [item as c.Finding],
            session,
          );
        return c.itemOf(schema).parse({ item });
      }
      const limit = Number(query.limit ?? 25);
      if (query.after) filter._id = { $gt: toBson({ id: query.after })._id };
      const rows = await collection
        .find(filter, { session })
        .sort({ _id: 1 })
        .limit(limit + 1)
        .toArray();
      const items = rows.slice(0, limit).map(view);
      if (kind === 'findings')
        await verifyPublishedLinks(
          db,
          toBson(scope),
          items as c.Finding[],
          session,
        );
      return c
        .pageOf(schema)
        .parse({
          items,
          nextCursor: rows.length > limit ? items.at(-1)!.id : null,
        });
    });
  }
  router.get(base, async (req, res) => {
    res.json(await read(req, false, false));
  });
  router.get(base + '/:runId', async (req, res) => {
    res.json(await read(req, false, true));
  });
  router.get(base + '/:runId/:kind', async (req, res) => {
    res.json(await read(req, true, false));
  });
  router.get(base + '/:runId/:kind/:recordId', async (req, res) => {
    res.json(await read(req, true, true));
  });
}
