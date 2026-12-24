import axe from 'axe-core';
import { PlaywrightAdapter } from './playwright-adapter.js';
import { parseAxe } from './audit-parsers.js';
import { permitted, type Target, type RunnerRequest } from './policy.js';

export class AxeAdapter {
  readonly metadata = { id: 'parakh.axe', version: '1' } as const;
  readonly capabilities = ['audit.axe'] as const;

  async run(t: Target, input: RunnerRequest, signal?: AbortSignal) {
    const start = permitted(t, input);
    if (input.command !== 'audit.axe' || input.credentialRef)
      throw new Error('axe accepts only an approved URL without credentials');
    // Reuse the browser's pinned DNS and isolated context; enforce the same
    // URL and passive method rules on every browser-initiated request.
    const browserAdapter = new PlaywrightAdapter();
    const prepared = await browserAdapter.prepare(t, input as never, signal);
    try {
      const { context } = prepared;
      let requests = 0;
      await context.routeWebSocket('**/*', ws => ws.close());
      await context.route('**/*', async route => {
        try {
          const req = route.request(), url = new URL(req.url());
          if (!['GET', 'HEAD'].includes(req.method()) ||
              url.origin !== start.origin || ++requests > t.maxRequests) throw new Error('Audit request denied');
          permitted(t, { targetId: t.id, command: input.command, url: url.href });
          signal?.throwIfAborted();
          await route.continue();
        } catch { await route.abort('blockedbyclient').catch(() => {}); }
      });
      const running = prepared.browser;
      signal?.addEventListener('abort', () => { void running.close(); }, { once: true });
      const page = await context.newPage();
      await page.goto(start.href, { waitUntil: 'domcontentloaded', timeout: t.timeoutMs });
      signal?.throwIfAborted();
      await page.addScriptTag({ content: axe.source });
      // This fixed callback invokes the installed axe engine; no user or AI
      // supplied JavaScript is evaluated in the audited application.
      const raw: unknown = await page.evaluate(async () => {
        const engine = (window as Window & { axe?: { run: (root: Document) => Promise<unknown> } }).axe;
        if (!engine) throw new Error('axe engine unavailable');
        return engine.run(document);
      });
      signal?.throwIfAborted();
      const json = JSON.stringify(raw);
      if (Buffer.byteLength(json) > 2_000_000) throw new Error('axe report size limit reached');
      return {
        targetId: t.id, command: input.command, url: start.href,
        observation: parseAxe(raw),
        artifacts: [{ kind: 'report' as const, mediaType: 'application/json', base64: Buffer.from(json).toString('base64') }],
      };
    } finally { await browserAdapter.cleanup(prepared); }
  }
}
