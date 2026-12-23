import { load } from 'cheerio';

export interface SeoPage {
  url: string; status: number; redirectChain: { from: string; to: string; status: number }[];
  title: string[]; descriptions: string[]; headings: Record<string, string[]>;
  canonicals: string[]; robots: string[]; links: { url: string; external: boolean; text: string }[];
  images: { src: string; alt: string | null }[]; hreflang: { language: string; url: string }[];
  openGraph: Record<string, string[]>; twitter: Record<string, string[]>;
  viewport: string[]; language: string | null;
  jsonLd: { valid: boolean; type: string | null }[]; microdata: number; rdfa: number;
}
const tidy = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 300);
const unique = <T>(items: T[]) => [...new Set(items)];
export function parseSeoPage(html: string, url: string, status: number, redirects: SeoPage['redirectChain'] = []): SeoPage {
  const $ = load(html);
  const attributes = (selector: string, attr: string) => $(selector).map((_, el) => tidy($(el).attr(attr) ?? '')).get().filter(Boolean).slice(0, 30);
  const headings = Object.fromEntries([1, 2, 3, 4, 5, 6].map(n => ['h' + n, $( 'h' + n).map((_, el) => tidy($(el).text())).get().slice(0, 30)]));
  const meta = (name: string) => $('meta').filter((_, el) => ($(el).attr('name') ?? '').toLowerCase() === name).map((_, el) => tidy($(el).attr('content') ?? '')).get().filter(Boolean).slice(0, 30);
  const links: SeoPage['links'] = [];
  $('a[href]').slice(0, 300).each((_, el) => {
    try {
      const href = $(el).attr('href')!;
      const target = new URL(href, url);
      if (!['http:', 'https:'].includes(target.protocol)) return;
      target.hash = '';
      links.push({ url: target.href, external: target.origin !== new URL(url).origin, text: tidy($(el).text()) });
    } catch { /* malformed URL is not followed */ }
  });
  const tags = (prefix: string) => {
    const out: Record<string, string[]> = {};
    $('meta').each((_, el) => {
      const key = ($(el).attr('property') ?? $(el).attr('name') ?? '').toLowerCase();
      if (key.startsWith(prefix) && Object.keys(out).length < 40) (out[key] ??= []).push(tidy($(el).attr('content') ?? ''));
    });
    return out;
  };
  const canonicals = $('link[rel]').filter((_, el) => ($(el).attr('rel') ?? '').toLowerCase().split(/\s+/).includes('canonical'))
    .map((_, el) => $(el).attr('href') ?? '').get().slice(0, 10);
  const hreflang: SeoPage['hreflang'] = [];
  $('link[hreflang][href]').slice(0, 40).each((_, el) => {
    try { hreflang.push({ language: tidy($(el).attr('hreflang') ?? ''), url: new URL($(el).attr('href')!, url).href }); } catch { /* reported via missing target */ }
  });
  const jsonLd: SeoPage['jsonLd'] = [];
  $('script[type="application/ld+json"]').slice(0, 20).each((_, el) => {
    try {
      const value: unknown = JSON.parse($(el).html() ?? '');
      const type = value && typeof value === 'object' && '@type' in value && typeof value['@type'] === 'string' ? value['@type'] : null;
      jsonLd.push({ valid: true, type });
    } catch { jsonLd.push({ valid: false, type: null }); }
  });
  return {
    url, status, redirectChain: redirects, title: $('head title').map((_, el) => tidy($(el).text())).get().slice(0, 10),
    descriptions: meta('description'), headings, canonicals, robots: unique([...meta('robots'), ...meta('googlebot')]),
    links: links.slice(0, 100), images: $('img').slice(0, 100).map((_, el) => ({ src: tidy($(el).attr('src') ?? ''), alt: $(el).attr('alt') === undefined ? null : tidy($(el).attr('alt')!) })).get(),
    hreflang, openGraph: tags('og:'), twitter: tags('twitter:'), viewport: meta('viewport'),
    language: tidy($('html').attr('lang') ?? '') || null, jsonLd,
    microdata: $('[itemscope], [itemprop], [itemtype]').length, rdfa: $('[typeof], [property]:not(meta), [vocab]').length,
  };
}

export interface RobotsPolicy { status: 'available' | 'missing' | 'unavailable' | 'out-of-scope'; sitemapUrls: string[]; allows(url: URL): boolean }
export function parseRobots(body: string): RobotsPolicy {
  const groups: { agents: string[]; rules: { allow: boolean; pattern: string }[] }[] = [];
  const sitemapUrls: string[] = [];
  let current: typeof groups[number] | undefined;
  for (const line of body.slice(0, 500_000).split(/\r?\n/)) {
    const match = /^\s*([\w-]+)\s*:\s*([^#]*)/.exec(line);
    if (!match) continue;
    const key = match[1]!.toLowerCase(), value = match[2]!.trim();
    if (key === 'sitemap') { if (sitemapUrls.length < 4) sitemapUrls.push(value); continue; }
    if (key === 'user-agent') {
      if (!current || current.rules.length) { current = { agents: [], rules: [] }; groups.push(current); }
      current.agents.push(value.toLowerCase());
    } else if (current && (key === 'allow' || key === 'disallow') && value && current.rules.length < 200)
      current.rules.push({ allow: key === 'allow', pattern: value });
  }
  const relevant = groups.filter(g => g.agents.some(a => a && a !== '*' && 'parakh-crawler'.includes(a)));
  const applicable = relevant.length ? relevant : groups.filter(g => g.agents.includes('*'));
  return { status: 'available', sitemapUrls, allows(url) {
    const path = url.pathname + url.search;
    let winner: { allow: boolean; length: number } | null = null;
    for (const group of applicable) for (const rule of group.rules) {
      const pattern = rule.pattern.replace(/\$$/, '');
      const expression = '^' + pattern.split('*').map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + (rule.pattern.endsWith('$') ? '$' : '');
      if (!new RegExp(expression).test(path)) continue;
      const length = pattern.replace(/\*/g, '').length;
      if (!winner || length > winner.length || length === winner.length && rule.allow) winner = { length, allow: rule.allow };
    }
    return winner?.allow ?? true;
  } };
}
