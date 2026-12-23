import { ObjectId, type ClientSession } from 'mongodb';
import { z } from 'zod';

import type { Database } from './database.js';
import type { Invoice, Payment } from './billing-models.js';
import { AppError } from './errors.js';
import { digest, type ProviderEvent } from './billing-provider.js';

// Validate configurable plan records before storing them.
// Only the Trial plan may have a zero price.
export const planSchema = z
  .object({
    code: z.enum(['trial', 'individual', 'professional', 'team']),
    version: z.number().int().min(1),
    name: z.string().trim().min(2).max(80),
    description: z.string().trim().max(500),
    priceMinor: z.number().int().min(0).max(100000000),
    currency: z.string().regex(/^[A-Z]{3}$/),
    durationDays: z.number().int().min(1).max(366),
    assessmentQuota: z.number().int().min(1).max(100000),
    enabled: z.boolean(),
  })
  .strict()
  .refine(
    (plan) =>
      plan.code === 'trial' ? plan.priceMinor === 0 : plan.priceMinor > 0,
    'Trial must be free; other plans must have a positive price.',
  );

// Shared safe errors for billing routes and services.
export const missing = () =>
  new AppError(404, 'NOT_FOUND', 'Billing resource not found.');

export const conflict = (message: string) =>
  new AppError(409, 'BILLING_CONFLICT', message);

// Reject malformed identifiers before database queries.
export function objectId(value: unknown): ObjectId {
  if (typeof value !== 'string' || !/^[a-f\d]{24}$/i.test(value)) {
    throw new AppError(400, 'INVALID_ID', 'Invalid identifier.');
  }

  return new ObjectId(value);
}

// Validate input without exposing internal validation details.
export function validated<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);

  if (!parsed.success) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Invalid billing input. Check required fields, values and limits.',
    );
  }

  return parsed.data;
}

// Run related writes in one MongoDB transaction.
// If an operation fails, its database changes roll back together.
export async function transaction<T>(
  db: Database,
  fn: (tx: ClientSession) => Promise<T>,
): Promise<T> {
  const tx = db.client.startSession();

  try {
    return (await tx.withTransaction(() => fn(tx), {
      readConcern: { level: 'snapshot' },
      writeConcern: { w: 'majority' },
      readPreference: 'primary',
    }))!;
  } finally {
    await tx.endSession();
  }
}

// Write to the organization inside the transaction.
// Concurrent billing changes for the same organization will
// conflict/retry instead of independently consuming stale state.
//
// This is concurrency protection, not an authorization check.
// User-facing routes must also verify live organization membership.
export async function lockOrg(
  db: Database,
  orgId: ObjectId,
  tx: ClientSession,
): Promise<void> {
  const organization = await db.organizations.findOneAndUpdate(
    { _id: orgId },
    { $inc: { lockVersion: 1 } },
    { session: tx },
  );

  if (!organization) {
    throw missing();
  }
}

// Record a billing action in the same transaction as its changes.
export async function audit(
  db: Database,
  tx: ClientSession,
  orgId: ObjectId | null,
  actorId: ObjectId | null,
  action: string,
  resourceId: ObjectId,
  details: Record<string, string | number | boolean> = {},
): Promise<void> {
  await db.billingAudit.insertOne(
    {
      _id: new ObjectId(),
      orgId,
      actorId,
      action,
      resourceId,
      details,
      createdAt: new Date(),
    },
    { session: tx },
  );
}

// Materialize expired subscription states.
// The caller must hold the organization lock in this transaction.
// Entitlement checks also compare the expiry date directly.
export async function expire(
  db: Database,
  orgId: ObjectId,
  tx: ClientSession,
  now = new Date(),
): Promise<void> {
  const subscriptions = await db.subscriptions
    .find(
      {
        orgId,
        status: { $in: ['active', 'pending'] },
      },
      { session: tx },
    )
    .toArray();

  for (const subscription of subscriptions) {
    const invoice =
      subscription.status === 'pending'
        ? await db.invoices.findOne(
            {
              orgId,
              subscriptionId: subscription._id,
              status: 'open',
            },
            { session: tx },
          )
        : null;

    const activePeriodEnded =
      subscription.status === 'active' &&
      subscription.endsAt !== null &&
      subscription.endsAt <= now;

    const unpaidInvoiceExpired = invoice !== null && invoice.expiresAt <= now;

    if (!activePeriodEnded && !unpaidInvoiceExpired) {
      continue;
    }

    const status = subscription.cancelAtPeriodEnd
      ? ('cancelled' as const)
      : ('expired' as const);

    await db.subscriptions.updateOne(
      {
        _id: subscription._id,
        orgId,
      },
      { $set: { status } },
      { session: tx },
    );

    if (invoice) {
      await voidInvoice(db, invoice, tx);
    }

    await audit(
      db,
      tx,
      orgId,
      null,
      'subscription.' + status,
      subscription._id,
    );
  }
}

