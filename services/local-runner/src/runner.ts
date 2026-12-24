import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import {
  capabilities,
  permitted,
  request,
  target,
  type Target,
  type RunnerRequest,
} from './policy.js';
import { readTarget } from './network.js';
import {
  PlaywrightAdapter,
  playwrightRequest,
  type PlaywrightRequest,
} from './playwright-adapter.js';
import { LighthouseAdapter } from './lighthouse-adapter.js';
import { AxeAdapter } from './axe-adapter.js';
import { SeoCrawler } from './seo-crawler.js';

const record = z.strictObject({
  organizationId: z.string().regex(/^[a-f0-9]{24}$/i),
  runnerId: z.string().uuid(),
  tokenHash: z.string().regex(/^[a-f0-9]{64}$/),
  targets: z.array(target),
});
type Record = z.infer<typeof record>;
const hash = (value: string) =>
  createHash('sha256').update(value).digest('hex');
const equal = (a: string, b: string) => {
  const x = Buffer.from(a, 'hex'),
    y = Buffer.from(b, 'hex');
  return x.length === y.length && timingSafeEqual(x, y);
};

export class LocalRunner {
  private pairingCode = randomBytes(24).toString('hex');
  private pairingExpires = Date.now() + 10 * 60_000;
  private state: Record | null = null;
  private inFlight = 0;
  private budget = new Map<string, { count: number; pages: Set<string> }>();

  constructor(
    private statePath: string,
    private credentials: (ref: string) => Promise<string> = async () => {
      throw new Error('Credential provider unavailable');
    },
    private verifyPairing?: (ticket: string, code: string) => Promise<string>,
  ) {}

