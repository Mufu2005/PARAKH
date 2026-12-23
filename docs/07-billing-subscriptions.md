# Billing and subscription design

Billing belongs to FYP-I under AGENTS.md. Design supports sandbox checkout and bank-transfer proof submission with administrative reconciliation. No real-money charge, provider integration or payment processing is implemented here. Prices, currencies, tax rules and payment provider are unresolved business decisions; no live financial/legal claim is made.

## Models

| Model            | Required design fields                                                                                                                                    |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plan             | stable code, immutable version, display name, active flag, priceMinor, currency, interval, entitlements, quota definitions, effective dates               |
| Subscription     | orgId, planVersionId, status, periodStart/End, cancelAtPeriodEnd, entitlementVersion, paymentMode, providerRef if applicable                              |
| Invoice          | orgId, subscriptionId, unique number, line-item and price snapshot, subtotal/tax/totalMinor, currency, dueAt, state                                       |
| Payment          | orgId, invoiceId, method, provider, environment sandbox/live, amountMinor, currency, status, unique providerEvent/transaction references, reconciledBy/At |
| PaymentProof     | orgId, paymentId, artifactId, claimedBankReference, submittedBy/At, reviewState, rejectionReason; no automatic settlement flag                            |
| UsageReservation | orgId, assessmentId, metric, quantity, period, expiresAt, state, idempotencyKey                                                                           |
| UsageRecord      | orgId, executionId/aiRunId/artifactId, metric, measuredQuantity, unit, eventKey, period, adjustmentOf                                                     |
| BillingAudit     | actor, action, invoice/payment IDs, old/new state, verification source reference, reason, timestamp                                                       |

Plan entitlements may cover number of projects, concurrent assessments, execution minutes, artifact bytes and AI token budget. Each metric declares reservation and measurement semantics. Avoid per-finding charging: more defects should not become an arbitrary pricing penalty. Module entitlement is commercial availability, never permission to assess a target.

## State transitions

Subscription: `pending_payment -> active -> past_due -> suspended`, with `active -> cancelled` at effective cancellation and `active -> expired` for non-renewal. Recovered verified payment may return past_due/suspended to active subject to period rules. Cancellation of renewal preserves already paid entitlement until periodEnd. Record requested cancellation separately from effective state.

Invoice: `draft -> issued -> paid`, or `issued -> void/uncollectible`. Payment: `pending -> submitted -> verifying -> settled/rejected/failed`; settled may later become `refunded` or `disputed` through a separate audited adjustment. PaymentProof: `uploaded -> under_review -> accepted/rejected`; accepted means document review only, not settlement.

Only verified gateway settlement or finance reconciliation against an actual bank transaction can create settled payment. Check correct account/invoice, amount, currency, transaction uniqueness and environment. Reject cross-org invoice references. Do not count the same bank transaction against two invoices. Partial/overpayments stay under review unless an explicit allocation policy is designed later.

## Exactly-once business effects

Webhook reception verifies signature and replay timestamp and retrieves provider state server-side where supported. Store unique provider+eventId and transaction reference. Apply invoice/payment/subscription changes atomically, guarded by current revision and permitted transitions. Duplicate webhooks return success without double activation or usage grants. Out-of-order failure events cannot undo a later verified settlement without a valid dispute/refund record.

Bank reconciliation requires a finance-admin identity, actual transaction reference and reason. Receipt upload users cannot approve their own settlement. Proof deletion cannot delete the financial ledger. Payment proofs remain private and excluded from general reports, AI prompts and datasets.

## Usage limits and scheduling

At assessment start, atomically reserve the estimated maximum within the subscription period and create the outbox job. Enforce hard runtime caps even if actual cost is uncertain. Concurrent starts must not overdraw quota. On completion/cancellation, settle measured usage once and release unused reservation. Charge infrastructure-failure retries according to an explicit published policy; proposed FYP behavior records actual resource cost but does not consume customer entitlement twice for the same logical operation.

Expired reservation reconciliation checks live leases before release. An assessment crossing a billing period retains its reservation against the start period; storage occupancy is measured separately per period. Quota exhaustion stops new work and produces partial coverage rather than surprise overage charges. Upgrades/downgrades take effect at a recorded boundary; no proration engine in the initial FYP slice.

Suspension blocks new execution; completed reports remain accessible to authorized users according to retention policy. Mid-run subscription changes follow the approved reserved budget unless revoked for security/fraud. Security revocation always stops execution regardless of payment status. Sandbox payment events cannot activate a live commercial subscription.
