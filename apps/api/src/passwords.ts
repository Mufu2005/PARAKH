import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

// Fixed settings for the scrypt-v1 format.
// Changing these later requires a new format version.
const options = {
  N: 131072,
  r: 8,
  p: 1,
  maxmem: 256 * 1024 * 1024,
};

// Password hashing deliberately uses significant memory.
// Limit each API process to two simultaneous operations.
let active = 0;

export class PasswordBusyError extends Error {
  constructor() {
    super('Authentication is busy. Please try again.');
    this.name = 'PasswordBusyError';
  }
}

// Run hashing asynchronously so it does not block the event loop.
async function derive(password: string, salt: string): Promise<Buffer> {
  if (active >= 2) {
    throw new PasswordBusyError();
  }

  active++;

  try {
    return await new Promise<Buffer>((resolve, reject) => {
      scrypt(password, salt, 64, options, (error, key) => {
        if (error) {
          reject(error);
        } else {
          resolve(key);
        }
      });
    });
  } finally {
    // Release capacity even if hashing fails.
    active--;
  }
}

// Used during registration.
// Never trim a password: spaces are part of what the user entered.
export async function hashPassword(password: string): Promise<string> {
  if (
    typeof password !== 'string' ||
    password.length < 15 ||
    password.length > 128
  ) {
    throw new RangeError('Password must contain 15 to 128 characters.');
  }

  const salt = randomBytes(16).toString('hex');
  const key = await derive(password, salt);

  // Only this versioned value will be stored in MongoDB.
  return `scrypt-v1$${salt}$${key.toString('hex')}`;
}

// Used during login.
// Invalid credentials return false; operational failures still throw.
export async function verifyPassword(
  password: string,
  encoded: string,
): Promise<boolean> {
  if (
    typeof password !== 'string' ||
    password.length === 0 ||
    password.length > 128
  ) {
    return false;
  }

  // Reject malformed hashes, unsupported versions and extra fields.
  if (
    typeof encoded !== 'string' ||
    !/^scrypt-v1\$[a-f0-9]{32}\$[a-f0-9]{128}$/.test(encoded)
  ) {
    return false;
  }

  const [, salt, hash] = encoded.split('$');

  if (!salt || !hash) {
    return false;
  }

  const actual = await derive(password, salt);
  const expected = Buffer.from(hash, 'hex');

  // Compare equal-length buffers without a character-by-character
  // early return that would disclose matching prefixes.
  return timingSafeEqual(actual, expected);
}

// Login will perform password work even when an email does not exist.
// This is a testable dummy value, not a real user's credential.
export const DUMMY_PASSWORD_HASH = `scrypt-v1$${'0'.repeat(32)}$${'0'.repeat(128)}`;
