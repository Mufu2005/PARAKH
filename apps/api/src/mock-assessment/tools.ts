import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile, link, unlink, readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { artifactPrefix } from '../assessment-data/store.js';
import type { RunScope } from '@parakh/contracts/assessment-data';

const fixture = z.strictObject({ headingVisible: z.boolean() });
type Fixture = z.infer<typeof fixture>;
const metadata = { id: 'fixture-heading', version: '1' } as const;
export interface ToolAdapter {
  metadata: typeof metadata;
  capabilities: readonly ['fixture:read'];
  validateInput(value: unknown): void;
  prepare(): Fixture;
  execute(input: Fixture, signal: AbortSignal): Promise<string>;
  parse(raw: string): Fixture;
  normalizeEvidence(input: Fixture): {
    kind: 'assertion';
    ruleId: string;
    expected: boolean;
    actual: boolean;
  };
  cleanup(input: Fixture): void;
}
export const mockAdapter: ToolAdapter = {
  metadata,
  capabilities: ['fixture:read'],
  validateInput(value) {
    z.strictObject({}).parse(value);
  },
  prepare() {
    return { headingVisible: false };
  },
  async execute(input, signal) {
    await delay(300, undefined, { signal });
    return JSON.stringify(input);
  },
  parse(raw) {
    return fixture.parse(JSON.parse(raw));
  },
  normalizeEvidence(input) {
    return {
      kind: 'assertion',
      ruleId: 'fixture.heading-visible',
      expected: true,
      actual: input.headingVisible,
    };
  },
  cleanup() {
    /* The built-in fixture owns no external resources. */
  },
};
export class ToolRegistry {
  get(id: string) {
    if (id !== metadata.id) throw new Error('Unknown fixture tool');
    return mockAdapter;
  }
}
export class ToolRunner {
  constructor(private registry = new ToolRegistry()) {}
  async run(signal: AbortSignal) {
    const tool = this.registry.get('fixture-heading');
    tool.validateInput({});
    const fixture = tool.prepare();
    try {
      signal.throwIfAborted();
      const raw = await tool.execute(fixture, signal);
      signal.throwIfAborted();
      return { raw, observation: tool.normalizeEvidence(tool.parse(raw)) };
    } finally {
      tool.cleanup(fixture);
    }
  }
}
export class ArtifactService {
  constructor(private root: string) {}
  async store(scope: RunScope, raw: string | Uint8Array) {
    const bytes = Buffer.from(raw);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const dest = resolve(this.root, artifactPrefix(scope), sha256);
    await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
    const tmp = dest + '.' + randomUUID();
    await writeFile(tmp, bytes, { flag: 'wx', mode: 0o600 });
    try {
      try {
        await link(tmp, dest);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
      if (!(await readFile(dest)).equals(bytes))
        throw new Error('Artifact integrity failure');
    } finally {
      await unlink(tmp);
    }
    return { sha256, sizeBytes: bytes.length };
  }
}
