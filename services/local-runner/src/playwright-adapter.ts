import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { z } from 'zod';
import { pinnedAddress } from './network.js';
import { permitted, type Target, type RunnerRequest } from './policy.js';

import { testDefinition, playwrightRequest, type PlaywrightRequest } from '@parakh/contracts/playwright-test';
export { playwrightRequest, type PlaywrightRequest } from '@parakh/contracts/playwright-test';
import type { TestDefinition } from '@parakh/contracts/playwright-test';

export type CapturedArtifact = { kind: 'screenshot' | 'trace' | 'log'; mediaType: string; base64: string };
export type PlaywrightResult = {
  targetId: string; command: string; url: string;
  observation: { kind: 'discovery' | 'test'; status: 'passed' | 'failed' | 'blocked';
    pages?: { url: string; title: string; forms: { method: string; action: string; controls: string[] }[]; controls: string[]; routes: string[] }[];
    assertions?: { ruleId: string; expected: string | number | boolean; actual: string | number | boolean; passed: boolean }[];
    networkProblems: { url: string; status?: number; error?: string }[]; consoleErrors: string[]; reason?: string };
  artifacts: CapturedArtifact[];
};

function locate(page: Page, l: Extract<TestDefinition['actions'][number], { type: 'click' }>['locator']) {
  switch (l.by) {
    case 'role': return page.getByRole(l.role!, { name: l.value, exact: true });
    case 'label': return page.getByLabel(l.value, { exact: true });
    case 'text': return page.getByText(l.value, { exact: true });
    case 'testId': return page.getByTestId(l.value);
  }
}
function authorization(t: Target, input: PlaywrightRequest) {
  if ((input.definition?.actions.length || input.definition?.writeRequests.length) && (!input.writeAuthorization || !t.allowWriteTests || t.environment === 'production'))
    throw new Error('Write action requires explicit authorization and a non-production target permission');
}
function publicError(value: unknown) { return value instanceof Error ? value.message.slice(0, 300) : 'Browser error'; }
export class PlaywrightAdapter {
  readonly metadata = { id: 'parakh.playwright', version: '1' } as const;
  readonly capabilities = ['ui.discover', 'ui.test'] as const;
  validateInput(input: unknown) { return playwrightRequest.parse(input); }
  async prepare(t: Target, input: PlaywrightRequest, signal?: AbortSignal) {
    authorization(t, input);
    const start = permitted(t, input as RunnerRequest);
    if (t.includeSubdomains) throw new Error('Browser targets require an exact host');
    const address = await pinnedAddress(start, t);
    signal?.throwIfAborted();
    const host = start.hostname.replace(/^\[|\]$/g, '');
    // Chromium resolves the approved hostname to exactly the address checked above.
    const browser = await chromium.launch({ headless: true, ...(process.env.PARAKH_CHROMIUM_PATH ? { executablePath: process.env.PARAKH_CHROMIUM_PATH } : {}),
      args: ['--no-proxy-server', `--host-resolver-rules=MAP ${host} ${address.address}, EXCLUDE localhost`],
      timeout: Math.min(t.timeoutMs, 10000) });
    const context = await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block', permissions: [], ignoreHTTPSErrors: false,
      viewport: { width: 1280, height: 720 } });
    return { browser, context, start };
  }
  async execute(t: Target, input: PlaywrightRequest, prepared: Awaited<ReturnType<PlaywrightAdapter['prepare']>>, signal?: AbortSignal): Promise<PlaywrightResult> {
    const { context, start } = prepared;
    const networkProblems: PlaywrightResult['observation']['networkProblems'] = [], consoleErrors: string[] = [], artifacts: CapturedArtifact[] = [];
    let requests = 0;
    const page = await context.newPage();
    context.on('page', other => { if (other !== page) void other.close(); });
    await context.routeWebSocket('**/*', ws => ws.close());
    page.on('console', message => { if (message.type() === 'error' && consoleErrors.length < 20) consoleErrors.push(message.text().slice(0, 300)); });
    page.on('pageerror', error => { if (consoleErrors.length < 20) consoleErrors.push(error.message.slice(0, 300)); });
    page.on('requestfailed', req => { if (networkProblems.length < 20) networkProblems.push({ url: req.url().slice(0, 2048), error: req.failure()?.errorText.slice(0, 200) ?? 'Request failed' }); });
    page.on('response', response => { if (response.status() >= 400 && networkProblems.length < 20) networkProblems.push({ url: response.url().slice(0, 2048), status: response.status() }); });
    const permittedMethod = input.writeAuthorization && t.allowWriteTests && t.environment !== 'production';
    let actionInProgress = false;
    await context.route('**/*', async route => {
      const req = route.request();
      try {
        const url = new URL(req.url());
        // Do not allow browser-initiated requests to different hosts, ports or paths.
        if (url.hostname !== start.hostname || url.port !== start.port || url.protocol !== start.protocol) throw new Error('Off-origin request');
        permitted(t, { targetId: t.id, command: input.command, url: url.href });
        if (!['GET', 'HEAD'].includes(req.method()) && (!permittedMethod || !actionInProgress ||
            !input.definition?.writeRequests.some(w => w.method === req.method() && w.path === url.pathname))) throw new Error('Write request denied');
        if (++requests > t.maxRequests) throw new Error('Browser request budget reached');
        signal?.throwIfAborted();
        await route.continue();
      } catch { await route.abort('blockedbyclient').catch(() => {}); }
    });
    signal?.addEventListener('abort', () => { void prepared.browser.close(); }, { once: true });
    let traceStarted = false;
    try {
      if (input.command === 'ui.test') {
        await context.tracing.start({ screenshots: false, snapshots: false, sources: false }); traceStarted = true;
      }
      const response = await page.goto(start.href, { waitUntil: 'domcontentloaded', timeout: t.timeoutMs });
      if (!response) throw new Error('No navigation response');
      const pages: NonNullable<PlaywrightResult['observation']['pages']> = [];
      if (input.command === 'ui.discover') {
        const queue: { url: string; depth: number }[] = [{ url: start.href, depth: 0 }];
        const visited = new Set<string>();
        while (queue.length && pages.length < t.maxPages) {
          signal?.throwIfAborted();
          const item = queue.shift()!;
          if (visited.has(item.url)) continue;
          visited.add(item.url);
          if (item.url !== start.href) await page.goto(item.url, { waitUntil: 'domcontentloaded', timeout: t.timeoutMs });
          const data = await page.locator('body').evaluate(body => ({
            forms: Array.from(body.querySelectorAll('form')).slice(0, 20).map(f => ({ method: f.method.toUpperCase(), action: f.getAttribute('action') ?? '', controls: Array.from(f.querySelectorAll('input,select,textarea,button')).slice(0, 30).map(e => e.getAttribute('name') || e.getAttribute('aria-label') || e.tagName.toLowerCase()) })),
            controls: Array.from(body.querySelectorAll('button,a,input,select,textarea')).slice(0, 60).map(e => (e.getAttribute('aria-label') || e.textContent || e.getAttribute('name') || e.tagName).trim().slice(0, 100)),
            routes: Array.from(body.querySelectorAll('a[href]')).slice(0, 60).map(a => (a as HTMLAnchorElement).href),
          }));
          const routes = data.routes.filter(link => { try { permitted(t, { targetId: t.id, command: input.command, url: link }); return new URL(link).origin === start.origin; } catch { return false; } });
          pages.push({ url: page.url(), title: (await page.title()).slice(0, 200), forms: data.forms, controls: data.controls, routes });
          if (item.depth < t.maxDepth) for (const link of routes) if (!visited.has(link) && !queue.some(q => q.url === link)) queue.push({ url: link, depth: item.depth + 1 });
        }
      }
      const assertions: NonNullable<PlaywrightResult['observation']['assertions']> = [];
      if (input.command === 'ui.test') {
        const definition = input.definition!;
        for (const item of definition.actions) {
          signal?.throwIfAborted();
          const element = locate(page, item.locator);
          if (await element.count() !== 1) throw new Error('Action locator must match exactly one control');
          actionInProgress = true;
          try {
            if (item.type === 'click') await element.click({ timeout: t.timeoutMs });
            else if (item.type === 'fill') await element.fill(item.value, { timeout: t.timeoutMs });
            else await element.check({ timeout: t.timeoutMs });
          } finally { actionInProgress = false; }
        }
        for (let i = 0; i < definition.assertions.length; i++) {
          const item = definition.assertions[i]!;
          const actual = item.type === 'status' ? response.status() : item.type === 'url' ? page.url() :
            item.type === 'visible' ? await locate(page, item.locator).isVisible() : (await locate(page, item.locator).textContent())?.trim() ?? '';
          assertions.push({ ruleId: definition.id + '.' + i, expected: item.expected, actual, passed: actual === item.expected });
        }
      }
      const status = assertions.some(a => !a.passed) ? 'failed' : 'passed';
      if (input.command === 'ui.test') {
        const screenshot = await page.screenshot({ fullPage: false, timeout: t.timeoutMs });
        artifacts.push({ kind: 'screenshot', mediaType: 'image/png', base64: screenshot.toString('base64') });
        const tracePath = await import('node:os').then(async os => {
          const fs = await import('node:fs/promises'); return fs.mkdtemp(os.tmpdir() + '/parakh-trace-');
        });
        try {
          const path = tracePath + '/trace.zip';
          await context.tracing.stop({ path }); traceStarted = false;
          const bytes = await (await import('node:fs/promises')).readFile(path);
          if (bytes.length <= 2_000_000) artifacts.push({ kind: 'trace', mediaType: 'application/zip', base64: bytes.toString('base64') });
        } finally { await (await import('node:fs/promises')).rm(tracePath, { recursive: true, force: true }); }
      }
      return { targetId: t.id, command: input.command, url: start.href,
        observation: { kind: input.command === 'ui.test' ? 'test' : 'discovery', status, ...(input.command === 'ui.discover' ? { pages } : { assertions }), networkProblems, consoleErrors }, artifacts };
    } catch (error) {
      return { targetId: t.id, command: input.command, url: start.href,
        observation: { kind: input.command === 'ui.test' ? 'test' : 'discovery', status: 'blocked', reason: publicError(error), networkProblems, consoleErrors }, artifacts };
    } finally { if (traceStarted) await context.tracing.stop().catch(() => {}); }
  }
  parse(raw: PlaywrightResult) { return raw; }
  normalizeEvidence(result: PlaywrightResult) { return result.observation; }
  async cleanup(prepared: Awaited<ReturnType<PlaywrightAdapter['prepare']>>) { await prepared.browser.close(); }
  async run(t: Target, input: PlaywrightRequest, signal?: AbortSignal) {
    const validated = this.validateInput(input);
    authorization(t, validated);
    const prepared = await this.prepare(t, validated, signal);
    try { return this.parse(await this.execute(t, validated, prepared, signal)); }
    finally { await this.cleanup(prepared); }
  }
}
