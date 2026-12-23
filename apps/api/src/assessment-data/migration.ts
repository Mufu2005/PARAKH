import { z } from 'zod';
import type { Db, Document, IndexDescription } from 'mongodb';
import { schemas, recordKinds } from '@parakh/contracts/assessment-data';
import { digest } from './codec.js';

export const defaultRetentionDays = 90;
type Name = keyof typeof schemas;

// Translate only the JSON Schema keywords emitted by our v1 contracts. Unknown
// keywords fail the build/migration, so a schema change cannot silently weaken BSON.
function bson(schema: Document): Document {
  if (schema['x-bson']) return { bsonType: schema['x-bson'] };
  const out: Document = {};
  for (const [k, v] of Object.entries(schema)) {
    switch (k) {
      case '$schema':
        break;
      case 'type':
        if (v === 'integer') {
          out.bsonType = ['int', 'long', 'double'];
          out.multipleOf = 1;
        } else
          out.bsonType =
            v === 'number'
              ? ['int', 'long', 'double']
              : v === 'boolean'
                ? 'bool'
                : v;
        break;
      case 'const':
        out.enum = [v];
        break;
      case 'properties':
        out.properties = Object.fromEntries(
          Object.entries(v).map(([n, s]) => [
            n === 'id' ? '_id' : n,
            bson(s as Document),
          ]),
        );
        break;
      case 'required':
        out.required = v.map((n: string) => (n === 'id' ? '_id' : n));
        break;
      case 'items':
        out.items = bson(v);
        break;
      case 'allOf':
      case 'oneOf':
      case 'anyOf':
        out[k] = v.map(bson);
        break;
      case 'enum':
      case 'minLength':
      case 'maxLength':
      case 'pattern':
      case 'minItems':
      case 'maxItems':
      case 'minimum':
      case 'maximum':
      case 'additionalProperties':
      case 'uniqueItems':
        out[k] = v;
        break;
      default:
        throw new Error('Unsupported BSON schema keyword: ' + k);
    }
  }
  return out;
}
const scope = { orgId: 1, projectId: 1, assessmentId: 1 } as const;
const run = { ...scope, runId: 1 } as const;
function index(
  key: IndexDescription['key'],
  name: string,
  unique = false,
): IndexDescription {
  return { key, name, ...(unique ? { unique: true } : {}) };
}
export function indexes(name: Name): IndexDescription[] {
  if (name === 'assessments')
    return [index({ orgId: 1, projectId: 1, _id: 1 }, 'assessment_page_v1')];
  if (name === 'assessmentRuns')
    return [
      index({ ...scope, _id: 1 }, 'runs_page_v1'),
      index({ ...scope, attempt: 1 }, 'run_attempt_v1', true),
      index({ hold: 1, purgeAfter: 1 }, 'run_retention_v1'),
    ];
  const list = [index({ ...run, _id: 1 }, 'records_page_v1')];
  switch (name) {
    case 'evidence':
    case 'artifacts':
      list.push(
        index(
          { ...run, executionId: 1, sourceRecordKey: 1 },
          'source_identity_v1',
          true,
        ),
      );
      break;
    case 'agentDecisions':
    case 'policyDecisions':
    case 'testCaseSpecs':
      list.push(
        index({ ...run, sourceRecordKey: 1 }, 'decision_or_spec_key_v1', true),
      );
      break;
    case 'findings':
      list.push(
        index({ ...run, publicationKey: 1 }, 'publication_identity_v1', true),
        index({ ...run, 'evidence.evidenceId': 1 }, 'findings_by_evidence_v1'),
      );
      break;
    case 'assessmentModules':
      list.push(index({ ...run, moduleKey: 1 }, 'module_identity_v1', true));
      break;
    case 'toolExecutions':
      list.push(
        index(
          { ...run, moduleId: 1, attempt: 1 },
          'execution_attempt_v1',
          true,
        ),
      );
      break;
  }
  return list;
}
export function validator(name: Name): Document {
  const shape = {
    $jsonSchema: bson(z.toJSONSchema(schemas[name], { target: 'draft-7' })),
  };
  if (name === 'assessments')
    return {
      $and: [
        shape,
        {
          $expr: {
            $and: [
              { $eq: ['$targetId', '$targetSnapshot._id'] },
              { $eq: ['$orgId', '$targetSnapshot.orgId'] },
              { $eq: ['$projectId', '$targetSnapshot.projectId'] },
            ],
          },
        },
      ],
    };
  if (name === 'assessmentRuns')
    return {
      $and: [
        shape,
        {
          $expr: {
            $or: [
              { $eq: ['$status', 'running'] },
              {
                $and: [
                  { $gte: ['$closedAt', '$createdAt'] },
                  {
                    $gte: [
                      '$purgeAfter',
                      { $add: ['$closedAt', defaultRetentionDays * 86400000] },
                    ],
                  },
                ],
              },
            ],
          },
        },
      ],
    };
  if (name === 'findings')
    return {
      $and: [
        shape,
        {
          $expr: {
            $eq: [
              { $size: { $ifNull: ['$evidence', []] } },
              {
                $size: {
                  $setUnion: [{ $ifNull: ['$evidence.evidenceId', []] }, []],
                },
              },
            ],
          },
        },
      ],
    };
  return shape;
}
const names = Object.keys(schemas) as Name[];
async function existing(db: Db, name: Name) {
  return db.listCollections({ name }, { nameOnly: false }).next();
}
function checkIndexes(name: Name, actual: Document[], required: boolean) {
  if (actual.some((i) => i.expireAfterSeconds !== undefined))
    throw new Error(
      'Unexpected TTL index on ' + name + '. Review before migrating.',
    );
  for (const wanted of indexes(name)) {
    const found = actual.find((i) => i.name === wanted.name);
    if (!found && !required) continue;
    if (
      !found ||
      JSON.stringify(found.key) !== JSON.stringify(wanted.key) ||
      Boolean(found.unique) !== Boolean(wanted.unique) ||
      found.partialFilterExpression ||
      found.sparse
    )
      throw new Error(
        'Missing or incompatible index ' + name + '.' + wanted.name,
      );
  }
}
function checkOptions(name: Name, options: Document, required: boolean) {
  const configured = options.validator;
  if (
    configured &&
    Object.keys(configured).length &&
    digest(configured) !== digest(validator(name))
  )
    throw new Error(
      'Existing validator differs on ' + name + '. Review the migration.',
    );
  if (
    required &&
    (!configured ||
      !Object.keys(configured).length ||
      (options.validationLevel ?? 'strict') !== 'strict' ||
      (options.validationAction ?? 'error') !== 'error')
  )
    throw new Error('Run the assessment data migration for ' + name);
}
export async function installAssessmentData(db: Db) {
  // Preflight every existing collection before any DDL. Do not fix or discard
  // invalid data. DDL is resumable; run with writers stopped during migration.
  for (const name of names) {
    const info = await existing(db, name);
    if (!info) continue;
    checkOptions(name, info.options ?? {}, false);
    checkIndexes(name, await db.collection(name).indexes(), false);
    if (
      await db
        .collection(name)
        .find({ $nor: [validator(name)] }, { projection: { _id: 1 } })
        .limit(1)
        .hasNext()
    )
      throw new Error(
        'Existing record violates v1 in ' +
          name +
          '. Review the data before retry.',
      );
    // The first installation cannot attest to independently imported graph edges.
    if (
      name !== 'assessments' &&
      !Object.keys(info.options?.validator ?? {}).length &&
      (await db
        .collection(name)
        .find({}, { projection: { _id: 1 } })
        .limit(1)
        .hasNext())
    )
      throw new Error('Nonempty unmanaged results collection: ' + name);
  }
  for (const name of names) {
    const options = {
      validator: validator(name),
      validationLevel: 'strict',
      validationAction: 'error',
    } as const;
    if (await existing(db, name))
      await db.command({ collMod: name, ...options });
    else await db.createCollection(name, options);
    await db.collection(name).createIndexes(indexes(name));
  }
}
const verified = new WeakMap<Db, Promise<void>>();
export async function requireAssessmentData(db: Db) {
  let check = verified.get(db);
  if (!check) {
    check = (async () => {
      for (const name of names) {
        const info = await existing(db, name);
        if (!info) throw new Error('Assessment data migration required');
        checkOptions(name, info.options ?? {}, true);
        checkIndexes(name, await db.collection(name).indexes(), true);
      }
    })();
    verified.set(db, check);
  }
  try {
    await check;
  } catch (error) {
    verified.delete(db);
    throw error;
  }
}

// Add these privileges to dedicated identities. Mongo grants are additive.
// Give the HTTP user the reader grants, and only the trusted writer the ledger grants.
export function privileges(
  database: string,
  role: 'reader' | 'writer' | 'retention',
) {
  const monitor = [
    {
      resource: { db: database, collection: '' },
      actions: ['listCollections'],
    },
  ];
  const coordination =
    role === 'writer'
      ? [
          {
            resource: { db: database, collection: 'organizations' },
            actions: ['find', 'update'],
          },
        ]
      : [];
  return [
    ...monitor,
    ...coordination,
    ...names.map((name) => {
      const actions = ['find', 'listIndexes'];
      if (role === 'writer' && name !== 'assessments') actions.push('insert');
      if (role !== 'reader' && name === 'assessmentRuns')
        actions.push('update');
      if (
        role === 'retention' &&
        name !== 'assessments' &&
        name !== 'assessmentAuditEvents'
      )
        actions.push('remove');
      if (role === 'retention' && name === 'assessmentAuditEvents')
        actions.push('insert');
      return { resource: { db: database, collection: name }, actions };
    }),
  ];
}
export const purgeCollections = recordKinds.filter(
  (name) => name !== 'assessmentAuditEvents',
);
