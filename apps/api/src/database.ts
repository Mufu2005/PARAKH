import type {
  Plan,
  Subscription,
  Invoice,
  Payment,
  PaymentProof,
  UsageRecord,
  BillingAudit,
  BillingRequest,
  WebhookReceipt,
  VerifiedTransaction,
} from './billing-models.js';
import type {
  Project,
  Target,
  Assessment,
  PlatformEvent,
} from './platform-models.js';
import { MongoClient } from 'mongodb';
import { ensureMfaIndexes } from './mfa.js';
import type {
  Membership,
  Organization,
  Session,
  User,
  MembershipAuditEvent,
} from './models.js';

export function createDatabase(uri: string, databaseName: string) {
  const client = new MongoClient(uri, {
    serverSelectionTimeoutMS: 3000,
    connectTimeoutMS: 3000,
    socketTimeoutMS: 5000,
    maxPoolSize: 10,
  });

  const db = client.db(databaseName);

  const collections = {
    plans: db.collection<Plan>('plans'),
    subscriptions: db.collection<Subscription>('subscriptions'),
    invoices: db.collection<Invoice>('invoices'),
    payments: db.collection<Payment>('payments'),
    paymentProofs: db.collection<PaymentProof>('paymentProofs'),
    usageRecords: db.collection<UsageRecord>('usageRecords'),
    billingAudit: db.collection<BillingAudit>('billingAudit'),
    billingRequests: db.collection<BillingRequest>('billingRequests'),
    webhookReceipts: db.collection<WebhookReceipt>('webhookReceipts'),
    verifiedTransactions: db.collection<VerifiedTransaction>(
      'verifiedTransactions',
    ),

    projects: db.collection<Project>('projects'),
    targets: db.collection<Target>('targets'),
    assessments: db.collection<Assessment>('assessments'),
    platformEvents: db.collection<PlatformEvent>('platformEvents'),
    users: db.collection<User>('users'),
    organizations: db.collection<Organization>('organizations'),
    memberships: db.collection<Membership>('memberships'),
    sessions: db.collection<Session>('sessions'),
    auditEvents: db.collection<MembershipAuditEvent>('auditEvents'),
  };

  return {
    client,
    ...collections,

    async connect(): Promise<void> {
      await client.connect();

      // MongoDB transactions require a replica set or sharded cluster.
      const hello = await db.command({ hello: 1 });

      if (!hello.setName && hello.msg !== 'isdbgrid') {
        throw new Error('MongoDB must support transactions.');
      }

      await Promise.all([
        ensureMfaIndexes(this),
        collections.plans.createIndex(
          { code: 1, version: 1 },
          { unique: true },
        ),
        collections.billingRequests.createIndex(
          { orgId: 1, key: 1 },
          { unique: true },
        ),
        collections.webhookReceipts.createIndex(
          { eventId: 1 },
          { unique: true },
        ),
        collections.verifiedTransactions.createIndex(
          { provider: 1, transactionId: 1 },
          { unique: true },
        ),
        collections.paymentProofs.createIndex(
          { paymentId: 1 },
          { unique: true },
        ),
        collections.usageRecords.createIndex(
          { orgId: 1, eventKey: 1 },
          { unique: true },
        ),
        collections.subscriptions.createIndex({ orgId: 1, status: 1 }),
        collections.invoices.createIndex({ orgId: 1, createdAt: -1 }),
        collections.payments.createIndex({ orgId: 1, invoiceId: 1 }),
        collections.billingAudit.createIndex({ orgId: 1, createdAt: -1 }),
        collections.projects.createIndex({ orgId: 1, _id: 1 }),
        collections.targets.createIndex({ orgId: 1, projectId: 1, _id: 1 }),
        collections.assessments.createIndex({
          orgId: 1,
          projectId: 1,
          targetId: 1,
        }),
        collections.platformEvents.createIndex({ orgId: 1, createdAt: -1 }),
        collections.users.createIndex({ email: 1 }, { unique: true }),
        collections.memberships.createIndex(
          { orgId: 1, userId: 1 },
          { unique: true },
        ),
        collections.memberships.createIndex({ userId: 1 }),
        collections.sessions.createIndex({ tokenHash: 1 }, { unique: true }),
        collections.sessions.createIndex({ userId: 1 }),
        collections.sessions.createIndex(
          { expiresAt: 1 },
          { expireAfterSeconds: 0 },
        ),
        collections.auditEvents.createIndex({
          orgId: 1,
          createdAt: -1,
        }),
      ]);
    },

    async isReady(): Promise<boolean> {
      try {
        await db.command({ ping: 1 }, { timeoutMS: 1500 });
        return true;
      } catch {
        return false;
      }
    },

    async close(): Promise<void> {
      await client.close();
    },
  };
}

export type Database = ReturnType<typeof createDatabase>;