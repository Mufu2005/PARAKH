import { resolve, relative, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ConfigurationError } from './config.js';

export interface BillingConfig {
  secret: string;
  reviewerIds: string[];
  receiptDir: string;
}

export function readBillingConfig(
  env: NodeJS.ProcessEnv,
): BillingConfig {
  // This billing implementation is restricted to FYP development.
  if (env.NODE_ENV === 'production') {
    throw new ConfigurationError(
      'FYP billing supports development/sandbox only.',
    );
  }

  // The signing key will be generated locally during setup.
  // Never expose it through a frontend VITE_ environment variable.
  const secret = env.BILLING_SANDBOX_SECRET ?? '';

  if (!/^[a-f\d]{64,}$/i.test(secret)) {
    throw new ConfigurationError(
      'BILLING_SANDBOX_SECRET must be locally generated hex ' +
        '(at least 32 random bytes).',
    );
  }

  // Reviewers are explicitly configured platform users.
  // Organization admin status does not automatically grant this role.
  const reviewerIds = (env.BILLING_REVIEWER_IDS ?? '')
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);

  if (
    reviewerIds.some(
      (value) => !/^[a-f\d]{24}$/.test(value),
    )
  ) {
    throw new ConfigurationError(
      'BILLING_REVIEWER_IDS must contain comma-separated user IDs.',
    );
  }

  // Resolve the project root from either src/ or dist/.
  const root = fileURLToPath(
    new URL('../../../', import.meta.url),
  );

  const receiptDir = resolve(
    root,
    env.BILLING_RECEIPT_DIR ?? '.private/billing-receipts',
  );

  // Require receipt storage beneath the project's private directory.
  // Reject paths that escape it or point at the directory itself.
  const privateRelative = relative(
    resolve(root, '.private'),
    receiptDir,
  );

  if (
    !privateRelative ||
    privateRelative === '..' ||
    privateRelative.startsWith('..' + sep) ||
    isAbsolute(privateRelative)
  ) {
    throw new ConfigurationError(
      'BILLING_RECEIPT_DIR must be a directory beneath ' +
        'the project .private folder.',
    );
  }

  return {
    secret,
    reviewerIds,
    receiptDir,
  };
}