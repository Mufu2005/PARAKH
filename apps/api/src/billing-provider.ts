import {
  createHash,
  createHmac,
  timingSafeEqual,
} from 'node:crypto';
import { z } from 'zod';

import { AppError } from './errors.js';

// Only these fields are accepted from the sandbox provider.
// Unexpected fields are rejected.
const eventSchema = z
  .object({
    eventId: z.string().regex(/^evt_[a-f\d]{32}$/),
    transactionId: z.string().regex(/^sim_[a-f\d]{32}$/),
    paymentId: z.string().regex(/^[a-f\d]{24}$/),
    invoiceId: z.string().regex(/^[a-f\d]{24}$/),
    amountMinor: z.number().int().positive().max(100000000),
    currency: z.string().regex(/^[A-Z]{3}$/),
    status: z.literal('succeeded'),
    environment: z.literal('sandbox'),
  })
  .strict();

export type ProviderEvent = z.infer<typeof eventSchema>;

// Billing services use this interface instead of depending
// directly on a particular provider's implementation.
export interface PaymentProvider {
  readonly name: 'sandbox';

  createCheckout(paymentId: string): {
    provider: 'sandbox';
    paymentId: string;
    simulationOnly: true;
  };

  verifyWebhook(
    raw: Buffer,
    timestamp: string | undefined,
    signature: string | undefined,
    now?: number,
  ): ProviderEvent;
}

// Used later for request fingerprints and event hashes.
// Hashing alone does not authenticate a payment.
export function digest(raw: Buffer | string): string {
  return createHash('sha256')
    .update(raw)
    .digest('hex');
}

export class SandboxProvider implements PaymentProvider {
  readonly name = 'sandbox' as const;

  constructor(private readonly secret: string) {}

  // Creating checkout information does not mark a payment as paid.
  createCheckout(paymentId: string) {
    return {
      provider: this.name,
      paymentId,
      simulationOnly: true as const,
    };
  }

  // Used only by the server-side sandbox simulator and tests.
  // Never send the signing secret to the frontend.
  sign(raw: Buffer, timestamp: string): string {
    return createHmac('sha256', this.secret)
      .update(timestamp)
      .update('.')
      .update(raw)
      .digest('hex');
  }

  verifyWebhook(
    raw: Buffer,
    timestamp: string | undefined,
    signature: string | undefined,
    now = Date.now(),
  ): ProviderEvent {
    // Accept only correctly formatted timestamps and signatures.
    // Reject events more than five minutes in the past or future.
    if (
      !timestamp ||
      !/^\d{10}$/.test(timestamp) ||
      Math.abs(now / 1000 - Number(timestamp)) > 300 ||
      !signature ||
      !/^[a-f\d]{64}$/.test(signature)
    ) {
      throw new AppError(
        401,
        'INVALID_WEBHOOK',
        'Webhook signature or timestamp is invalid.',
      );
    }

    const expectedSignature = Buffer.from(
      this.sign(raw, timestamp),
      'hex',
    );

    const suppliedSignature = Buffer.from(
      signature,
      'hex',
    );

    // Both buffers have the same validated length.
    // Compare without ordinary string equality.
    if (
      !timingSafeEqual(
        expectedSignature,
        suppliedSignature,
      )
    ) {
      throw new AppError(
        401,
        'INVALID_WEBHOOK',
        'Webhook signature or timestamp is invalid.',
      );
    }

    // Parse JSON only after checking its exact original bytes.
    try {
      const payload: unknown = JSON.parse(
        raw.toString('utf8'),
      );

      return eventSchema.parse(payload);
    } catch {
      throw new AppError(
        400,
        'INVALID_EVENT',
        'Invalid sandbox payment event.',
      );
    }
  }
}