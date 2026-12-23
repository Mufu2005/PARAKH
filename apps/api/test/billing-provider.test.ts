import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';

import {
  SandboxProvider,
  type ProviderEvent,
} from '../src/billing-provider.js';
import { AppError } from '../src/errors.js';

// A fixed clock makes these tests repeatable.
// This is a test timestamp, not a live payment.
const timestamp = '1700000000';
const now = Number(timestamp) * 1000;

function fixture() {
  // Generate a temporary signing key for each test.
  // No .env values or production credentials are used.
  const provider = new SandboxProvider(
    randomBytes(32).toString('hex'),
  );

  const event: ProviderEvent = {
    eventId: 'evt_' + 'a'.repeat(32),
    transactionId: 'sim_' + 'b'.repeat(32),
    paymentId: 'c'.repeat(24),
    invoiceId: 'd'.repeat(24),
    amountMinor: 1000,
    currency: 'PKR',
    status: 'succeeded',
    environment: 'sandbox',
  };

  const raw = Buffer.from(JSON.stringify(event));

  return {
    provider,
    event,
    raw,
    signature: provider.sign(raw, timestamp),
  };
}

function hasErrorCode(code: string) {
  return (error: unknown): boolean =>
    error instanceof AppError && error.code === code;
}

test('accepts a correctly signed sandbox event', () => {
  const {
    provider,
    event,
    raw,
    signature,
  } = fixture();

  const verified = provider.verifyWebhook(
    raw,
    timestamp,
    signature,
    now,
  );

  assert.deepEqual(verified, event);
});

test('rejects modified raw request bytes', () => {
  const {
    provider,
    raw,
    signature,
  } = fixture();

  // Even adding whitespace changes the signed bytes.
  const modified = Buffer.concat([
    raw,
    Buffer.from(' '),
  ]);

  assert.throws(
    () =>
      provider.verifyWebhook(
        modified,
        timestamp,
        signature,
        now,
      ),
    hasErrorCode('INVALID_WEBHOOK'),
  );
});

test('rejects stale and future timestamps', () => {
  const {
    provider,
    raw,
    signature,
  } = fixture();

  for (const offset of [-301000, 301000]) {
    assert.throws(
      () =>
        provider.verifyWebhook(
          raw,
          timestamp,
          signature,
          now + offset,
        ),
      hasErrorCode('INVALID_WEBHOOK'),
    );
  }
});

test('rejects missing, malformed and incorrect signatures', () => {
  const { provider, raw } = fixture();

  const signatures = [
    undefined,
    'invalid-signature',
    '0'.repeat(64),
  ];

  for (const signature of signatures) {
    assert.throws(
      () =>
        provider.verifyWebhook(
          raw,
          timestamp,
          signature,
          now,
        ),
      hasErrorCode('INVALID_WEBHOOK'),
    );
  }
});

test('rejects signed events containing invalid fields', () => {
  const { provider, event } = fixture();

  const invalidEvents = [
    { ...event, amountMinor: -1 },
    { ...event, amountMinor: 10.5 },
    { ...event, environment: 'production' },
    { ...event, status: 'pending' },
    { ...event, currency: 'pkr' },
    { ...event, role: 'admin' },
  ];

  for (const invalidEvent of invalidEvents) {
    const raw = Buffer.from(
      JSON.stringify(invalidEvent),
    );

    const signature = provider.sign(raw, timestamp);

    assert.throws(
      () =>
        provider.verifyWebhook(
          raw,
          timestamp,
          signature,
          now,
        ),
      hasErrorCode('INVALID_EVENT'),
    );
  }
});

test('rejects signed content that is not valid JSON', () => {
  const { provider } = fixture();

  const raw = Buffer.from('not valid JSON');
  const signature = provider.sign(raw, timestamp);

  assert.throws(
    () =>
      provider.verifyWebhook(
        raw,
        timestamp,
        signature,
        now,
      ),
    hasErrorCode('INVALID_EVENT'),
  );
});

test('checkout creation does not report payment success', () => {
  const { provider, event } = fixture();

  const checkout = provider.createCheckout(
    event.paymentId,
  );

  assert.deepEqual(checkout, {
    provider: 'sandbox',
    paymentId: event.paymentId,
    simulationOnly: true,
  });

  assert.equal('status' in checkout, false);
  assert.equal('paid' in checkout, false);
});