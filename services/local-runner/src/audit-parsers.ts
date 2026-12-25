import { z } from 'zod';

const text = z.string().max(20000);
const numeric = z.number().finite();
const lighthouseAudit = z.object({
  id: text, title: text, description: text.optional(),
  score: numeric.nullable().optional(), scoreDisplayMode: text.optional(),
  numericValue: numeric.optional(), numericUnit: text.optional(),
  displayValue: text.optional(), errorMessage: text.optional(),
  details: z.object({ type: text.optional(), overallSavingsMs: numeric.optional() }).passthrough().optional(),
}).passthrough();
const lighthouseReport = z.object({
  lighthouseVersion: text, requestedUrl: text.optional(),
  runtimeError: z.object({ code: text, message: text }).optional(),
  categories: z.record(z.string(), z.object({
    title: text, score: numeric.nullable().optional(),
    auditRefs: z.array(z.object({ id: text }).passthrough()).optional(),
  }).passthrough()).default({}),
  audits: z.record(z.string(), lighthouseAudit).default({}),
}).passthrough();

const axeNode = z.object({
  target: z.array(z.union([text, z.array(text)])),
}).passthrough();
const axeRule = z.object({
  id: text, impact: text.nullable().optional(), help: text,
  helpUrl: text, tags: z.array(text), nodes: z.array(axeNode),
}).passthrough();
const axeReport = z.object({
  testEngine: z.object({ name: text, version: text }).passthrough(),
  violations: z.array(axeRule),
  passes: z.array(z.object({ id: text }).passthrough()),
  incomplete: z.array(axeRule),
  inapplicable: z.array(z.object({ id: text }).passthrough()),
}).passthrough();

const clipped = (s: string, max = 300) => s.slice(0, max);

export function parseLighthouse(raw: unknown) {
  const report = lighthouseReport.parse(raw);
  const categories = Object.entries(report.categories).map(([id, category]) => ({
    id, title: clipped(category.title), score: category.score == null ? null : Math.round(category.score * 100),
  }));
  const metrics = ([
    ['largest-contentful-paint', 'LCP', 'ms'],
    ['cumulative-layout-shift', 'CLS', 'score'],
    ['first-contentful-paint', 'FCP', 'ms'],
    ['speed-index', 'Speed Index', 'ms'],
    ['total-blocking-time', 'Total Blocking Time', 'ms'],
  ] as const).flatMap(([id, name, unit]) => {
    const value = report.audits[id]?.numericValue;
    return value === undefined ? [] : [{ id, name, value, unit }];
  });
  const opportunities = Object.entries(report.audits).filter(([, audit]) =>
    audit.details?.type === 'opportunity' && (audit.score ?? 1) < 0.9,
  ).slice(0, 30).map(([id, audit]) => ({
    id, title: clipped(audit.title), description: clipped(audit.description ?? ''),
    savingsMs: audit.details?.overallSavingsMs ?? null,
  }));
  const errors = [
    ...(report.runtimeError ? [clipped(report.runtimeError.code + ': ' + report.runtimeError.message)] : []),
    ...Object.values(report.audits).filter(a => a.errorMessage).slice(0, 20)
      .map(a => clipped(a.id + ': ' + a.errorMessage)),
  ];
  return {
    kind: 'lighthouse' as const, version: report.lighthouseVersion,
    coverage: { categories: categories.length, audits: Object.keys(report.audits).length },
    categories, metrics, opportunities, errors,
  };
}

function wcag(tags: string[]) {
  return tags.filter(tag => /^wcag(?:2|21|22)(?:a|aa|aaa)$/.test(tag) || /^wcag\d{3,5}$/.test(tag))
    .map(tag => /^wcag\d{3,5}$/.test(tag) ? tag.slice(4).split('').join('.') : tag);
}

export function parseAxe(raw: unknown) {
  const report = axeReport.parse(raw);
  const mapped = (rules: z.infer<typeof axeRule>[]) => rules.slice(0, 50).map(rule => ({
    id: clipped(rule.id, 100), impact: rule.impact ?? 'unknown',
    help: clipped(rule.help), helpUrl: clipped(rule.helpUrl, 2048),
    wcag: wcag(rule.tags),
    nodeCount: rule.nodes.length,
    targets: rule.nodes.slice(0, 20).flatMap(node => node.target.map(target =>
      clipped(Array.isArray(target) ? target.join(' >>> ') : target, 300),
    )),
  }));
  return {
    kind: 'axe' as const, version: report.testEngine.version,
    coverage: {
      passedRules: report.passes.length, violatedRules: report.violations.length,
      incompleteRules: report.incomplete.length, inapplicableRules: report.inapplicable.length,
      note: 'Automated accessibility checks provide partial coverage; they do not certify WCAG conformance.',
    },
    violations: mapped(report.violations),
    incomplete: mapped(report.incomplete),
    errors: [] as string[],
  };
}
