import express, {
  Router,
  type Request,
  type ErrorRequestHandler,
} from 'express';
import { rateLimit } from 'express-rate-limit';
import { ObjectId, MongoServerError, type ClientSession } from 'mongodb';
import { z } from 'zod';

import type { Database } from './database.js';
import type { AuthConfig } from './auth-config.js';
import type { BillingConfig } from './billing-config.js';

import { readSessionCookie, requireTrustedRequest } from './auth-http.js';
import { createSessionService } from './sessions.js';
import { AppError } from './errors.js';

import {
  audit,
  conflict,
  createPayment,
  createSubscription,
  expire,
  lockOrg,
  missing,
  objectId,
  planSchema,
  processWebhook,
  settle,
  transaction,
  validated,
  voidInvoice,
} from './billing-service.js';

import { SandboxProvider, digest } from './billing-provider.js';

import {
  loadReceipt,
  MAX_RECEIPT_BYTES,
  removeReceipt,
  storeReceipt,
} from './billing-storage.js';

// Reject unexpected fields, including on empty-body operations.
const empty = z.object({}).strict();

// UUIDs are suitable request keys.
const keySchema = z.string().regex(/^[A-Za-z0-9_-]{16,100}$/);

const referenceSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9/-]{5,79}$/);

export function createBillingRouters(
  db: Database,
  auth: AuthConfig,
  config: BillingConfig,
) {
  const router = Router();
  const webhook = Router();

  const sessions = createSessionService(db);
  const trusted = requireTrustedRequest(auth);
  const provider = new SandboxProvider(config.secret);

  // Local per-process limits for this development implementation.
  router.use(
    rateLimit({
      windowMs: 60000,
      limit: 120,
      standardHeaders: true,
      legacyHeaders: false,
    }),
  );

  webhook.use(
    rateLimit({
      windowMs: 60000,
      limit: 120,
      standardHeaders: true,
      legacyHeaders: false,
    }),
  );

  // Resolve the authenticated user from the existing session cookie.
  async function actor(req: Request) {
    const user = await sessions.authenticate(readSessionCookie(req, auth));

    if (!user) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Sign in to continue.');
    }

    return user;
  }

  // Platform reviewers are configured server-side.
  // Organization admins do not automatically become reviewers.
  async function reviewer(req: Request) {
    const user = await actor(req);

    if (!config.reviewerIds.includes(user._id.toHexString())) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'Platform billing reviewer access required.',
      );
    }

    return user;
  }

  // Authenticate, check live organization membership and serialize
  // billing changes within the same MongoDB transaction.
  async function scoped<T>(
    req: Request,
    manage: boolean,
    fn: (orgId: ObjectId, userId: ObjectId, tx: ClientSession) => Promise<T>,
  ): Promise<T> {
    const user = await actor(req);
    const orgId = objectId(req.params.orgId);

    return transaction(db, async (tx) => {
      const member = await db.memberships.findOneAndUpdate(
        {
          orgId,
          userId: user._id,
        },
        {
          $inc: { permissionVersion: 1 },
        },
        {
          session: tx,
          returnDocument: 'after',
        },
      );

      if (!member) {
        throw missing();
      }

      if (manage && !['owner', 'admin'].includes(member.role)) {
        throw new AppError(
          403,
          'FORBIDDEN',
          'Only organization owners and admins can manage billing.',
        );
      }

      await lockOrg(db, orgId, tx);
      await expire(db, orgId, tx);

      return fn(orgId, user._id, tx);
    });
  }

  // Tell the UI whether this account is a platform reviewer.
  router.get('/capabilities', async (req, res) => {
    const user = await actor(req);

    res.json({
      sandboxOnly: true,
      reviewer: config.reviewerIds.includes(user._id.toHexString()),
    });
  });

  router.get('/plans', async (req, res) => {
    await actor(req);

    const plans = await db.plans
      .find({ enabled: true })
      .sort({ version: -1 })
      .limit(100)
      .toArray();

    res.json({
      plans,
      notice: 'Proposed FYP demo prices only. No real money.',
    });
  });

  // Publish a new immutable plan version.
  router.post('/admin/plans', trusted, async (req, res) => {
    const user = await reviewer(req);
    const plan = validated(planSchema, req.body);

    const record = {
      ...plan,
      _id: new ObjectId(),
      createdAt: new Date(),
    };

    await transaction(db, async (tx) => {
      const existing = await db.plans.findOne(
        {
          code: plan.code,
          version: plan.version,
        },
        { session: tx },
      );

      if (existing) {
        throw conflict(
          'Publish a new plan version. Existing versions are immutable.',
        );
      }

      await db.plans.insertOne(record, { session: tx });

      await audit(db, tx, null, user._id, 'plan.published', record._id, {
        code: plan.code,
        version: plan.version,
      });
    });

    res.status(201).json({ plan: record });
  });

  // Retirement hides a plan from new purchases.
  // Existing subscription snapshots remain unchanged.
  router.post('/admin/plans/:planId/retire', trusted, async (req, res) => {
    const user = await reviewer(req);
    validated(empty, req.body);

    const id = objectId(req.params.planId);

    await transaction(db, async (tx) => {
      const plan = await db.plans.findOne({ _id: id }, { session: tx });

      if (!plan) {
        throw missing();
      }

      await db.plans.updateOne(
        { _id: id },
        { $set: { enabled: false } },
        { session: tx },
      );

      await audit(db, tx, null, user._id, 'plan.retired', id);
    });

    res.status(204).end();
  });

  // Latest organization billing records.
  router.get('/organizations/:orgId', async (req, res) => {
    const result = await scoped(req, false, async (orgId, _userId, tx) => {
      // Keep transaction operations sequential.
      const subscriptions = await db.subscriptions
        .find({ orgId }, { session: tx })
        .sort({ _id: -1 })
        .limit(101)
        .toArray();

      const invoices = await db.invoices
        .find({ orgId }, { session: tx })
        .sort({ _id: -1 })
        .limit(101)
        .toArray();

      const payments = await db.payments
        .find({ orgId }, { session: tx })
        .sort({ _id: -1 })
        .limit(101)
        .toArray();

      const proofs = await db.paymentProofs
        .find({ orgId }, { session: tx })
        .sort({ _id: -1 })
        .limit(101)
        .toArray();

      const usage = await db.usageRecords
        .find({ orgId }, { session: tx })
        .sort({ _id: -1 })
        .limit(101)
        .toArray();

      return {
        subscriptions: subscriptions.slice(0, 100),
        invoices: invoices.slice(0, 100),
        payments: payments.slice(0, 100),

        // Never expose private file paths or storage keys.
        proofs: proofs.slice(0, 100).map((proof) => ({
          _id: proof._id,
          paymentId: proof.paymentId,
          status: proof.status,
          createdAt: proof.createdAt,
        })),

        usage: usage.slice(0, 100),

        truncated: [subscriptions, invoices, payments, proofs, usage].some(
          (records) => records.length > 100,
        ),
      };
    });

    res.json(result);
  });

  // Cursor pagination for older billing records.
  router.get('/organizations/:orgId/history/:kind', async (req, res) => {
    const kind = validated(
      z.enum(['subscriptions', 'invoices', 'payments', 'proofs', 'usage']),
      req.params.kind,
    );

    const before =
      req.query.before === undefined ? undefined : objectId(req.query.before);

    const result = await scoped(req, false, async (orgId, _userId, tx) => {
      const filter = {
        orgId,
        ...(before ? { _id: { $lt: before } } : {}),
      };

      const collection = {
        subscriptions: db.subscriptions,
        invoices: db.invoices,
        payments: db.payments,
        proofs: db.paymentProofs,
        usage: db.usageRecords,
      }[kind];

      const rows = await collection
        .find(filter, { session: tx })
        .sort({ _id: -1 })
        .limit(51)
        .toArray();

      const records = rows.slice(0, 50).map((row) => {
        if ('storageKey' in row) {
          return {
            _id: row._id,
            paymentId: row.paymentId,
            status: row.status,
            createdAt: row.createdAt,
          };
        }

        return row;
      });

      return {
        records,
        nextCursor: rows.length > 50 ? records.at(-1)!._id.toHexString() : null,
      };
    });

    res.json(result);
  });

  router.post(
    '/organizations/:orgId/subscriptions',
    trusted,
    async (req, res) => {
      const input = validated(
        z
          .object({
            planId: z.string(),
            key: keySchema,
          })
          .strict(),
        req.body,
      );

      const subscriptionId = await scoped(req, true, (orgId, userId, tx) =>
        createSubscription(
          db,
          orgId,
          userId,
          objectId(input.planId),
          input.key,
          tx,
        ),
      );

      res.status(201).json({ subscriptionId });
    },
  );

  router.post(
    '/organizations/:orgId/subscriptions/:subscriptionId/cancel',
    trusted,
    async (req, res) => {
      validated(empty, req.body);

      await scoped(req, true, async (orgId, userId, tx) => {
        const subscription = await db.subscriptions.findOne(
          {
            _id: objectId(req.params.subscriptionId),
            orgId,
          },
          { session: tx },
        );

        if (!subscription) {
          throw missing();
        }

        // Preserve active access until the period ends.
        if (subscription.status === 'active') {
          if (!subscription.cancelAtPeriodEnd) {
            await db.subscriptions.updateOne(
              { _id: subscription._id },
              { $set: { cancelAtPeriodEnd: true } },
              { session: tx },
            );

            await audit(
              db,
              tx,
              orgId,
              userId,
              'subscription.cancellation_scheduled',
              subscription._id,
            );
          }
        } else if (subscription.status === 'pending') {
          // An unpaid subscription can be cancelled immediately.
          await db.subscriptions.updateOne(
            { _id: subscription._id },
            { $set: { status: 'cancelled' } },
            { session: tx },
          );

          const invoice = await db.invoices.findOne(
            {
              orgId,
              subscriptionId: subscription._id,
              status: 'open',
            },
            { session: tx },
          );

          if (invoice) {
            await voidInvoice(db, invoice, tx);
          }

          await audit(
            db,
            tx,
            orgId,
            userId,
            'subscription.cancelled',
            subscription._id,
          );
        }
      });

      res.status(204).end();
    },
  );

  router.post(
    '/organizations/:orgId/invoices/:invoiceId/payments',
    trusted,
    async (req, res) => {
      const input = validated(
        z.discriminatedUnion('method', [
          z
            .object({
              method: z.literal('sandbox'),
              key: keySchema,
            })
            .strict(),

          z
            .object({
              method: z.literal('bank'),
              reference: referenceSchema,
              key: keySchema,
            })
            .strict(),
        ]),
        req.body,
      );

      const payment = await scoped(req, true, (orgId, userId, tx) =>
        createPayment(
          db,
          orgId,
          userId,
          objectId(req.params.invoiceId),
          input.method,
          input.method === 'bank' ? input.reference : null,
          input.key,
          tx,
        ),
      );

      res.status(201).json({
        payment,
        checkout:
          payment.method === 'sandbox'
            ? provider.createCheckout(payment._id.toHexString())
            : null,
      });
    },
  );

  // Development-only provider emulator.
  // Generates a signed event server-side, then uses the SAME
  // verifier and settlement handler as the HTTP webhook.
  router.post(
    '/organizations/:orgId/payments/:paymentId/simulate',
    trusted,
    async (req, res) => {
      validated(empty, req.body);

      const data = await scoped(req, true, async (orgId, _userId, tx) => {
        const payment = await db.payments.findOne(
          {
            _id: objectId(req.params.paymentId),
            orgId,
            method: 'sandbox',
          },
          { session: tx },
        );

        if (!payment) {
          throw missing();
        }

        const invoice = await db.invoices.findOne(
          {
            _id: payment.invoiceId,
            orgId,
          },
          { session: tx },
        );

        if (!invoice) {
          throw missing();
        }

        return { payment, invoice };
      });

      const paymentId = data.payment._id.toHexString();

      // Stable IDs make repeated simulation idempotent.
      const event = {
        eventId: 'evt_' + digest(paymentId).slice(0, 32),
        transactionId: 'sim_' + digest('tx:' + paymentId).slice(0, 32),
        paymentId,
        invoiceId: data.invoice._id.toHexString(),
        amountMinor: data.invoice.amountMinor,
        currency: data.invoice.currency,
        status: 'succeeded',
        environment: 'sandbox',
      };

      const raw = Buffer.from(JSON.stringify(event));
      const timestamp = String(Math.floor(Date.now() / 1000));

      const verified = provider.verifyWebhook(
        raw,
        timestamp,
        provider.sign(raw, timestamp),
      );

      res.json(await processWebhook(db, verified));
    },
  );

  // Image uploads use raw image bodies rather than JSON.
  router.post(
    '/organizations/:orgId/payments/:paymentId/receipt',

    // Authenticate before reading/decoding the image.
    async (req, _res, next) => {
      if (
        req.get('origin') !== auth.webOrigin ||
        req.get('x-parakh-request') !== '1'
      ) {
        throw new AppError(403, 'REQUEST_REJECTED', 'Untrusted request.');
      }

      if (
        !['image/jpeg', 'image/png'].includes(req.get('content-type') ?? '')
      ) {
        throw new AppError(415, 'RECEIPT_TYPE', 'Upload JPG or PNG.');
      }

      await scoped(req, true, async (orgId, _userId, tx) => {
        const payment = await db.payments.findOne(
          {
            _id: objectId(req.params.paymentId),
            orgId,
            method: 'bank',
            status: 'pending',
          },
          { session: tx },
        );

        if (!payment) {
          throw missing();
        }
      });

      next();
    },

    express.raw({
      type: ['image/png', 'image/jpeg'],
      limit: MAX_RECEIPT_BYTES,
      inflate: false,
    }),

    async (req, res) => {
      const file = await storeReceipt(
        config.receiptDir,
        req.body as Buffer,
        req.get('content-type')!,
      );

      try {
        // Recheck permission/payment state after image processing.
        const proof = await scoped(req, true, async (orgId, userId, tx) => {
          const payment = await db.payments.findOne(
            {
              _id: objectId(req.params.paymentId),
              orgId,
              method: 'bank',
              status: 'pending',
            },
            { session: tx },
          );

          if (!payment) {
            throw conflict('Payment no longer accepts a receipt.');
          }

          const existing = await db.paymentProofs.findOne(
            { paymentId: payment._id },
            { session: tx },
          );

          if (existing) {
            throw conflict('Receipt already submitted.');
          }

          const record = {
            _id: new ObjectId(),
            orgId,
            paymentId: payment._id,
            submittedBy: userId,
            ...file,
            status: 'pending-review' as const,
            createdAt: new Date(),
          };

          await db.paymentProofs.insertOne(record, { session: tx });

          await db.payments.updateOne(
            { _id: payment._id },
            { $set: { status: 'pending-review' } },
            { session: tx },
          );

          await audit(db, tx, orgId, userId, 'proof.submitted', record._id, {
            sha256: file.sha256,
          });

          return {
            _id: record._id,
            status: record.status,
          };
        });

        res.status(201).json({ proof });
      } catch (error) {
        // Remove an unreferenced file only when MongoDB confirms
        // that no proof was committed. Retain uncertain files
        // for later reconciliation instead of deleting live data.
        const committed = await db.paymentProofs
          .findOne({ storageKey: file.storageKey })
          .catch(() => undefined);

        if (committed === null) {
          await removeReceipt(config.receiptDir, file.storageKey).catch(
            () => {},
          );
        }

        throw error;
      }
    },
  );

  // Protected download: no public/static receipt URLs.
  router.get('/proofs/:proofId/image', async (req, res) => {
    const user = await actor(req);

    const proof = await db.paymentProofs.findOne({
      _id: objectId(req.params.proofId),
    });

    if (!proof) {
      throw missing();
    }

    const isReviewer = config.reviewerIds.includes(user._id.toHexString());

    if (!isReviewer) {
      const membership = await db.memberships.findOne({
        orgId: proof.orgId,
        userId: user._id,
        role: { $in: ['owner', 'admin'] },
      });

      if (!membership) {
        throw missing();
      }
    }

    const image = await loadReceipt(config.receiptDir, proof.storageKey);

    res.set({
      'Content-Type': 'image/png',
      'Content-Disposition': 'attachment; filename="receipt.png"',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    });

    res.send(image);
  });

  // Oldest pending receipts first.
  router.get('/admin/review', async (req, res) => {
    await reviewer(req);

    const proofs = await db.paymentProofs
      .find({ status: 'pending-review' })
      .sort({ createdAt: 1 })
      .limit(101)
      .toArray();

    const reviews = [];

    for (const proof of proofs.slice(0, 100)) {
      const payment = await db.payments.findOne({
        _id: proof.paymentId,
        orgId: proof.orgId,
      });

      if (!payment) {
        continue;
      }

      const invoice = await db.invoices.findOne({
        _id: payment.invoiceId,
        orgId: proof.orgId,
      });

      if (!invoice) {
        continue;
      }

      reviews.push({
        proof: {
          _id: proof._id,
          orgId: proof.orgId,
          paymentId: proof.paymentId,
          sha256: proof.sha256,
          createdAt: proof.createdAt,
        },
        payment,
        invoice,
      });
    }

    res.json({
      reviews,
      truncated: proofs.length > 100,
    });
  });

  router.post('/admin/proofs/:proofId/review', trusted, async (req, res) => {
    const user = await reviewer(req);

    const input = validated(
      z.discriminatedUnion('decision', [
        z
          .object({
            decision: z.literal('reject'),
            reason: z.string().trim().min(5).max(500),
          })
          .strict(),

        z
          .object({
            decision: z.literal('approve'),
            reason: z.string().trim().min(5).max(500),
            verifiedReference: referenceSchema,
            verifiedAmountMinor: z.number().int().positive(),
            verifiedCurrency: z.string().regex(/^[A-Z]{3}$/),
            statementEvidence: z
              .string()
              .regex(/^evidence:\/\/[A-Za-z0-9/_-]{3,180}$/),
            receiptSha256: z.string().regex(/^[a-f\d]{64}$/),
          })
          .strict(),
      ]),
      req.body,
    );

    await transaction(db, async (tx) => {
      const initial = await db.paymentProofs.findOne(
        { _id: objectId(req.params.proofId) },
        { session: tx },
      );

      if (!initial) {
        throw missing();
      }

      await lockOrg(db, initial.orgId, tx);

      const proof = await db.paymentProofs.findOne(
        { _id: initial._id },
        { session: tx },
      );

      if (!proof) {
        throw missing();
      }

      // Reviewers must be independent of the paying organization.
      const conflictingMembership = await db.memberships.findOne(
        {
          orgId: proof.orgId,
          userId: user._id,
        },
        { session: tx },
      );

      if (proof.submittedBy.equals(user._id) || conflictingMembership) {
        throw new AppError(
          403,
          'REVIEW_CONFLICT',
          'Use an independent platform reviewer outside this organization.',
        );
      }

      const payment = await db.payments.findOne(
        {
          _id: proof.paymentId,
          orgId: proof.orgId,
        },
        { session: tx },
      );

      if (!payment) {
        throw missing();
      }

      if (payment.initiatedBy.equals(user._id)) {
        throw new AppError(
          403,
          'REVIEW_CONFLICT',
          'Cannot review your own payment.',
        );
      }

      if (
        proof.status !== 'pending-review' ||
        payment.status !== 'pending-review'
      ) {
        throw conflict(
          'Receipt has already been reviewed or payment cancelled.',
        );
      }

      if (input.decision === 'approve') {
        const invoice = await db.invoices.findOne(
          {
            _id: payment.invoiceId,
            orgId: payment.orgId,
          },
          { session: tx },
        );

        // These values must come from independent manual
        // reconciliation with the simulated bank statement.
        if (
          !invoice ||
          input.verifiedReference !== payment.reference ||
          input.verifiedAmountMinor !== invoice.amountMinor ||
          input.verifiedCurrency !== invoice.currency ||
          input.receiptSha256 !== proof.sha256
        ) {
          throw conflict(
            'Verified statement transaction or receipt does not match this payment.',
          );
        }

        await settle(db, payment, input.verifiedReference, user._id, tx);

        await db.paymentProofs.updateOne(
          { _id: proof._id },
          { $set: { status: 'approved' } },
          { session: tx },
        );

        await audit(
          db,
          tx,
          payment.orgId,
          user._id,
          'proof.approved',
          proof._id,
          {
            reason: input.reason,
            statementEvidence: input.statementEvidence,
            receiptSha256: input.receiptSha256,
            verifiedReference: input.verifiedReference,
            verifiedAmountMinor: input.verifiedAmountMinor,
            verifiedCurrency: input.verifiedCurrency,
          },
        );
      } else {
        await db.paymentProofs.updateOne(
          { _id: proof._id },
          { $set: { status: 'rejected' } },
          { session: tx },
        );

        await db.payments.updateOne(
          { _id: payment._id },
          { $set: { status: 'rejected' } },
          { session: tx },
        );

        await audit(
          db,
          tx,
          payment.orgId,
          user._id,
          'proof.rejected',
          proof._id,
          { reason: input.reason },
        );
      }
    });

    res.status(204).end();
  });

  router.get('/admin/audit', async (req, res) => {
    await reviewer(req);

    const rows = await db.billingAudit
      .find({})
      .sort({ _id: -1 })
      .limit(201)
      .toArray();

    res.json({
      events: rows.slice(0, 200),
      truncated: rows.length > 200,
    });
  });

  // This router MUST be mounted before express.json().
  // Signature verification needs the original request bytes.
  webhook.post(
    '/sandbox',
    express.raw({
      type: 'application/json',
      limit: '16kb',
      inflate: false,
    }),
    async (req, res) => {
      if (!Buffer.isBuffer(req.body)) {
        throw new AppError(
          415,
          'UNSUPPORTED_MEDIA_TYPE',
          'Webhook requires raw application/json.',
        );
      }

      const event = provider.verifyWebhook(
        req.body,
        req.get('x-billing-timestamp'),
        req.get('x-billing-signature'),
      );

      try {
        res.json(await processWebhook(db, event));
      } catch (error) {
        if (error instanceof MongoServerError && error.code === 11000) {
          throw conflict(
            'Event or transaction already allocated; retry the original event.',
          );
        }

        throw error;
      }
    },
  );

  // Convert unique-index conflicts into a safe HTTP response.
  const duplicateError: ErrorRequestHandler = (error, _req, _res, next) => {
    next(
      error instanceof MongoServerError && error.code === 11000
        ? conflict(
            'A billing record already exists for this request or transaction.',
          )
        : error,
    );
  };

  router.use(duplicateError);

  return { router, webhook };
}
