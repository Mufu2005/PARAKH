import http from 'node:http';
import https from 'node:https';
import { load } from 'cheerio';
import { pinnedAddress } from './network.js';
import { permitted, type RunnerRequest, type Target } from './policy.js';
import { parseRobots, parseSeoPage, type RobotsPolicy, type SeoPage } from './seo-parser.js';

export interface SeoIssue { ruleId: string; subject: string; message: string; severity: 'low' | 'medium' | 'high' }
export interface SeoReport {
  kind: 'seo-crawl'; version: '1'; pages: SeoPage[]; issues: SeoIssue[];
  coverage: { pages: number; requests: number; maxPages: number; maxDepth: number; maxRequests: number;
    robots: RobotsPolicy['status']; sitemap: string; checkedLinks: number; uncheckedLinks: number; externalLinks: number; robotsBlocked: number; truncated: boolean };
  sitemapUrls: string[]; linkChecks: { url: string; status: number | null; error?: string }[];
  scores: { technical: { earned: number; possible: number; percent: number | null }; onPage: { earned: number; possible: number; percent: number | null }; method: string };
}
const noRobots = (status: RobotsPolicy['status']): RobotsPolicy => ({ status, sitemapUrls: [], allows: () => true });
const short = (s: string) => s.slice(0, 500);

