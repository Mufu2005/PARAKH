import { isIP } from 'node:net';
import { z } from 'zod';

export const commands = [
  'http.head', 'api.get', 'ui.static', 'crawl.static', 'performance.response',
  'accessibility.static', 'seo.static', 'security.headers', 'ui.discover', 'ui.test',
  'audit.lighthouse', 'audit.axe', 'seo.crawl',
] as const;
export type Command = (typeof commands)[number];
export const command = z.enum(commands);
export type Environment = 'development' | 'test' | 'staging' | 'production';
const hostname = z.string().trim().toLowerCase().max(253).refine(
  value => isIP(value) !== 0 || /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/.test(value),
);
const path = z.string().max(1000).refine(
  value => value.startsWith('/') && !/[?#\\%\s]/.test(value) &&
    !value.split('/').some(segment => segment === '.' || segment === '..'),
);
export const target = z.strictObject({
  id: z.string().min(1).max(100),
  environment: z.enum(['development', 'test', 'staging', 'production']),
  network: z.enum(['localhost', 'docker', 'private']),
  scheme: z.enum(['http', 'https']),
  host: hostname,
  includeSubdomains: z.boolean().default(false),
  ports: z.array(z.number().int().min(1).max(65535)).min(1).max(16),
  pathPrefixes: z.array(path).min(1).max(20),
  excludedPaths: z.array(path).max(20).default([]),
  allowedCommands: z.array(command).min(1),
  allowWriteTests: z.boolean().default(false),
  credentialRefs: z.array(z.string().regex(/^secret:\/\/[a-zA-Z0-9/_-]{1,180}$/)).default([]),
  credentialPermissions: z.array(z.strictObject({
    ref: z.string().regex(/^secret:\/\/[a-zA-Z0-9/_-]{1,180}$/),
    commands: z.array(command).min(1),
  })).default([]),
  maxPages: z.number().int().min(1).max(100).default(5),
  maxDepth: z.number().int().min(0).max(3).default(1),
  maxRequests: z.number().int().min(1).max(100).default(10),
  timeoutMs: z.number().int().min(100).max(10000).default(3000),
}).superRefine((value, ctx) => {
  if (value.environment === 'production' && value.allowWriteTests)
    ctx.addIssue({ code: 'custom', message: 'Production write tests are denied.' });
  if (value.network === 'localhost' && !['localhost', '127.0.0.1', '::1'].includes(value.host))
    ctx.addIssue({ code: 'custom', message: 'Localhost requires an exact loopback host.' });
  if (value.network === 'localhost' && value.includeSubdomains)
    ctx.addIssue({ code: 'custom', message: 'Loopback subdomains are not permitted.' });
  if (isIP(value.host) && value.includeSubdomains)
    ctx.addIssue({ code: 'custom', message: 'IP subdomains are not permitted.' });
  if (new Set(value.ports).size !== value.ports.length || new Set(value.allowedCommands).size !== value.allowedCommands.length)
    ctx.addIssue({ code: 'custom', message: 'Duplicate ports or permissions.' });
  if (value.credentialPermissions.some(item => !value.credentialRefs.includes(item.ref) || item.commands.some(id => !value.allowedCommands.includes(id))))
    ctx.addIssue({ code: 'custom', message: 'Credential permission must belong to an approved tool and reference.' });
  if (value.credentialPermissions.some(item => item.commands.some(id => id.startsWith('audit.'))))
    ctx.addIssue({ code: 'custom', message: 'Browser audit commands cannot receive credentials.' });
  const limits = value.environment === 'production' ? { pages: 5, requests: 10, depth: 1 } :
    value.environment === 'staging' ? { pages: 20, requests: 40, depth: 2 } :
    { pages: 100, requests: 100, depth: 3 };
  if (value.maxPages > limits.pages || value.maxRequests > limits.requests || value.maxDepth > limits.depth)
    ctx.addIssue({ code: 'custom', message: 'Crawl limits exceed the environment policy.' });
});
export type Target = z.infer<typeof target>;

export const request = z.strictObject({
  targetId: z.string().min(1),
  command,
  url: z.string().url().max(2048),
  credentialRef: z.string().regex(/^secret:\/\/[a-zA-Z0-9/_-]{1,180}$/).optional(),
});
export type RunnerRequest = z.infer<typeof request>;

export function permitted(t: Target, input: RunnerRequest): URL {
  if (t.id !== input.targetId || !t.allowedCommands.includes(input.command))
    throw new Error('Target or tool permission denied');
  if (input.credentialRef && !t.credentialPermissions.some(item => item.ref === input.credentialRef && item.commands.includes(input.command)))
    throw new Error('Credential reference denied');
  if (input.credentialRef && (input.command.startsWith('audit.') || input.command === 'seo.crawl'))
    throw new Error('Audit credentials are denied');
  const url = new URL(input.url);
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (url.username || url.password || url.hash || url.search || !['http:', 'https:'].includes(url.protocol))
    throw new Error('URL credentials, fragments, queries or scheme denied');
  if (url.protocol !== t.scheme + ':' ||
      !(host === t.host || (t.includeSubdomains && host.endsWith('.' + t.host))) ||
      !t.ports.includes(Number(url.port || (url.protocol === 'https:' ? 443 : 80))))
    throw new Error('Host, scheme or port denied');
  // Encoded separators and dot segments must be rejected before URL normalization.
  const rawPath = input.url.slice(input.url.indexOf(url.host) + url.host.length).split(/[?#]/)[0] || '/';
  if (/%|\\|\s/.test(rawPath) || rawPath.split('/').some(s => s === '.' || s === '..'))
    throw new Error('Non-canonical path denied');
  const matches = (prefix: string) => prefix === '/' || url.pathname === prefix || url.pathname.startsWith(prefix.replace(/\/$/, '') + '/');
  if (!t.pathPrefixes.some(matches) || t.excludedPaths.some(matches))
    throw new Error('Path denied');
  return url;
}

export interface CapabilityProfile {
  ui: string[]; api: string[]; performance: string[];
  accessibility: string[]; seo: string[]; security: string[];
  source: string[]; db: string[]; load: string[];
}
export function capabilities(t: Target): CapabilityProfile {
  const has = (id: Command) => t.allowedCommands.includes(id) ? [id] : [];
  return {
    ui: [...has('ui.static'), ...has('crawl.static'), ...has('ui.discover'), ...has('ui.test')], api: [...has('http.head'), ...has('api.get')],
    performance: [...has('performance.response'), ...has('audit.lighthouse')], accessibility: [...has('accessibility.static'), ...has('audit.axe')],
    seo: [...has('seo.static'), ...has('audit.lighthouse'), ...has('seo.crawl')], security: has('security.headers'),
    source: [], db: [], load: [],
  };
}
