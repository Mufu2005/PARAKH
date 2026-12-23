import { useEffect, useState, type FormEvent } from 'react';
import { Button, Card, Field, Notice } from '@parakh/ui';
import type {
  BillingPlan,
  BillingSnapshot,
  BillingReview,
} from '@parakh/contracts';

import { api, ApiError, errorMessage } from './api';
import './billing.css';

// Show the stored integer amount explicitly.
// These are demonstration amounts, not real payment requests.
function money(minor: number, currency: string): string {
  return `${minor} ${currency} minor units (simulated)`;
}

export default function BillingPanel({
  orgId,
  role,
}: {
  orgId: string;
  role: string;
}) {
  const [plans, setPlans] = useState<BillingPlan[]>([]);
  const [data, setData] = useState<BillingSnapshot | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);

  const manage = ['owner', 'admin'].includes(role);
  const base = `/billing/organizations/${orgId}`;

  // Fetch the catalogue and this organization's billing records.
  useEffect(() => {
    const controller = new AbortController();

    setData(null);
    setError('');

    void Promise.all([
      api<{ plans: BillingPlan[] }>('/billing/plans', {
        signal: controller.signal,
      }),
      api<BillingSnapshot>(base, {
        signal: controller.signal,
      }),
    ])
      .then(([catalogue, snapshot]) => {
        if (controller.signal.aborted) return;
        setPlans(catalogue.plans);
        setData(snapshot);
      })
      .catch((failure) => {
        if (!controller.signal.aborted) {
          setError(errorMessage(failure));
        }
      });

    return () => controller.abort();
  }, [base, tick]);

  // After every successful mutation, reload server state.
  // The browser never assumes a payment succeeded.
  async function action(fn: () => Promise<unknown>) {
    if (busy) return;

    setBusy(true);
    setError('');

    try {
      await fn();
      setTick((value) => value + 1);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  async function checkout(
    event: FormEvent<HTMLFormElement>,
    invoiceId: string,
  ) {
    event.preventDefault();

    const values = new FormData(event.currentTarget);
    const method = String(values.get('method'));

    await action(() =>
      api(`${base}/invoices/${invoiceId}/payments`, {
        method: 'POST',
        body: {
          method,
          key: crypto.randomUUID(),
          ...(method === 'bank'
            ? { reference: String(values.get('reference') ?? '') }
            : {}),
        },
      }),
    );
  }

  async function upload(event: FormEvent<HTMLFormElement>, paymentId: string) {
    event.preventDefault();

    const file = new FormData(event.currentTarget).get('receipt');

    if (!(file instanceof File) || !file.size) {
      setError('Choose a receipt image.');
      return;
    }

    if (
      file.size > 5 * 1024 * 1024 ||
      !['image/jpeg', 'image/png'].includes(file.type)
    ) {
      setError('Choose a JPG or PNG up to 5 MiB.');
      return;
    }

    await action(async () => {
      // Upload raw image bytes: the normal API helper sends JSON.
      const response = await fetch(`/v1${base}/payments/${paymentId}/receipt`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': file.type,
          'X-Parakh-Request': '1',
        },
        body: file,
      });

      if (!response.ok) {
        let message = 'Receipt upload failed.';

        const result: unknown = await response.json().catch(() => null);

        if (
          typeof result === 'object' &&
          result !== null &&
          'error' in result &&
          typeof result.error === 'object' &&
          result.error !== null &&
          'message' in result.error &&
          typeof result.error.message === 'string'
        ) {
          message = result.error.message;
        }

        throw new ApiError(response.status, message);
      }
    });
  }

  const current = data?.subscriptions.find(
    (subscription) =>
      subscription.status === 'active' || subscription.status === 'pending',
  );

  return (
    <Card>
      <div className="billing-section">
        <h2>Billing</h2>
        <p>
          FYP sandbox only. Proposed configurable prices. Do not transfer real
          money.
        </p>

        {error && <Notice>{error}</Notice>}

        {!data ? (
          <>
            {!error && <p role="status">Loading billing…</p>}
            {error && (
              <Button
                variant="secondary"
                onClick={() => setTick((value) => value + 1)}
              >
                Retry billing
              </Button>
            )}
          </>
        ) : (
          <>
            {current ? (
              <div className="billing-plan">
                <h3>
                  {current.plan.name} · {current.status}
                </h3>
                <p>
                  Assessment drafts: {current.used} /{' '}
                  {current.plan.assessmentQuota}
                </p>
                <p>
                  Ends:{' '}
                  {current.endsAt
                    ? new Date(current.endsAt).toLocaleString()
                    : 'Period starts after payment verification'}
                </p>
                <p>
                  {current.cancelAtPeriodEnd
                    ? 'Cancellation scheduled for period end.'
                    : 'No automatic renewal or charge.'}
                </p>

                {manage && !current.cancelAtPeriodEnd && (
                  <Button
                    variant="secondary"
                    disabled={busy}
                    onClick={() =>
                      void action(() =>
                        api(`${base}/subscriptions/${current._id}/cancel`, {
                          method: 'POST',
                        }),
                      )
                    }
                  >
                    {current.status === 'active'
                      ? 'Cancel at period end'
                      : 'Cancel pending subscription'}
                  </Button>
                )}
              </div>
            ) : (
              <p>No active subscription. Choose a plan below.</p>
            )}

            {!manage && (
              <Notice tone="info">
                Only organization owners and admins can manage billing.
              </Notice>
            )}

            <div className="billing-plans">
              {plans.map((plan) => (
                <article className="billing-plan" key={plan._id}>
                  <h3>
                    {plan.name} · V{plan.version}
                  </h3>
                  <p>{money(plan.priceMinor, plan.currency)}</p>
                  <p>
                    {plan.durationDays} days · {plan.assessmentQuota} assessment
                    drafts
                  </p>
                  <p>{plan.description}</p>

                  {manage && (
                    <Button
                      disabled={busy || Boolean(current)}
                      onClick={() =>
                        void action(() =>
                          api(`${base}/subscriptions`, {
                            method: 'POST',
                            body: {
                              planId: plan._id,
                              key: crypto.randomUUID(),
                            },
                          }),
                        )
                      }
                    >
                      {plan.code === 'trial' ? 'Activate trial' : 'Choose plan'}
                    </Button>
                  )}
                </article>
              ))}
            </div>

            <h3>Invoices & payments</h3>
            {data.invoices.length === 0 && <p>No invoices yet.</p>}

            {data.invoices.map((invoice) => (
              <article className="billing-plan" key={invoice._id}>
                <p>
                  Invoice {invoice._id} · {invoice.status}
                </p>
                <p>{money(invoice.amountMinor, invoice.currency)}</p>

                {invoice.status === 'open' && (
                  <p>
                    Pay before {new Date(invoice.expiresAt).toLocaleString()}
                  </p>
                )}

                {invoice.status === 'open' &&
                  manage &&
                  !data.payments.some(
                    (payment) =>
                      payment.invoiceId === invoice._id &&
                      ['pending', 'pending-review'].includes(payment.status),
                  ) && (
                    <form
                      onSubmit={(event) => void checkout(event, invoice._id)}
                    >
                      <label className="field">
                        Payment method
                        <select name="method" disabled={busy}>
                          <option value="sandbox">Sandbox checkout</option>
                          <option value="bank">Simulated bank transfer</option>
                        </select>
                      </label>

                      <Field
                        label="Bank transaction reference (bank only)"
                        name="reference"
                        placeholder="DEMO-BANK-0001"
                        maxLength={80}
                        disabled={busy}
                      />

                      <Button type="submit" disabled={busy}>
                        Create payment
                      </Button>
                    </form>
                  )}

                {data.payments
                  .filter((payment) => payment.invoiceId === invoice._id)
                  .map((payment) => (
                    <div className="billing-plan" key={payment._id}>
                      <p>
                        {payment.method} · {payment.status}
                      </p>
                      <p>
                        Reference:{' '}
                        {payment.reference ??
                          payment.transactionId ??
                          payment._id}
                      </p>

                      {manage &&
                        payment.status === 'pending' &&
                        payment.method === 'sandbox' && (
                          <Button
                            disabled={busy}
                            onClick={() =>
                              void action(() =>
                                api(
                                  `${base}/payments/${payment._id}/simulate`,
                                  {
                                    method: 'POST',
                                  },
                                ),
                              )
                            }
                          >
                            Simulate provider payment
                          </Button>
                        )}

                      {manage &&
                        payment.status === 'pending' &&
                        payment.method === 'bank' && (
                          <form
                            onSubmit={(event) =>
                              void upload(event, payment._id)
                            }
                          >
                            <Field
                              label="Receipt image (JPG/PNG, maximum 5 MiB)"
                              name="receipt"
                              type="file"
                              accept="image/jpeg,image/png"
                              required
                              disabled={busy}
                            />
                            <Button type="submit" disabled={busy}>
                              Submit for review
                            </Button>
                          </form>
                        )}

                      {data.proofs
                        .filter((proof) => proof.paymentId === payment._id)
                        .map((proof) => (
                          <p key={proof._id}>
                            Receipt: {proof.status}{' '}
                            {manage && (
                              <a href={`/v1/billing/proofs/${proof._id}/image`}>
                                Download private receipt
                              </a>
                            )}
                          </p>
                        ))}
                    </div>
                  ))}
              </article>
            ))}

            <details>
              <summary>Subscription history</summary>
              {data.subscriptions.map((subscription) => (
                <p key={subscription._id}>
                  {subscription.plan.name} V{subscription.plan.version}
                  {' · '}
                  {subscription.status}
                  {' · '}
                  {subscription.used} used
                </p>
              ))}
            </details>

            <details>
              <summary>Usage history</summary>
              {data.usage.length === 0 && <p>No usage recorded.</p>}
              {data.usage.map((usage) => (
                <p key={usage._id}>
                  {new Date(usage.createdAt).toLocaleString()}
                  {' · '}
                  {usage.metric}
                  {' · '}
                  {usage.quantity}
                  {' · '}
                  {usage.resourceId}
                </p>
              ))}
            </details>

            {data.truncated && (
              <Notice tone="info">
                Showing the latest 100 records per category. Use complete
                history below for older records.
              </Notice>
            )}

            <div className="billing-actions">
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => setTick((value) => value + 1)}
              >
                Refresh billing status
              </Button>
            </div>

            <BillingHistory orgId={orgId} />
          </>
        )}
      </div>
    </Card>
  );
}

