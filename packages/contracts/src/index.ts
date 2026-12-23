/** Liveness only; does not claim database readiness. */
export interface HealthResponse {
  schemaVersion: '1.0';
  service: 'api' | 'agent';
  status: 'ok';
  capabilities: [];
}

// Public responses never contain password hashes or session tokens.
export interface PlatformUser {
  id: string;
  name: string;
  email: string;
}

export type PlatformRole = 'owner' | 'admin' | 'assessor' | 'viewer';

export interface PlatformOrganization {
  id: string;
  name: string;
  role: PlatformRole;
}

export interface PlatformSession {
  user: PlatformUser;
  organizations: PlatformOrganization[];
}

export interface ProjectView {
  id: string;
  orgId: string;
  name: string;
  description: string;
  createdAt: string;
  updatedAt: string;
}

export interface TargetScope {
  scheme: 'http' | 'https';
  host: string;
  port: number;
  pathPrefixes: string[];
  excludedPaths: string[];
}

export interface RepositoryReference {
  url: string;
  revision: string;
  paths: string[];
}

export interface TargetConfiguration {
  name: string;
  kind:
    | 'public'
    | 'staging'
    | 'localhost'
    | 'docker'
    | 'private'
    | 'repository-only';
  environment: 'development' | 'test' | 'staging' | 'production';
  accessTypes: (
    'runtime' | 'repository' | 'authenticated-browser' | 'api' | 'database'
  )[];
  scope: TargetScope[];
  repositories: RepositoryReference[];
  credentialRefs: string[];
}

export interface TargetView extends TargetConfiguration {
  id: string;
  orgId: string;
  projectId: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  approval: {
    actorId: string;
    evidenceRef: string;
    approvedAt: string;
    expiresAt: string;
    targetVersion: number;
  } | null;
}

export interface AssessmentView {
  id: string;
  orgId: string;
  projectId: string;
  targetId: string;
  name: string;
  mode: 'black-box' | 'white-box' | 'full';
  status: import('./assessment-data.js').Assessment['status'];
  version: number;
  createdAt: string;
  updatedAt: string;
  targetSnapshot: TargetView;
}

export interface ResourceList<T> {
  truncated: boolean;
  items: T[];
}

// Billing IDs and dates are serialized strings in API responses.
export interface BillingPlan {
  _id: string;
  code: 'trial' | 'individual' | 'professional' | 'team';
  version: number;
  name: string;
  description: string;
  priceMinor: number;
  currency: string;
  durationDays: number;
  assessmentQuota: number;
  enabled: boolean;
}

export interface BillingSubscription {
  _id: string;
  plan: BillingPlan;
  status: 'pending' | 'active' | 'expired' | 'cancelled';
  startsAt: string | null;
  endsAt: string | null;
  cancelAtPeriodEnd: boolean;
  used: number;
}

export interface BillingInvoice {
  _id: string;
  subscriptionId: string;
  amountMinor: number;
  currency: string;
  status: 'open' | 'paid' | 'void';
  expiresAt: string;
  createdAt: string;
}

export interface BillingPayment {
  _id: string;
  invoiceId: string;
  method: 'sandbox' | 'bank';
  status: 'pending' | 'pending-review' | 'verified' | 'rejected' | 'cancelled';
  reference: string | null;
  transactionId: string | null;
  createdAt: string;
}

export interface BillingProof {
  _id: string;
  paymentId: string;
  status: 'pending-review' | 'approved' | 'rejected';
}

export interface BillingSnapshot {
  subscriptions: BillingSubscription[];
  invoices: BillingInvoice[];
  payments: BillingPayment[];
  proofs: BillingProof[];
  usage: Array<{
    _id: string;
    resourceId: string;
    quantity: number;
    metric: string;
    createdAt: string;
  }>;
  truncated: boolean;
}

export interface BillingReview {
  proof: {
    _id: string;
    orgId: string;
    paymentId: string;
    sha256: string;
    createdAt: string;
  };
  payment: BillingPayment;
  invoice: BillingInvoice;
}