export class SeoCrawler {
  readonly metadata = { id: 'parakh.seo-crawler', version: '1' } as const;
  readonly capabilities = ['seo.crawl'] as const;
  async run(t: Target, input: RunnerRequest, signal?: AbortSignal) {
    if (input.command !== 'seo.crawl' || input.credentialRef) throw new Error('SEO crawler accepts only approved URLs without credentials');
    const start = permitted(t, input);
    let requests = 0, truncated = false;
    const check = (url: URL) => permitted(t, { targetId: t.id, command: input.command, url: url.href });
    const request = async (url: URL, method: 'GET' | 'HEAD', robots?: RobotsPolicy): Promise<{ status: number; body: string; location?: string; headers: Record<string, string> }> => {
      check(url);
      if (robots && !robots.allows(url)) throw new Error('robots.txt disallows this path');
      if (requests >= t.maxRequests) { truncated = true; throw new Error('Request budget exhausted'); }
      signal?.throwIfAborted();
      const pinned = await pinnedAddress(url, t);
      requests++;
      return new Promise((resolve, reject) => {
        const transport = url.protocol === 'https:' ? https : http;
        const req = transport.request(url, { method, signal, agent: false, timeout: t.timeoutMs, maxHeaderSize: 16384,
          lookup: (_h, _o, cb) => cb(null, pinned.address, pinned.family),
          headers: { 'User-Agent': 'PARAKH-Crawler/1', Accept: 'text/html,application/xml,text/xml,text/plain;q=0.9,*/*;q=0.1' },
        }, res => {
          let size = 0; const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > 1_000_000) req.destroy(new Error('Response size limit exceeded'));
            else chunks.push(chunk);
          });
          res.on('error', reject);
          res.on('end', () => {
            const headers = Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : String(v ?? '')]));
            resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8'),
              ...(res.headers.location ? { location: res.headers.location } : {}), headers });
          });
        });
        req.on('timeout', () => req.destroy(new Error('Target timeout')));
        req.on('error', reject); req.end();
      });
    };
    const resolveRedirect = async (url: URL, method: 'GET' | 'HEAD', robots: RobotsPolicy) => {
      const chain: SeoPage['redirectChain'] = [], visited = new Set<string>();
      let current = url;
      for (let hop = 0; hop <= 3; hop++) {
        if (visited.has(current.href)) throw new Error('Redirect loop');
        visited.add(current.href);
        const response = await request(current, method, robots);
        if (response.status < 300 || response.status >= 400 || !response.location) return { ...response, url: current, chain };
        const next = new URL(response.location, current);
        check(next);
        if (next.origin !== start.origin) throw new Error('Off-origin redirect denied');
        if (!robots.allows(next)) throw new Error('Robots-disallowed redirect denied');
        chain.push({ from: current.href, to: next.href, status: response.status });
        current = next;
      }
      throw new Error('Redirect limit reached');
    };

    let robots = noRobots('out-of-scope');
    const robotsUrl = new URL('/robots.txt', start);
    try {
      check(robotsUrl);
      const found = await request(robotsUrl, 'GET');
      if (found.status === 200) robots = parseRobots(found.body);
      else if (found.status === 404 || found.status === 410) robots = noRobots('missing');
      else throw new Error('robots.txt unavailable (' + found.status + ')');
    } catch (e) {
      if (e instanceof Error && e.message === 'Path denied') robots = noRobots('out-of-scope');
      else throw e; // Fail closed when robots.txt was in scope but could not be read.
    }

    const sitemapUrls: string[] = [];
    let sitemap = 'out-of-scope';
    const candidates = [new URL('/sitemap.xml', start).href, ...robots.sitemapUrls].slice(0, 4);
    for (const candidate of [...new Set(candidates)]) {
      let location: URL;
      try { location = check(new URL(candidate)); } catch { continue; }
      if (!robots.allows(location)) { sitemap = 'blocked-by-robots'; continue; }
      try {
        const response = await resolveRedirect(location, 'GET', robots);
        if (response.status === 404 || response.status === 410) { sitemap = 'missing'; continue; }
        if (response.status !== 200) { sitemap = 'unavailable'; continue; }
        sitemap = 'available';
        const $ = load(response.body, { xmlMode: true });
        $('url > loc').slice(0, 500).each((_, el) => {
          const value = $(el).text().trim();
          try { const target = check(new URL(value)); if (target.origin === start.origin) sitemapUrls.push(target.href); }
          catch { /* Out-of-scope sitemap entries are never crawled. */ }
        });
        if ($('sitemapindex').length) sitemap = 'index-not-expanded';
      } catch (e) { if (e instanceof Error && e.message === 'Request budget exhausted') break; sitemap = 'unavailable'; }
    }

    const pages: SeoPage[] = [], issues: SeoIssue[] = [], linkChecks: SeoReport['linkChecks'] = [];
    let robotsBlocked = 0;
    const pending = [{ url: start, depth: 0 }], queued = new Set([start.href]), visited = new Set<string>();
    const add = (ruleId: string, subject: string, message: string, severity: SeoIssue['severity'] = 'medium') => {
      if (issues.length < 80) issues.push({ ruleId, subject, message: short(message), severity });
      else truncated = true;
    };
    while (pending.length && pages.length < t.maxPages && requests < t.maxRequests) {
      signal?.throwIfAborted();
      const next = pending.shift()!;
      if (visited.has(next.url.href)) continue;
      visited.add(next.url.href);
      if (!robots.allows(next.url)) { robotsBlocked++; continue; }
      try {
        const response = await resolveRedirect(next.url, 'GET', robots);
        if (visited.has(response.url.href) && response.url.href !== next.url.href) continue;
        visited.add(response.url.href);
        if (!/\btext\/html\b/i.test(response.headers['content-type'] ?? '') && response.status === 200) {
          add('seo.non-html', response.url.href, 'This response is not HTML.', 'low'); continue;
        }
        const page = parseSeoPage(response.body, response.url.href, response.status, response.chain);
        page.robots.push(...(response.headers['x-robots-tag'] ? [response.headers['x-robots-tag']] : []));
        pages.push(page);
        if (next.depth < t.maxDepth) for (const link of page.links) {
          if (link.external || queued.has(link.url)) continue;
          try {
            const target = check(new URL(link.url));
            if (target.origin === start.origin) {
              if (!robots.allows(target)) { robotsBlocked++; queued.add(link.url); continue; }
              queued.add(link.url); pending.push({ url: target, depth: next.depth + 1 });
            }
          } catch { /* off-scope link is not visited */ }
        }
      } catch (e) {
        if (e instanceof Error && e.message === 'Request budget exhausted') break;
        add('seo.fetch-error', next.url.href, 'Unable to fetch within approved scope: ' + (e instanceof Error ? e.message : 'unknown'), 'high');
      }
    }
    if (pending.length) truncated = true;

    const checked = new Set<string>();
    for (const page of pages) for (const link of page.links) {
      if (link.external || checked.has(link.url)) continue;
      checked.add(link.url);
      const visitedPage = pages.find(p => p.url === link.url);
      if (visitedPage) {
        if (visitedPage.status >= 400) add('seo.broken-link', page.url,
          'Internal link returns HTTP ' + visitedPage.status + ': ' + link.url, 'high');
        continue;
      }
      let location: URL;
      try { location = check(new URL(link.url)); } catch { continue; }
      if (!robots.allows(location) || requests >= t.maxRequests) { truncated = true; continue; }
      try {
        let result = await resolveRedirect(location, 'HEAD', robots);
        if (result.status === 405 || result.status === 501) result = await resolveRedirect(location, 'GET', robots);
        linkChecks.push({ url: link.url, status: result.status });
        if (result.status >= 400) add('seo.broken-link', page.url, 'Internal link returns HTTP ' + result.status + ': ' + link.url, 'high');
      } catch (e) {
        linkChecks.push({ url: link.url, status: null, error: short(e instanceof Error ? e.message : 'unknown') });
      }
    }

    const scores = { technical: { earned: 0, possible: 0, percent: null as number | null },
      onPage: { earned: 0, possible: 0, percent: null as number | null },
      method: 'PARAKH v1: each applicable check is worth one point; unknown checks are excluded. These are diagnostic percentages, not search ranking predictions.' };
    const point = (kind: 'technical' | 'onPage', ok: boolean | null) => {
      if (ok === null) return;
      scores[kind].possible++;
      if (ok) scores[kind].earned++;
    };
    for (const link of [...new Set(pages.flatMap(p => p.links.filter(l => !l.external).map(l => l.url)))]) {
      const status = pages.find(p => p.url === link)?.status ?? linkChecks.find(c => c.url === link)?.status;
      point('technical', status == null ? null : status < 400);
    }
    const titles = new Map<string, string[]>(), descriptions = new Map<string, string[]>();
    for (const page of pages) {
      const noindex = page.robots.some(v => /(?:^|[,\s])noindex(?:[,\s]|$)/i.test(v));
      const canonical = page.canonicals.length === 1 ? (() => { try { return new URL(page.canonicals[0]!, page.url).href; } catch { return null; } })() : null;
      const canonicalOkay = canonical === page.url;
      const sitemapListed = sitemapUrls.includes(page.url);
      const tests: { kind: 'technical' | 'onPage'; id: string; pass: boolean | null; message: string }[] = [
        { kind: 'technical', id: 'status', pass: page.status === 200, message: 'Expected HTTP 200; observed ' + page.status },
        { kind: 'technical', id: 'indexability', pass: !noindex, message: 'Page has a noindex directive.' },
        { kind: 'technical', id: 'canonical', pass: page.canonicals.length === 1 && canonicalOkay, message: 'Expected one self-referencing canonical URL.' },
        { kind: 'technical', id: 'sitemap-conflict', pass: sitemap === 'available' && sitemapListed ? !noindex && canonicalOkay && page.status === 200 : null, message: 'Sitemap URL conflicts with indexability, canonical, or HTTP status.' },
        { kind: 'technical', id: 'robots', pass: robots.status === 'available' ? robots.allows(new URL(page.url)) : null, message: 'Page conflicts with robots.txt.' },
        { kind: 'onPage', id: 'title', pass: page.title.length === 1 && Boolean(page.title[0]), message: 'Expected one non-empty title.' },
        { kind: 'onPage', id: 'description', pass: page.descriptions.length === 1, message: 'Expected one meta description.' },
        { kind: 'onPage', id: 'h1', pass: page.headings.h1?.length === 1, message: 'Expected one H1 heading.' },
        { kind: 'onPage', id: 'image-alt', pass: page.images.every(i => i.alt !== null), message: 'At least one image has no ALT attribute.' },
        { kind: 'onPage', id: 'viewport', pass: page.viewport.length === 1, message: 'Expected one viewport meta tag.' },
        { kind: 'onPage', id: 'language', pass: Boolean(page.language), message: 'HTML language attribute is missing.' },
        { kind: 'onPage', id: 'open-graph', pass: Boolean(page.openGraph['og:title']?.length && page.openGraph['og:description']?.length), message: 'OpenGraph title or description is missing.' },
        { kind: 'onPage', id: 'twitter', pass: Boolean(page.twitter['twitter:card']?.length), message: 'Twitter card metadata is missing.' },
        { kind: 'onPage', id: 'json-ld', pass: page.jsonLd.length ? page.jsonLd.every(j => j.valid) : null, message: 'JSON-LD contains invalid JSON.' },
      ];
      for (const item of tests) {
        if (page.status !== 200 && item.id !== 'status') item.pass = null;
        point(item.kind, item.pass);
        if (item.pass === false) add('seo.' + item.id, page.url, item.message, item.id === 'status' || item.id === 'indexability' ? 'high' : 'medium');
      }
      for (const [id, items] of [['title', page.title], ['description', page.descriptions]] as const) {
        const value = items[0]?.toLowerCase();
        if (value) (id === 'title' ? titles : descriptions).set(value, [...((id === 'title' ? titles : descriptions).get(value) ?? []), page.url]);
      }
      if (page.hreflang.length && page.hreflang.some(h => !h.language || !/^([a-z]{2,3}(?:-[a-z0-9]{2,8})*|x-default)$/i.test(h.language)))
        add('seo.hreflang-invalid', page.url, 'Hreflang has an invalid language tag.');
      if (new Set(page.hreflang.map(h => h.language.toLowerCase())).size !== page.hreflang.length)
        add('seo.hreflang-duplicate', page.url, 'Multiple hreflang entries use the same language.');
      if (page.openGraph['og:url']?.length && page.openGraph['og:url'].some(u => {
        try { return new URL(u, page.url).href !== (canonical ?? page.url); } catch { return true; }
      })) add('seo.og-url-conflict', page.url, 'OpenGraph URL differs from the canonical URL.');
      if (page.robots.some(v => /\bnoindex\b/i.test(v)) && page.robots.some(v => /(?:^|[,\s])index(?:[,\s]|$)/i.test(v)))
        add('seo.robots-conflict', page.url, 'Index and noindex directives conflict.');
      if (page.canonicals.length > 1) add('seo.canonical-duplicate', page.url, 'Multiple canonical links found.');
      if (page.redirectChain.length > 1) add('seo.redirect-chain', page.url,
        'Multiple redirects: ' + page.redirectChain.map(x => x.status + ' ' + x.from + ' -> ' + x.to).join('; '), 'low');
    }
    for (const [id, map] of [['title', titles], ['description', descriptions]] as const)
      for (const urls of map.values()) {
        for (const url of urls) point('onPage', urls.length === 1);
        if (urls.length > 1) for (const url of urls)
          add('seo.duplicate-' + id, url, 'Duplicate ' + id + ' across crawled pages: ' + urls.slice(0, 5).join(', '));
      }
    for (const page of pages) for (const alternate of page.hreflang) {
      const target = pages.find(p => p.url === alternate.url);
      if (target && target.url !== page.url && !target.hreflang.some(h => h.url === page.url))
        add('seo.hreflang-nonreciprocal', page.url, 'Crawled alternate lacks a return hreflang link: ' + target.url);
    }
    for (const kind of ['technical', 'onPage'] as const)
      scores[kind].percent = scores[kind].possible ? Math.round(100 * scores[kind].earned / scores[kind].possible) : null;
    const uncheckedLinks = [...new Set(pages.flatMap(p => p.links.filter(l => !l.external).map(l => l.url)))].filter(url => !pages.some(p => p.url === url) && !linkChecks.some(l => l.url === url)).length;
    const report: SeoReport = { kind: 'seo-crawl', version: '1', pages, issues, sitemapUrls: [...new Set(sitemapUrls)].slice(0, 500), linkChecks,
      scores, coverage: { pages: pages.length, requests, maxPages: t.maxPages, maxDepth: t.maxDepth, maxRequests: t.maxRequests,
        robots: robots.status, sitemap, checkedLinks: linkChecks.length, uncheckedLinks,
        externalLinks: [...new Set(pages.flatMap(p => p.links.filter(l => l.external).map(l => l.url)))].length,
        robotsBlocked, truncated } };
    const raw = JSON.stringify(report);
    if (Buffer.byteLength(raw) > 2_000_000) throw new Error('SEO report exceeds artifact limit');
    return { targetId: t.id, command: input.command, url: start.href,
      observation: { kind: report.kind, version: report.version, coverage: report.coverage, scores: report.scores, issues: report.issues },
      artifacts: [{ kind: 'report' as const, mediaType: 'application/json', base64: Buffer.from(raw).toString('base64') }] };
  }
}