// Void an unpaid invoice and close its pending payment attempts.
// Historical records remain stored.
export async function voidInvoice(
  db: Database,
  invoice: Invoice,
  tx: ClientSession,
): Promise<void> {
  await db.invoices.updateOne(
    { _id: invoice._id },
    { $set: { status: 'void' } },
    { session: tx },
  );

  const payments = await db.payments
    .find(
      {
        invoiceId: invoice._id,
        orgId: invoice.orgId,
        status: { $in: ['pending', 'pending-review'] },
      },
      { session: tx },
    )
    .toArray();

  for (const payment of payments) {
    await db.payments.updateOne(
      { _id: payment._id },
      { $set: { status: 'cancelled' } },
      { session: tx },
    );

    await db.paymentProofs.updateOne(
      {
        paymentId: payment._id,
        status: 'pending-review',
      },
      { $set: { status: 'rejected' } },
      { session: tx },
    );
  }
}

// Create a subscription and its invoice together.
// The route must authorize the actor and lock the organization.
//
// Repeating the same request key returns the original result.
// Reusing that key with a different plan is rejected.
export async function createSubscription(
  db: Database,
  orgId: ObjectId,
  actorId: ObjectId,
  planId: ObjectId,
  key: string,
  tx: ClientSession,
): Promise<ObjectId> {
  const fingerprint = digest('subscribe:' + planId.toHexString());

  const replay = await db.billingRequests.findOne(
    { orgId, key },
    { session: tx },
  );

  if (replay) {
    if (replay.fingerprint !== fingerprint) {
      throw conflict('Idempotency key already used for a different request.');
    }

    return replay.resourceId;
  }

  await expire(db, orgId, tx);

  const existing = await db.subscriptions.findOne(
    {
      orgId,
      status: { $in: ['active', 'pending'] },
    },
    { session: tx },
  );

  if (existing) {
    throw conflict(
      'The current subscription must end or its pending purchase must be cancelled before choosing another plan.',
    );
  }

  const plan = await db.plans.findOne(
    {
      _id: planId,
      enabled: true,
    },
    { session: tx },
  );

  if (!plan) {
    throw missing();
  }

  // An organization receives a Trial only once.
  // Cancelling or expiring it does not restore eligibility.
  if (plan.code === 'trial') {
    const history = await db.subscriptions
      .find({ orgId }, { session: tx })
      .toArray();

    if (history.some((subscription) => subscription.plan.code === 'trial')) {
      throw conflict('Trial has already been used by this organization.');
    }
  }

  const now = new Date();
  const subscriptionId = new ObjectId();
  const isFree = plan.priceMinor === 0;

  await db.subscriptions.insertOne(
    {
      _id: subscriptionId,
      orgId,

      // Freeze the selected plan's terms for this subscription.
      plan,

      status: isFree ? 'active' : 'pending',
      startsAt: isFree ? now : null,
      endsAt: isFree
        ? new Date(now.getTime() + plan.durationDays * 86400000)
        : null,
      cancelAtPeriodEnd: false,
      used: 0,
      createdAt: now,
    },
    { session: tx },
  );

  await db.invoices.insertOne(
    {
      _id: new ObjectId(),
      orgId,
      subscriptionId,
      amountMinor: plan.priceMinor,
      currency: plan.currency,

      // A free Trial needs no payment transaction.
      status: isFree ? 'paid' : 'open',
      createdAt: now,

      // Paid invoices remain payable for 24 hours.
      expiresAt: new Date(now.getTime() + 86400000),
    },
    { session: tx },
  );

  await db.billingRequests.insertOne(
    {
      _id: new ObjectId(),
      orgId,
      key,
      fingerprint,
      resourceId: subscriptionId,
    },
    { session: tx },
  );

  await audit(db, tx, orgId, actorId, 'subscription.created', subscriptionId, {
    planCode: plan.code,
    planVersion: plan.version,
  });

  return subscriptionId;
}

