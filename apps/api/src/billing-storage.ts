import { mkdir, writeFile, readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import sharp from 'sharp';

import { AppError } from './errors.js';
import { digest } from './billing-provider.js';

// Limit both uploaded and processed images to 5 MiB.
export const MAX_RECEIPT_BYTES = 5 * 1024 * 1024;

export async function storeReceipt(root: string, input: Buffer, mime: string) {
  if (
    !Buffer.isBuffer(input) ||
    input.length === 0 ||
    input.length > MAX_RECEIPT_BYTES
  ) {
    throw new AppError(
      413,
      'RECEIPT_SIZE',
      'Receipt must be between 1 byte and 5 MiB.',
    );
  }

  // Check file signatures, not just the browser's MIME label.
  const isPng = input
    .subarray(0, 8)
    .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));

  const isJpeg = input[0] === 255 && input[1] === 216 && input[2] === 255;

  const matchesDeclaredType =
    (mime === 'image/png' && isPng) || (mime === 'image/jpeg' && isJpeg);

  if (!matchesDeclaredType) {
    throw new AppError(
      415,
      'RECEIPT_TYPE',
      'Upload a genuine JPG or PNG image.',
    );
  }

  let clean: Buffer;

  try {
    // Bound the decoded pixel count as well as upload size.
    const image = sharp(input, {
      limitInputPixels: 25000000,
      failOn: 'warning',
      animated: false,
    });

    const metadata = await image.metadata();

    if ((metadata.pages ?? 1) !== 1) {
      throw new Error('Animated or multipage receipts are not supported.');
    }

    // Decode and rewrite the image rather than storing raw input.
    // Sharp strips input metadata by default.
    clean = await image
      .rotate()
      .resize({
        width: 2400,
        height: 2400,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .png()
      .toBuffer();
  } catch {
    throw new AppError(
      415,
      'RECEIPT_TYPE',
      'The receipt image could not be decoded safely.',
    );
  }

  if (clean.length > MAX_RECEIPT_BYTES) {
    throw new AppError(413, 'RECEIPT_SIZE', 'Processed receipt exceeds 5 MiB.');
  }

  // The billing configuration restricts this location
  // to a subdirectory of PROJECT/.private.
  await mkdir(root, {
    recursive: true,
    mode: 0o700,
  });

  // Never use a filename supplied by the browser.
  const storageKey = randomBytes(24).toString('hex') + '.png';

  await writeFile(join(root, storageKey), clean, {
    flag: 'wx',
    mode: 0o600,
  });

  // Store these details in MongoDB later.
  // Do not expose storageKey through public API responses.
  return {
    storageKey,
    sha256: digest(clean),
    bytes: clean.length,
    mime: 'image/png' as const,
  };
}

// Only accept filenames created by storeReceipt.
// Reject directory traversal and arbitrary filesystem paths.
function privateReceiptPath(root: string, key: string): string {
  if (!/^[a-f\d]{48}\.png$/.test(key)) {
    throw new Error('Invalid private storage key');
  }

  return join(root, key);
}

// The future download route must authorize the caller
// before invoking this internal storage function.
export async function loadReceipt(root: string, key: string): Promise<Buffer> {
  return readFile(privateReceiptPath(root, key));
}

// Used to clean up files when a proof submission fails.
// This is not a public receipt-deletion endpoint.
export async function removeReceipt(root: string, key: string): Promise<void> {
  await unlink(privateReceiptPath(root, key));
}
