import { randomBytes } from 'node:crypto';
import { access, appendFile, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Locate PROJECT from PROJECT/scripts/setup-billing.mjs.
const root = fileURLToPath(new URL('../', import.meta.url));

const envPath = resolve(root, '.env');
const ignorePath = resolve(root, '.gitignore');

async function readOptionalFile(path) {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return '';
    }

    throw error;
  }
}

function containsEnvironmentKey(contents, key) {
  // Recognize KEY=value and export KEY=value.
  const pattern = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`, 'm');

  return pattern.test(contents);
}

async function setupBilling() {
  // Require the existing project environment file.
  // Do not silently create a replacement without Atlas settings.
  try {
    await access(envPath);
  } catch {
    throw new Error(
      'Root .env was not found. Keep your existing working ' +
        '.env inside PROJECT before running this script.',
    );
  }

  // Add ignore rules before writing any new secret.
  const ignoreContents = await readOptionalFile(ignorePath);
  const ignoreMarker = '# PARAKH private billing files';

  if (!ignoreContents.includes(ignoreMarker)) {
    await appendFile(
      ignorePath,
      ['', ignoreMarker, '.env', '.private/', ''].join('\n'),
      'utf8',
    );
  }

  const envContents = await readFile(envPath, 'utf8');
  const additions = [];

  // Generate a fresh cryptographically random development key.
  // It is saved locally and never printed to the terminal.
  if (!containsEnvironmentKey(envContents, 'BILLING_SANDBOX_SECRET')) {
    const secret = randomBytes(32).toString('hex');

    additions.push(`BILLING_SANDBOX_SECRET=${secret}`);
  }

  // We will configure an independent reviewer account later.
  if (!containsEnvironmentKey(envContents, 'BILLING_REVIEWER_IDS')) {
    additions.push('BILLING_REVIEWER_IDS=');
  }

  if (!containsEnvironmentKey(envContents, 'BILLING_RECEIPT_DIR')) {
    additions.push('BILLING_RECEIPT_DIR=.private/billing-receipts');
  }

  if (additions.length > 0) {
    await appendFile(
      envPath,
      ['', '# PARAKH FYP sandbox billing', ...additions, ''].join('\n'),
      'utf8',
    );

    console.log('Missing billing settings were added to your root .env.');
  } else {
    console.log(
      'Billing settings already exist. Existing values were preserved.',
    );
  }

  console.log('Private billing ignore rules are configured.');

  console.log('No signing key or Atlas credentials were printed.');
}

setupBilling().catch((error) => {
  console.error(
    error instanceof Error ? error.message : 'Billing setup failed.',
  );

  process.exitCode = 1;
});