// Create a pending payment attempt.
// This does not mark an invoice paid or activate a subscription.
export async function createPayment(
  db: Database,
  orgId: ObjectId,
  actorId: ObjectId,
  invoiceId: ObjectId,
  method: Payment['method'],
  reference: string | null,
  key: string,
  tx: ClientSession,
): Promise<Payment> {
  const fingerprint = digest(
    JSON.stringify({
      invoiceId: invoiceId.toHexString(),
      method,
      reference,
    }),
  );

  const replay = await db.billingRequests.findOne(
    { orgId, key },
    { session: tx },
  );

  if (replay) {
    if (replay.fingerprint !== fingerprint) {
      throw conflict('Idempotency key already used for a different request.');
    }

    const existingPayment = await db.payments.findOne(
      {
        _id: replay.resourceId,
        orgId,
      },
      { session: tx },
    );

    if (!existingPayment) {
      throw missing();
    }

    return existingPayment;
  }

  const invoice = await db.invoices.findOne(
    {
      _id: invoiceId,
      orgId,
    },
    { session: tx },
  );

  if (!invoice) {
    throw missing();
  }

  if (invoice.status !== 'open' || invoice.expiresAt <= new Date()) {
    throw conflict('Invoice is not payable.');
  }

  const pendingPayment = await db.payments.findOne(
    {
      orgId,
      invoiceId,
      status: { $in: ['pending', 'pending-review'] },
    },
    { session: tx },
  );

  if (pendingPayment) {
    throw conflict('This invoice already has a pending payment.');
  }

  const payment: Payment = {
    _id: new ObjectId(),
    orgId,
    invoiceId,
    initiatedBy: actorId,
    method,
    status: 'pending',
    reference,
    transactionId: null,
    createdAt: new Date(),
    verifiedAt: null,
  };

  await db.payments.insertOne(payment, { session: tx });

  await db.billingRequests.insertOne(
    {
      _id: new ObjectId(),
      orgId,
      key,
      fingerprint,
      resourceId: payment._id,
    },
    { session: tx },
  );

  await audit(db, tx, orgId, actorId, 'payment.created', payment._id, {
    method,
  });

  return payment;
}

// Internal settlement operation.
//
// Call only AFTER:
// - verifying a signed provider event and matching its invoice, OR
// - an authorized independent review reconciles a bank transaction.
//
// The caller must hold the organization lock.
// Never expose this as an unrestricted "activate subscription" route.
export async function settle(
  db: Database,
  payment: Payment,
  transactionId: string,
  actorId: ObjectId | null,
  tx: ClientSession,
  now = new Date(),
): Promise<void> {
  if (!['pending', 'pending-review'].includes(payment.status)) {
    throw conflict('Payment is no longer pending.');
  }

  const invoice = await db.invoices.findOne(
    {
      _id: payment.invoiceId,
      orgId: payment.orgId,
    },
    { session: tx },
  );

  if (!invoice || invoice.status !== 'open' || invoice.expiresAt <= now) {
    throw conflict('Invoice expired or is no longer payable.');
  }

  const subscription = await db.subscriptions.findOne(
    {
      _id: invoice.subscriptionId,
      orgId: payment.orgId,
      status: 'pending',
    },
    { session: tx },
  );

  if (!subscription) {
    throw conflict('Subscription is no longer pending.');
  }

  const allocatedTransaction = await db.verifiedTransactions.findOne(
    {
      provider: payment.method,
      transactionId,
    },
    { session: tx },
  );

  if (allocatedTransaction) {
    throw conflict('Transaction has already been allocated.');
  }

  // The unique index also protects against concurrent attempts
  // to allocate this transaction to different organizations.
  await db.verifiedTransactions.insertOne(
    {
      _id: new ObjectId(),
      provider: payment.method,
      transactionId,
      paymentId: payment._id,
      createdAt: now,
    },
    { session: tx },
  );

  await db.payments.updateOne(
    { _id: payment._id },
    {
      $set: {
        status: 'verified',
        transactionId,
        verifiedAt: now,
      },
    },
    { session: tx },
  );

  await db.invoices.updateOne(
    { _id: invoice._id },
    { $set: { status: 'paid' } },
    { session: tx },
  );

  await db.subscriptions.updateOne(
    { _id: subscription._id },
    {
      $set: {
        status: 'active',
        startsAt: now,
        endsAt: new Date(
          now.getTime() + subscription.plan.durationDays * 86400000,
        ),
      },
    },
    { session: tx },
  );

  await audit(db, tx, payment.orgId, actorId, 'payment.verified', payment._id, {
    provider: payment.method,
    transactionId,
  });
}

