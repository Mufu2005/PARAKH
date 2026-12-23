import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { SeoCrawler } from '../src/seo-crawler.js';
import { parseRobots, parseSeoPage } from '../src/seo-parser.js';
import { target } from '../src/policy.js';

test('parser captures all supported HTML and structured data fields', () => {
  const p = parseSeoPage(`<!doctype html><html lang="en"><head><title>Sample</title>
    <meta name="description" content="An example"><meta name="viewport" content="width=device-width">
    <meta name="robots" content="noindex"><meta property="og:title" content="Social">
    <meta name="twitter:card" content="summary"><link rel="canonical" href="/app">
    <link rel="alternate" hreflang="fr" href="/fr"><script type="application/ld+json">{"@type":"Article"}</script>
    </head><body itemscope itemtype="https://schema.org/Article"><h1>Heading</h1><h2>Section</h2>
    <img src="a.png"><img src="b.png" alt=""><a href="/about">About</a>
    <div typeof="Person" property="name">A</div></body></html>`, 'http://127.0.0.1:5100/app', 200);
  assert.deepEqual(p.title, ['Sample']); assert.deepEqual(p.descriptions, ['An example']);
  assert.equal(p.headings.h1?.[0], 'Heading'); assert.equal(p.canonicals[0], '/app');
  assert.equal(p.robots[0], 'noindex'); assert.equal(p.images[0]?.alt, null);
  assert.equal(p.images[1]?.alt, ''); assert.equal(p.hreflang[0]?.language, 'fr');
  assert.equal(p.openGraph['og:title']?.[0], 'Social'); assert.equal(p.twitter['twitter:card']?.[0], 'summary');
  assert.equal(p.jsonLd[0]?.type, 'Article'); assert.equal(p.microdata > 0, true); assert.equal(p.rdfa > 0, true);
  assert.equal(p.language, 'en'); assert.equal(p.viewport.length, 1);
});

test('robots applies specific groups, longest match, wildcard and allow tie', () => {
  const r = parseRobots('User-agent: *\nDisallow: /app/\nAllow: /app/public/\nDisallow: /app/*.pdf$\nAllow: /app/a.pdf$\nUser-agent: parakh-crawler\nDisallow: /secret/\nAllow: /secret/public/');
  assert.equal(r.allows(new URL('http://example.test/app/private')), true);
  assert.equal(r.allows(new URL('http://example.test/secret/a')), false);
  assert.equal(r.allows(new URL('http://example.test/secret/public/a')), true);
  const generic = parseRobots('User-agent: *\nDisallow: /app/\nAllow: /app/public/\nDisallow: /*.pdf$');
  assert.equal(generic.allows(new URL('http://example.test/app/private')), false);
  assert.equal(generic.allows(new URL('http://example.test/app/public/x')), true);
  assert.equal(generic.allows(new URL('http://example.test/a.pdf')), false);
});