function BillingHistory({ orgId }: { orgId: string }) {
  const [kind, setKind] = useState('payments');
  const [records, setRecords] = useState<Array<Record<string, unknown>>>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [started, setStarted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function load(more = false) {
    if (busy) return;

    setBusy(true);
    setError('');

    try {
      const query = more && cursor ? `?before=${cursor}` : '';

      const result = await api<{
        records: Array<Record<string, unknown>>;
        nextCursor: string | null;
      }>(`${`/billing/organizations/${orgId}`}/history/${kind}${query}`);

      setRecords((old) =>
        more ? [...old, ...result.records] : result.records,
      );
      setCursor(result.nextCursor);
      setStarted(true);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <details>
      <summary>Browse complete billing history</summary>
      <div className="billing-history">
        <label className="field">
          Record category
          <select
            value={kind}
            disabled={busy}
            onChange={(event) => {
              setKind(event.target.value);
              setRecords([]);
              setCursor(null);
              setStarted(false);
              setError('');
            }}
          >
            {['payments', 'invoices', 'subscriptions', 'usage', 'proofs'].map(
              (category) => (
                <option key={category} value={category}>
                  {category}
                </option>
              ),
            )}
          </select>
        </label>

        {error && <Notice>{error}</Notice>}

        <Button variant="secondary" disabled={busy} onClick={() => void load()}>
          Load history
        </Button>

        {started && records.length === 0 && <p>No records.</p>}

        {records.map((record) => (
          <article className="billing-plan" key={String(record._id)}>
            <p>
              {String(record._id)}
              {' · '}
              {String(record.status ?? record.metric ?? 'record')}
            </p>

            {typeof record.createdAt === 'string' && (
              <p>{new Date(record.createdAt).toLocaleString()}</p>
            )}
            {typeof record.amountMinor === 'number' && (
              <p>{money(record.amountMinor, String(record.currency))}</p>
            )}
            {typeof record.reference === 'string' && (
              <p>Transfer reference: {record.reference}</p>
            )}
            {typeof record.transactionId === 'string' && (
              <p>Verified transaction: {record.transactionId}</p>
            )}
            {typeof record.method === 'string' && (
              <p>Method: {record.method}</p>
            )}
            {typeof record.quantity === 'number' && (
              <p>Units consumed: {record.quantity}</p>
            )}
            {typeof record.used === 'number' && (
              <p>Assessment drafts used: {record.used}</p>
            )}
            {typeof record.endsAt === 'string' && (
              <p>Period ends: {new Date(record.endsAt).toLocaleString()}</p>
            )}
          </article>
        ))}

        {cursor && (
          <Button disabled={busy} onClick={() => void load(true)}>
            Load older records
          </Button>
        )}
      </div>
    </details>
  );
}

interface AuditView {
  _id: string;
  action: string;
  actorId: string | null;
  createdAt: string;
  details: Record<string, unknown>;
}

export function BillingAdmin() {
  const [allowed, setAllowed] = useState(false);
  const [reviews, setReviews] = useState<BillingReview[]>([]);
  const [events, setEvents] = useState<AuditView[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const controller = new AbortController();

    setLoading(true);
    setError('');

    async function load() {
      try {
        const capabilities = await api<{ reviewer: boolean }>(
          '/billing/capabilities',
          { signal: controller.signal },
        );

        if (controller.signal.aborted) return;

        setAllowed(capabilities.reviewer);

        if (!capabilities.reviewer) {
          setReviews([]);
          setEvents([]);
          return;
        }

        const [queue, audit] = await Promise.all([
          api<{ reviews: BillingReview[] }>('/billing/admin/review', {
            signal: controller.signal,
          }),
          api<{ events: AuditView[] }>('/billing/admin/audit', {
            signal: controller.signal,
          }),
        ]);

        if (!controller.signal.aborted) {
          setReviews(queue.reviews);
          setEvents(audit.events);
        }
      } catch (failure) {
        if (!controller.signal.aborted) {
          setError(errorMessage(failure));
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }

    void load();
    return () => controller.abort();
  }, [tick]);

  async function review(
    event: FormEvent<HTMLFormElement>,
    item: BillingReview,
  ) {
    event.preventDefault();
    if (busy) return;

    const values = new FormData(event.currentTarget);
    const decision = String(values.get('decision'));

    const body = {
      decision,
      reason: String(values.get('reason') ?? ''),
      ...(decision === 'approve'
        ? {
            verifiedReference: String(values.get('reference') ?? ''),
            verifiedAmountMinor: Number(values.get('amount')),
            verifiedCurrency: String(values.get('currency') ?? '')
              .trim()
              .toUpperCase(),
            statementEvidence: String(values.get('evidence') ?? ''),
            receiptSha256: item.proof.sha256,
          }
        : {}),
    };

    setBusy(true);
    setError('');

    try {
      await api(`/billing/admin/proofs/${item.proof._id}/review`, {
        method: 'POST',
        body,
      });
      setTick((value) => value + 1);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  if (!allowed) {
    return error ? <Notice>{error}</Notice> : null;
  }

  return (
    <Card>
      <div className="billing-section">
        <h2>Billing review</h2>
        <p>
          Compare the receipt with an independent simulated bank statement.
          Receipt appearance alone is not payment verification.
        </p>

        {error && <Notice>{error}</Notice>}
        {loading && <p role="status">Loading reviews…</p>}
        {!loading && !error && reviews.length === 0 && (
          <p>No pending receipts.</p>
        )}

        {!loading &&
          reviews.map((item) => (
            <article className="billing-plan" key={item.proof._id}>
              <h3>Payment {item.payment._id}</h3>
              <p>Organization {item.proof.orgId}</p>
              <p>Claimed reference: {item.payment.reference}</p>
              <p>{money(item.invoice.amountMinor, item.invoice.currency)}</p>

              <a href={`/v1/billing/proofs/${item.proof._id}/image`}>
                Download receipt for inspection
              </a>

              <form onSubmit={(event) => void review(event, item)}>
                <label className="field">
                  Decision
                  <select name="decision" disabled={busy}>
                    <option value="reject">Reject</option>
                    <option value="approve">
                      Approve verified transaction
                    </option>
                  </select>
                </label>

                <Field
                  label="Reason / review notes"
                  name="reason"
                  minLength={5}
                  maxLength={500}
                  required
                  disabled={busy}
                />
                <Field
                  label="Reference from statement (approval)"
                  name="reference"
                  disabled={busy}
                />
                <Field
                  label="Amount in minor units from statement (approval)"
                  name="amount"
                  type="number"
                  min={1}
                  step={1}
                  disabled={busy}
                />
                <Field
                  label="Currency from statement (approval)"
                  name="currency"
                  maxLength={3}
                  disabled={busy}
                />
                <Field
                  label="Statement evidence reference (approval)"
                  name="evidence"
                  placeholder="evidence://demo-bank/statement-001"
                  disabled={busy}
                />

                <Button type="submit" disabled={busy}>
                  Record review decision
                </Button>
              </form>
            </article>
          ))}

        <Button
          variant="secondary"
          disabled={busy || loading}
          onClick={() => setTick((value) => value + 1)}
        >
          Refresh reviews
        </Button>

        <details>
          <summary>Latest audit events (up to 200)</summary>
          {events.map((event) => (
            <article className="billing-plan" key={event._id}>
              <p>
                {new Date(event.createdAt).toLocaleString()}
                {' · '}
                {event.action}
                {' · '}
                {event.actorId ?? 'system'}
              </p>
              <pre className="billing-audit">
                {JSON.stringify(event.details, null, 2)}
              </pre>
            </article>
          ))}
        </details>
      </div>
    </Card>
  );
}
