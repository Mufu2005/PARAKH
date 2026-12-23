import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';

import {
  loadReceipt,
  MAX_RECEIPT_BYTES,
  removeReceipt,
  storeReceipt,
} from '../src/billing-storage.js';
import { digest } from '../src/billing-provider.js';

// Always remove temporary test files, even if a test fails.
async function withStorage(
  run: (directory: string) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'parakh-receipt-test-'));

  try {
    await run(directory);
  } finally {
    await rm(directory, {
      recursive: true,
      force: true,
    });
  }
}

async function makeImage(format: 'png' | 'jpeg'): Promise<Buffer> {
  return sharp({
    create: {
      width: 20,
      height: 20,
      channels: 3,
      background: 'white',
    },
  })
    .toFormat(format)
    .toBuffer();
}

for (const format of ['png', 'jpeg'] as const) {
  test(`stores a valid ${format} receipt as a normalized PNG`, async () => {
    await withStorage(async (directory) => {
      const input = await makeImage(format);

      const stored = await storeReceipt(directory, input, `image/${format}`);

      assert.match(stored.storageKey, /^[a-f\d]{48}\.png$/);

      assert.equal(stored.mime, 'image/png');

      const output = await loadReceipt(directory, stored.storageKey);

      const metadata = await sharp(output).metadata();

      assert.equal(metadata.format, 'png');
      assert.equal(stored.bytes, output.length);
      assert.equal(stored.sha256, digest(output));

      await removeReceipt(directory, stored.storageKey);

      await assert.rejects(loadReceipt(directory, stored.storageKey), {
        code: 'ENOENT',
      });
    });
  });
}

test('rejects empty and oversized uploads', async () => {
  await withStorage(async (directory) => {
    await assert.rejects(
      storeReceipt(directory, Buffer.alloc(0), 'image/png'),
      { code: 'RECEIPT_SIZE' },
    );

    await assert.rejects(
      storeReceipt(directory, Buffer.alloc(MAX_RECEIPT_BYTES + 1), 'image/png'),
      { code: 'RECEIPT_SIZE' },
    );
  });
});

test('rejects spoofed types, mismatched types and corrupt images', async () => {
  await withStorage(async (directory) => {
    // HTML must not become an accepted image just because
    // the request declares image/png.
    await assert.rejects(
      storeReceipt(
        directory,
        Buffer.from('<script>alert(1)</script>'),
        'image/png',
      ),
      { code: 'RECEIPT_TYPE' },
    );

    const png = await makeImage('png');

    // A PNG declared as JPEG is also rejected.
    await assert.rejects(storeReceipt(directory, png, 'image/jpeg'), {
      code: 'RECEIPT_TYPE',
    });

    // Correct-looking header bytes are insufficient:
    // the complete image must decode successfully.
    const corruptJpeg = Buffer.from([255, 216, 255, 0]);

    await assert.rejects(storeReceipt(directory, corruptJpeg, 'image/jpeg'), {
      code: 'RECEIPT_TYPE',
    });
  });
});

test('rejects arbitrary paths and filenames', async () => {
  await withStorage(async (directory) => {
    const invalidKeys = [
      '../outside.png',
      'receipt.png',
      '/absolute/path.png',
      '..\\outside.png',
    ];

    for (const key of invalidKeys) {
      await assert.rejects(
        loadReceipt(directory, key),
        /Invalid private storage key/,
      );

      await assert.rejects(
        removeReceipt(directory, key),
        /Invalid private storage key/,
      );
    }
  });
});