  async load() {
    try {
      this.state = record.parse(
        JSON.parse(await readFile(this.statePath, 'utf8')),
      );
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }

  // Display only in the runner's local terminal during initial setup.
  get setupCode() {
    return this.state ? null : this.pairingCode;
  }

  async pair(input: unknown) {
    const body = z
      .strictObject({
        organizationId: z.string().regex(/^[a-f0-9]{24}$/i),
        code: z.string(),
        ticket: z.string().optional(),
      })
      .parse(input);
    if (
      this.state ||
      Date.now() > this.pairingExpires ||
      !equal(hash(body.code), hash(this.pairingCode))
    )
      throw new Error('Pairing denied');
    if (this.verifyPairing) {
      if (
        !body.ticket ||
        (await this.verifyPairing(body.ticket, body.code)) !==
          body.organizationId.toLowerCase()
      )
        throw new Error('Organization pairing denied');
    }
    const token = randomBytes(32).toString('hex');
    this.state = {
      organizationId: body.organizationId.toLowerCase(),
      runnerId: crypto.randomUUID(),
      tokenHash: hash(token),
      targets: [],
    };
    await this.persist();
    this.pairingCode = '';
    return {
      organizationId: this.state.organizationId,
      runnerId: this.state.runnerId,
      token,
    };
  }

  authenticate(token: string) {
    if (
      !this.state ||
      !/^[a-f0-9]{64}$/.test(token) ||
      !equal(hash(token), this.state.tokenHash)
    )
      throw new Error('Runner authentication denied');
  }

  profile() {
    if (!this.state) throw new Error('Runner is unpaired');
    return {
      organizationId: this.state.organizationId,
      runnerId: this.state.runnerId,
      targets: this.state.targets.map((t) => ({
        id: t.id,
        environment: t.environment,
        network: t.network,
        scheme: t.scheme,
        host: t.host,
        includeSubdomains: t.includeSubdomains,
        ports: t.ports,
        pathPrefixes: t.pathPrefixes,
        excludedPaths: t.excludedPaths,
        credentialRefs: t.credentialRefs,
        allowWriteTests: t.allowWriteTests,
        capabilities: capabilities(t),
      })),
    };
  }

  async register(raw: unknown) {
    if (!this.state) throw new Error('Runner is unpaired');
    const t = target.parse(raw);
    if (this.state.targets.some((old) => old.id === t.id))
      throw new Error('Target ID already registered');
    this.state.targets.push(t);
    try {
      await this.persist();
    } catch (e) {
      this.state.targets.pop();
      throw e;
    }
    return capabilities(t);
  }

  async syncTarget(raw: unknown) {
    if (!this.state) throw new Error('Runner is unpaired');
    const t = target.parse(raw);
    const old = this.state.targets;
    this.state.targets = [...old.filter((item) => item.id !== t.id), t];
    try {
      await this.persist();
    } catch (e) {
      this.state.targets = old;
      throw e;
    }
    return capabilities(t);
  }

  async execute(raw: unknown, signal?: AbortSignal) {
    if (!this.state) throw new Error('Runner is unpaired');
    const browserCommand =
      typeof raw === 'object' &&
      raw !== null &&
      'command' in raw &&
      ['ui.discover', 'ui.test'].includes(String(raw.command));
    if (browserCommand)
      return this.executeBrowser(playwrightRequest.parse(raw), signal);
    const input = request.parse(raw);
    const t = this.state.targets.find((item) => item.id === input.targetId);
    if (!t) throw new Error('Unknown target');
    const url = permitted(t, input as RunnerRequest);
    if (this.inFlight >= 2) throw new Error('Runner concurrency limit reached');
    this.inFlight++;
    try {
      if (input.command === 'seo.crawl') {
        this.charge(t, url);
        return new SeoCrawler().run(t, input, signal);
      }
      if (
        input.command === 'audit.lighthouse' ||
        input.command === 'audit.axe'
      ) {
        this.charge(t, url);
        return input.command === 'audit.lighthouse'
          ? new LighthouseAdapter().run(t, input, signal)
          : new AxeAdapter().run(t, input, signal);
      }
      const bearer = input.credentialRef
        ? await this.credentials(input.credentialRef)
        : undefined;
      if (bearer && (/[\r\n]/.test(bearer) || bearer.length > 4096))
        throw new Error('Invalid credential');
      if (input.command === 'crawl.static')
        return this.crawl(t, input, url, bearer, signal);
      this.charge(t, url);
      const response = await readTarget(
        url,
        t,
        input.command === 'http.head' ? 'HEAD' : 'GET',
        signal,
        bearer,
      );
      const { body, status, headers, durationMs } = response;
      const title =
        /<title[^>]*>([^<]*)<\/title>/i.exec(body)?.[1]?.trim() ?? null;
      const summary: object =
        input.command === 'ui.static'
          ? { title }
          : input.command === 'seo.static'
            ? {
                title,
                description:
                  /<meta\s+name=["']description["']\s+content=["']([^"']*)/i.exec(
                    body,
                  )?.[1] ?? null,
              }
            : input.command === 'accessibility.static'
              ? {
                  imagesMissingAlt: (
                    body.match(/<img\b(?![^>]*\balt=)[^>]*>/gi) ?? []
                  ).length,
                }
              : input.command === 'performance.response'
                ? {
                    responseDurationMs: durationMs,
                    contentLength: Buffer.byteLength(body),
                  }
                : input.command === 'security.headers'
                  ? {
                      contentSecurityPolicy:
                        headers['content-security-policy'] ?? null,
                      strictTransportSecurity:
                        headers['strict-transport-security'] ?? null,
                    }
                  : input.command === 'api.get'
                    ? { body: body.slice(0, 65536) }
                    : {};
      const observation = bearer
        ? (JSON.parse(
            JSON.stringify(summary).replaceAll(bearer, '[redacted]'),
          ) as object)
        : summary;
      return {
        targetId: t.id,
        command: input.command,
        url: url.href,
        status,
        durationMs,
        observation,
      };
    } finally {
      this.inFlight--;
    }
  }

  private async executeBrowser(input: PlaywrightRequest, signal?: AbortSignal) {
    if (!this.state) throw new Error('Runner is unpaired');
    const t = this.state.targets.find((item) => item.id === input.targetId);
    if (!t) throw new Error('Unknown target');
    const url = permitted(t, input as RunnerRequest);
    if (this.inFlight >= 2) throw new Error('Runner concurrency limit reached');
    this.inFlight++;
    try {
      this.charge(t, url);
      return await new PlaywrightAdapter().run(t, input, signal);
    } finally {
      this.inFlight--;
    }
  }

  private charge(t: Target, url: URL) {
    const key = t.id + '/' + Math.floor(Date.now() / 60_000);
    const used = this.budget.get(key) ?? { count: 0, pages: new Set<string>() };
    if (
      used.count >= t.maxRequests ||
      (!used.pages.has(url.href) && used.pages.size >= t.maxPages)
    )
      throw new Error('Target crawl limit reached');
    if (this.budget.size > 100)
      for (const oldKey of this.budget.keys())
        if (!oldKey.endsWith('/' + Math.floor(Date.now() / 60_000)))
          this.budget.delete(oldKey);
    used.count++;
    used.pages.add(url.href);
    this.budget.set(key, used);
  }

  private async crawl(
    t: Target,
    input: RunnerRequest,
    start: URL,
    bearer?: string,
    signal?: AbortSignal,
  ) {
    const pending = [{ url: start, depth: 0 }];
    const visited = new Set<string>();
    const pages: { url: string; status: number; title: string | null }[] = [];
    while (pending.length && pages.length < t.maxPages) {
      const next = pending.shift()!;
      if (visited.has(next.url.href)) continue;
      visited.add(next.url.href);
      this.charge(t, next.url);
      const response = await readTarget(next.url, t, 'GET', signal, bearer);
      const title =
        /<title[^>]*>([^<]*)<\/title>/i.exec(response.body)?.[1]?.trim() ??
        null;
      pages.push({ url: next.url.href, status: response.status, title });
      if (next.depth >= t.maxDepth) continue;
      for (const match of response.body.matchAll(
        /<a\s+[^>]*href=["']([^"']+)["']/gi,
      )) {
        try {
          const link = new URL(match[1]!, next.url);
          permitted(t, { ...input, url: link.href });
          if (
            !visited.has(link.href) &&
            !pending.some((p) => p.url.href === link.href)
          )
            pending.push({ url: link, depth: next.depth + 1 });
        } catch {
          /* Links outside approved scope are ignored. */
        }
      }
    }
    const observation = bearer
      ? (JSON.parse(
          JSON.stringify({ pages }).replaceAll(bearer, '[redacted]'),
        ) as { pages: typeof pages })
      : { pages };
    return {
      targetId: t.id,
      command: input.command,
      url: start.href,
      observation,
    };
  }

  private async persist() {
    if (!this.state) return;
    await mkdir(dirname(this.statePath), { recursive: true, mode: 0o700 });
    const tmp = this.statePath + '.' + process.pid + '.tmp';
    await writeFile(tmp, JSON.stringify(this.state), {
      mode: 0o600,
      flag: 'wx',
    });
    try {
      await rename(tmp, this.statePath);
    } finally {
      await import('node:fs/promises').then((fs) =>
        fs.rm(tmp, { force: true }),
      );
    }
  }
}

// This client checks the profile before a worker requests execution.
export async function workerCommand(
  base: string,
  token: string,
  input: RunnerRequest | import('./playwright-adapter.js').PlaywrightRequest,
) {
  const control = new URL(base);
  if (
    control.protocol !== 'http:' ||
    !['127.0.0.1', '[::1]', 'localhost'].includes(control.hostname) ||
    control.username ||
    control.password
  )
    throw new Error('Worker control endpoint must be local');
  const headers = {
    Authorization: 'Bearer ' + token,
    'Content-Type': 'application/json',
  };
  const profileResponse = await fetch(base + '/profile', { headers });
  if (!profileResponse.ok) throw new Error('Runner profile unavailable');
  const profile = (await profileResponse.json()) as ReturnType<
    LocalRunner['profile']
  >;
  const entry = profile.targets.find((t) => t.id === input.targetId);
  if (
    !entry ||
    !Object.values(entry.capabilities).flat().includes(input.command)
  )
    throw new Error('Worker capability check failed');
  const result = await fetch(base + '/execute', {
    method: 'POST',
    headers,
    body: JSON.stringify(input),
  });
  if (!result.ok) throw new Error('Runner execution denied: ' + result.status);
  return result.json();
}
