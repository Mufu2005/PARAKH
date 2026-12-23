import { ObjectId, type ClientSession, type Db, type Document } from 'mongodb';
import {
  evidence,
  type Evidence,
  type Finding,
} from '@parakh/contracts/assessment-data';
import { AppError } from '../errors.js';
import { decode, digest } from './codec.js';

export function checkedEvidence(row: Evidence): Evidence {
  const { contentHash, ...body } = row;
  if (digest(body) !== contentHash)
    throw new AppError(
      409,
      'INTEGRITY_ERROR',
      'Evidence integrity check failed.',
    );
  return row;
}
// This also rejects malformed historical imports on read. One indexed lookup
// serves the whole response page; the caller's transaction supplies one snapshot.
export async function verifyPublishedLinks(
  db: Db,
  scope: Document,
  findings: Finding[],
  session: ClientSession,
) {
  const ids = [
    ...new Set(
      findings.flatMap((f) => f.evidence.map((link) => link.evidenceId)),
    ),
  ];
  if (!ids.length) return;
  const hashes = new Map<string, string>();
  const rows = db
    .collection('evidence')
    .find(
      { ...scope, _id: { $in: ids.map((id) => new ObjectId(id)) } },
      { session },
    );
  for await (const row of rows) {
    const e = checkedEvidence(decode(evidence, row));
    hashes.set(e.id, e.contentHash);
  }
  for (const f of findings) {
    if (
      f.evidence.some(
        (link) => hashes.get(link.evidenceId) !== link.evidenceHash,
      )
    )
      throw new AppError(
        409,
        'INTEGRITY_ERROR',
        'Published evidence link failed verification.',
      );
  }
}
