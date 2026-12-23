// Test double for HTTP authorization/CRUD behavior only. This is not evidence
// of MongoDB isolation, indexes or concurrent transaction correctness.
import { BSON, ObjectId, type Document } from 'mongodb';
import type { Database } from '../../src/database.js';
const clone = <T extends Document>(v: T): T =>
  BSON.deserialize(BSON.serialize(v)) as T;
function equal(a: unknown, b: unknown): boolean {
  return a instanceof ObjectId ? b instanceof ObjectId && a.equals(b) : a === b;
}
function matches(row: Document, filter: Document): boolean {
  return Object.entries(filter).every(([k, v]) =>
    v && typeof v === 'object' && '$in' in v
      ? v.$in.some((x: unknown) => equal(row[k], x))
      : v && typeof v === 'object' && '$lt' in v
        ? String(row[k]) < String(v.$lt)
        : equal(row[k], v),
  );
}
export function memoryDatabase(): Database {
  const tables = new Map<string, Document[]>();
  const collection = (name: string) => {
    if (!tables.has(name)) tables.set(name, []);
    const rows = () => tables.get(name)!;
    return {
      async insertOne(doc: Document) {
        rows().push(clone(doc));
        return { insertedId: doc._id };
      },
      async findOne(filter: Document) {
        const doc = rows().find((r) => matches(r, filter));
        return doc ? clone(doc) : null;
      },
      async countDocuments(filter: Document) {
        return rows().filter((r) => matches(r, filter)).length;
      },
      find(filter: Document) {
        let result = rows().filter((r) => matches(r, filter));
        return {
          sort(order: Document) {
            const [key, direction] = Object.entries(order)[0]!;
            result.sort(
              (a, b) =>
                String(a[key]).localeCompare(String(b[key])) *
                Number(direction),
            );
            return this;
          },
          limit(n: number) {
            result = result.slice(0, n);
            return this;
          },
          async toArray() {
            return result.map(clone);
          },
        };
      },
      async findOneAndUpdate(filter: Document, update: Document) {
        const r = rows().find((x) => matches(x, filter));
        if (!r) return null;
        for (const [k, v] of Object.entries(update.$inc ?? {}))
          r[k] = (r[k] ?? 0) + Number(v);
        Object.assign(r, update.$set ?? {});
        return clone(r);
      },
      async updateOne(filter: Document, update: Document) {
        const r = rows().find((x) => matches(x, filter));
        if (r) {
          Object.assign(r, update.$set ?? {});
          for (const [k, v] of Object.entries(update.$inc ?? {}))
            r[k] = (r[k] ?? 0) + Number(v);
        }
        return { matchedCount: r ? 1 : 0 };
      },
      async replaceOne(filter: Document, doc: Document) {
        const index = rows().findIndex((r) => matches(r, filter));
        if (index >= 0) rows()[index] = clone(doc);
        return { matchedCount: index >= 0 ? 1 : 0 };
      },
      async deleteOne(filter: Document) {
        const index = rows().findIndex((r) => matches(r, filter));
        if (index >= 0) rows().splice(index, 1);
        return { deletedCount: index >= 0 ? 1 : 0 };
      },
      async deleteMany(filter: Document) {
        const keep = rows().filter((r) => !matches(r, filter));
        tables.set(name, keep);
      },
    };
  };
  const db = {
    ...Object.fromEntries(
      [
        'plans',
        'subscriptions',
        'invoices',
        'payments',
        'paymentProofs',
        'usageRecords',
        'billingAudit',
        'billingRequests',
        'webhookReceipts',
        'verifiedTransactions',
        'users',
        'organizations',
        'memberships',
        'sessions',
        'auditEvents',
        'platformEvents',
        'projects',
        'targets',
        'assessments',
      ].map((name) => [name, collection(name)]),
    ),
    client: {
      db() {
        return { collection };
      },
      startSession() {
        return {
          async withTransaction<T>(fn: () => Promise<T>) {
            const snapshot = new Map(
              [...tables].map(([name, rows]) => [name, rows.map(clone)]),
            );
            try {
              return await fn();
            } catch (e) {
              for (const [k, v] of snapshot) tables.set(k, v);
              throw e;
            }
          },
          async endSession() {},
        };
      },
    },
    async connect() {},
    async close() {},
  };
  return db as unknown as Database;
}
