import lighthouse from 'lighthouse';
import * as chromeLauncher from 'chrome-launcher';
import { permitted, type RunnerRequest, type Target } from './policy.js';
import { createAuditGateway } from './audit-gateway.js';
import { parseLighthouse } from './audit-parsers.js';

export class LighthouseAdapter {
  readonly metadata = { id: 'parakh.lighthouse', version: '1' } as const;
  readonly capabilities = ['audit.lighthouse'] as const;

  async run(t: Target, input: RunnerRequest, signal?: AbortSignal) {
    const start = permitted(t, input);
    if (input.command !== 'audit.lighthouse' || input.credentialRef)
      throw new Error('Lighthouse accepts only an approved URL without credentials');
    signal?.throwIfAborted();
    const gateway = await createAuditGateway(t, input.command, start, signal);
    let chrome: Awaited<ReturnType<typeof chromeLauncher.launch>> | undefined;
    try {
      chrome = await chromeLauncher.launch({
        ...(process.env.PARAKH_CHROMIUM_PATH ? { chromePath: process.env.PARAKH_CHROMIUM_PATH } : {}),
        chromeFlags: [
          '--headless', '--no-first-run', '--disable-extensions', '--disable-background-networking',
          `--proxy-server=http://127.0.0.1:${gateway.port}`,
          '--proxy-bypass-list=<-loopback>',
        ],
      });
      const running = chrome;
      signal?.addEventListener('abort', () => { void running.kill(); }, { once: true });
      const output = await lighthouse(start.href, {
        port: chrome.port, output: 'json', logLevel: 'error',
        onlyCategories: ['performance', 'accessibility', 'best-practices', 'seo'],
        maxWaitForLoad: Math.min(t.timeoutMs * 2, 20000),
      });
      if (!output) throw new Error('Lighthouse did not produce a report');
      signal?.throwIfAborted();
      const raw = JSON.stringify(output.lhr);
      if (Buffer.byteLength(raw) > 2_000_000) throw new Error('Lighthouse report size limit reached');
      return {
        targetId: t.id, command: input.command, url: start.href,
        observation: parseLighthouse(output.lhr),
        artifacts: [{ kind: 'report' as const, mediaType: 'application/json', base64: Buffer.from(raw).toString('base64') }],
      };
    } finally {
      if (chrome) chrome.kill();
      await gateway.close();
    }
  }
}
