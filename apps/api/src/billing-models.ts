import type { ObjectId } from 'mongodb';

// Configurable plan catalogue.
// Prices are integer minor units, not decimal currency amounts.
export interface Plan {
  _id: ObjectId;
  code: 'trial' | 'individual' | 'professional' | 'team';
  version: number;
  name: string;
  description: string;
  priceMinor: number;
  currency: string;
  durationDays: number;
  assessmentQuota: number;
  enabled: boolean;
  createdAt: Date;
}

// Each subscription keeps a snapshot of its purchased plan.
// Future price changes must not change an existing subscription.
export interface Subscription {
  _id: ObjectId;
  orgId: ObjectId;
  plan: Plan;
  status: 'pending' | 'active' | 'expired' | 'cancelled';
  startsAt: Date | null;
  endsAt: Date | null;
  cancelAtPeriodEnd: boolean;
  used: number;
  createdAt: Date;
}

// The invoice records the exact amount and currency owed.
export interface Invoice {
  _id: ObjectId;
  orgId: ObjectId;
  subscriptionId: ObjectId;
  amountMinor: number;
  currency: string;
  status: 'open' | 'paid' | 'void';
  createdAt: Date;
  expiresAt: Date;
}

// A payment remains pending until the server verifies it.
export interface Payment {
  _id: ObjectId;
  orgId: ObjectId;
  invoiceId: ObjectId;
  initiatedBy: ObjectId;
  method: 'sandbox' | 'bank';
  status:
    | 'pending'
    | 'pending-review'
    | 'verified'
    | 'rejected'
    | 'cancelled';
  reference: string | null;
  transactionId: string | null;
  createdAt: Date;
  verifiedAt: Date | null;
}

// Receipt images are stored privately outside MongoDB.
// MongoDB stores the protected file reference and integrity hash.
export interface PaymentProof {
  _id: ObjectId;
  orgId: ObjectId;
  paymentId: ObjectId;
  submittedBy: ObjectId;
  storageKey: string;
  sha256: string;
  bytes: number;
  mime: 'image/png';
  status: 'pending-review' | 'approved' | 'rejected';
  createdAt: Date;
}

// One assessment draft consumes one quota unit.
// A unique event key prevents counting the same event twice.
export interface UsageRecord {
  _id: ObjectId;
  orgId: ObjectId;
  subscriptionId: ObjectId;
  eventKey: string;
  metric: 'assessment_drafts';
  quantity: 1;
  resourceId: ObjectId;
  createdAt: Date;
}

// Records billing actions, including reviewer decisions.
// A null actorId represents an automated server action.
export interface BillingAudit {
  _id: ObjectId;
  orgId: ObjectId | null;
  actorId: ObjectId | null;
  action: string;
  resourceId: ObjectId;
  details: Record<string, string | number | boolean>;
  createdAt: Date;
}

// Stores an operation's result so a repeated request can safely
// return the original result instead of creating another record.
export interface BillingRequest {
  _id: ObjectId;
  orgId: ObjectId;
  key: string;
  fingerprint: string;
  resourceId: ObjectId;
}

// Tracks processed provider events to prevent duplicate settlement.
export interface WebhookReceipt {
  _id: ObjectId;
  eventId: string;
  digest: string;
  paymentId: ObjectId;
  createdAt: Date;
}

// Prevents the same verified transaction from paying
// multiple invoices, including across different organizations.
export interface VerifiedTransaction {
  _id: ObjectId;
  provider: 'sandbox' | 'bank';
  transactionId: string;
  paymentId: ObjectId;
  createdAt: Date;
}