test('isolated crawl respects robots and request limits, reports deterministic issues', async () => {
  const requests: string[] = [];
  let port = 0;
  const server = createServer((req, res) => {
    requests.push(req.url ?? '');
    const origin = `http://127.0.0.1:${port}`;
    if (req.url === '/robots.txt') { res.setHeader('Content-Type', 'text/plain'); res.end('User-agent: *\nDisallow: /private\nSitemap: ' + origin + '/sitemap.xml'); return; }
    if (req.url === '/sitemap.xml') { res.setHeader('Content-Type', 'application/xml'); res.end(`<urlset><url><loc>${origin}/app/start</loc></url><url><loc>${origin}/app/second</loc></url></urlset>`); return; }
    if (req.url === '/app/start') { res.setHeader('Content-Type', 'text/html'); res.end(`<html><head><title>Same</title><meta name="description" content="Same"></head><body><h1>Hello</h1><img src="x.png"><a href="/app/second">Next</a><a href="/app/missing">Broken</a><a href="/private">Private</a><a href="http://169.254.169.254/latest/meta-data/">External</a></body></html>`); return; }
    if (req.url === '/app/second') { res.setHeader('Content-Type', 'text/html'); res.end(`<html><head><title>Same</title><meta name="description" content="Same"><meta name="robots" content="noindex"><link rel="canonical" href="/app/start"></head><body><h1>Second</h1></body></html>`); return; }
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  port = (server.address() as { port: number }).port;
  try {
    const t = target.parse({ id: 'seo', environment: 'test', network: 'localhost', scheme: 'http', host: '127.0.0.1',
      ports: [port], pathPrefixes: ['/'], allowedCommands: ['seo.crawl'], maxPages: 3, maxDepth: 1, maxRequests: 8 });
    const url = `http://127.0.0.1:${port}/app/start`;
    const result = await new SeoCrawler().run(t, { targetId: t.id, command: 'seo.crawl', url });
    const raw = JSON.parse(Buffer.from(result.artifacts[0]!.base64, 'base64').toString('utf8'));
    assert.equal(raw.coverage.pages, 3); assert.ok(raw.coverage.requests <= 8);
    assert.equal(raw.coverage.robots, 'available'); assert.equal(raw.coverage.sitemap, 'available');
    assert.ok(raw.issues.some((i: { ruleId: string }) => i.ruleId === 'seo.image-alt'));
    assert.ok(raw.issues.some((i: { ruleId: string }) => i.ruleId === 'seo.duplicate-title'));
    assert.ok(raw.issues.some((i: { ruleId: string }) => i.ruleId === 'seo.sitemap-conflict'));
    assert.ok(raw.issues.some((i: { ruleId: string }) => i.ruleId === 'seo.broken-link'));
    assert.ok(raw.scores.technical.possible > 0 && raw.scores.onPage.possible > 0);
    assert.equal(requests.includes('/private'), false);
    assert.equal(requests.some(x => x.includes('meta-data')), false);
    assert.equal(requests.every(x => x.startsWith('/')), true);
    assert.equal(requests.length, raw.coverage.requests);
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});

test('crawl fails closed if an in-scope robots file is unavailable', async () => {
  const server = createServer((_req, res) => res.writeHead(503).end());
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const port = (server.address() as { port: number }).port;
  try {
    const t = target.parse({ id: 'seo', environment: 'test', network: 'localhost', scheme: 'http', host: '127.0.0.1',
      ports: [port], pathPrefixes: ['/'], allowedCommands: ['seo.crawl'] });
    await assert.rejects(new SeoCrawler().run(t, { targetId: t.id, command: 'seo.crawl', url: `http://127.0.0.1:${port}/app` }), /robots.txt unavailable/);
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});

test('redirects stay in scope and depth zero prevents following page links', async () => {
  const requests: string[] = [];
  const server = createServer((req, res) => {
    requests.push(req.url ?? '');
    if (req.url === '/app/start') { res.writeHead(302, { Location: '/app/final' }).end(); return; }
    if (req.url === '/app/escape') { res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' }).end(); return; }
    if (req.url === '/app/final') { res.setHeader('Content-Type', 'text/html');
      res.end('<html lang="en"><head><title>Final</title></head><body><h1>Final</h1><a href="/app/next">Next</a></body></html>'); return; }
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const port = (server.address() as { port: number }).port;
  try {
    const t = target.parse({ id: 'seo', environment: 'test', network: 'localhost', scheme: 'http', host: '127.0.0.1',
      ports: [port], pathPrefixes: ['/app'], allowedCommands: ['seo.crawl'], maxPages: 1, maxDepth: 0, maxRequests: 3 });
    const result = await new SeoCrawler().run(t, { targetId: t.id, command: 'seo.crawl', url: `http://127.0.0.1:${port}/app/start` });
    const raw = JSON.parse(Buffer.from(result.artifacts[0]!.base64, 'base64').toString('utf8'));
    assert.equal(raw.coverage.robots, 'out-of-scope'); assert.equal(raw.coverage.sitemap, 'out-of-scope');
    assert.equal(raw.pages.length, 1); assert.equal(raw.pages[0].url, `http://127.0.0.1:${port}/app/final`);
    assert.deepEqual(raw.pages[0].redirectChain, [{ from: `http://127.0.0.1:${port}/app/start`, to: `http://127.0.0.1:${port}/app/final`, status: 302 }]);
    assert.ok(raw.coverage.requests <= 3);
    assert.equal(requests.includes('/robots.txt'), false); assert.equal(requests.includes('/sitemap.xml'), false);
    const denied = await new SeoCrawler().run(t, { targetId: t.id, command: 'seo.crawl', url: `http://127.0.0.1:${port}/app/escape` });
    const blocked = JSON.parse(Buffer.from(denied.artifacts[0]!.base64, 'base64').toString('utf8'));
    assert.ok(blocked.issues.some((i: { ruleId: string }) => i.ruleId === 'seo.fetch-error'));
    assert.equal(requests.some(x => x.includes('meta-data')), false);
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});