// Process an event AFTER SandboxProvider.verifyWebhook succeeds.
// A TypeScript type alone is not proof of a valid signature.
export async function processWebhook(db: Database, event: ProviderEvent) {
  return transaction(db, async (tx) => {
    const paymentId = objectId(event.paymentId);

    const initial = await db.payments.findOne(
      { _id: paymentId },
      { session: tx },
    );

    if (!initial) {
      throw missing();
    }

    await lockOrg(db, initial.orgId, tx);

    const eventDigest = digest(JSON.stringify(event));

    const replay = await db.webhookReceipts.findOne(
      { eventId: event.eventId },
      { session: tx },
    );

    if (replay) {
      if (replay.digest !== eventDigest) {
        throw conflict('Event ID conflicts with an existing event.');
      }

      return {
        received: true,
        duplicate: true,
      };
    }

    const payment = await db.payments.findOne(
      { _id: paymentId },
      { session: tx },
    );

    if (!payment) {
      throw missing();
    }

    const invoice = await db.invoices.findOne(
      {
        _id: payment.invoiceId,
        orgId: payment.orgId,
      },
      { session: tx },
    );

    // Signed event values must match the stored invoice exactly.
    // The event never overrides the invoice price or currency.
    if (
      payment.method !== 'sandbox' ||
      payment.invoiceId.toHexString() !== event.invoiceId ||
      !invoice ||
      invoice.amountMinor !== event.amountMinor ||
      invoice.currency !== event.currency
    ) {
      throw conflict('Payment event does not match the stored invoice.');
    }

    if (payment.status === 'verified') {
      if (payment.transactionId !== event.transactionId) {
        throw conflict('Payment already settled by another transaction.');
      }
    } else {
      await settle(db, payment, event.transactionId, null, tx);
    }

    await db.webhookReceipts.insertOne(
      {
        _id: new ObjectId(),
        eventId: event.eventId,
        digest: eventDigest,
        paymentId,
        createdAt: new Date(),
      },
      { session: tx },
    );

    return {
      received: true,
      duplicate: payment.status === 'verified',
    };
  });
}

// Consume one assessment-draft unit.
//
// This must run inside the SAME transaction as assessment creation,
// after the existing organization lock and authorization checks.
// If assessment creation fails, usage rolls back too.
export async function consumeAssessmentQuota(
  db: Database,
  orgId: ObjectId,
  resourceId: ObjectId,
  tx: ClientSession,
  now = new Date(),
): Promise<void> {
  const eventKey = 'assessment:' + resourceId.toHexString();

  const existingUsage = await db.usageRecords.findOne(
    { orgId, eventKey },
    { session: tx },
  );

  if (existingUsage) {
    return;
  }

  const subscription = await db.subscriptions.findOne(
    {
      orgId,
      status: 'active',
    },
    { session: tx },
  );

  // Always check the actual expiry date.
  // A stale "active" status must not grant expired access.
  if (!subscription || !subscription.endsAt || subscription.endsAt <= now) {
    throw new AppError(
      402,
      'SUBSCRIPTION_REQUIRED',
      'Activate a plan with an available assessment quota.',
    );
  }

  if (subscription.used >= subscription.plan.assessmentQuota) {
    throw new AppError(
      402,
      'QUOTA_EXCEEDED',
      'Assessment quota exhausted for this subscription period.',
    );
  }

  await db.subscriptions.updateOne(
    {
      _id: subscription._id,
      orgId,
    },
    { $inc: { used: 1 } },
    { session: tx },
  );

  await db.usageRecords.insertOne(
    {
      _id: new ObjectId(),
      orgId,
      subscriptionId: subscription._id,
      eventKey,
      metric: 'assessment_drafts',
      quantity: 1,
      resourceId,
      createdAt: now,
    },
    { session: tx },
  );
}

// Insert configurable plan versions without overwriting existing ones.
// Validate the entire input before starting any inserts.
export async function seedPlans(
  db: Database,
  records: unknown[],
): Promise<void> {
  const plans = records.map((record) => validated(planSchema, record));

  for (const plan of plans) {
    const existing = await db.plans.findOne({
      code: plan.code,
      version: plan.version,
    });

    if (existing) {
      continue;
    }

    await db.plans.insertOne({
      ...plan,
      _id: new ObjectId(),
      createdAt: new Date(),
    });
  }
}
