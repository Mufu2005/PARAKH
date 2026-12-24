import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { parseAxe, parseLighthouse } from '../src/audit-parsers.js';

async function fixture(name: string) {
  return JSON.parse(await readFile(new URL('./fixtures/' + name, import.meta.url), 'utf8')) as unknown;
}
test('Lighthouse parser normalizes category scores, LCP, CLS and actionable opportunities', async () => {
  const result = parseLighthouse(await fixture('lighthouse-report.json'));
  assert.deepEqual(result.coverage, { categories: 3, audits: 4 });
  assert.deepEqual(result.categories.map(c => c.score), [82, 91, null]);
  assert.deepEqual(result.metrics.map(m => [m.id, m.value, m.unit]), [
    ['largest-contentful-paint', 2400, 'ms'], ['cumulative-layout-shift', 0.07, 'score'],
  ]);
  assert.equal(result.opportunities[0]?.savingsMs, 850);
  assert.match(result.errors[0] ?? '', /document-title/);
});
test('Lighthouse missing metrics and runtime errors remain explicit', async () => {
  const raw = { lighthouseVersion: '13.8.0', runtimeError: { code: 'NO_FCP', message: 'Navigation failed' } };
  const result = parseLighthouse(raw);
  assert.deepEqual(result.coverage, { categories: 0, audits: 0 });
  assert.equal(result.metrics.length, 0);
  assert.match(result.errors[0] ?? '', /NO_FCP/);
});
test('axe parser records impact, selectors, help, WCAG and incomplete coverage', async () => {
  const result = parseAxe(await fixture('axe-report.json'));
  assert.deepEqual(result.coverage, {
    passedRules: 1, violatedRules: 1, incompleteRules: 1, inapplicableRules: 1,
    note: 'Automated accessibility checks provide partial coverage; they do not certify WCAG conformance.',
  });
  assert.equal(result.violations[0]?.impact, 'critical');
  assert.deepEqual(result.violations[0]?.targets, ['#hero > img', '#dialog >>> img.preview']);
  assert.deepEqual(result.violations[0]?.wcag, ['wcag2a', '1.1.1']);
  assert.match(result.violations[0]?.helpUrl ?? '', /^https:\/\/dequeuniversity/);
  assert.equal(result.incomplete[0]?.id, 'color-contrast');
});
test('rejects malformed audit reports rather than silently reporting pass', () => {
  assert.throws(() => parseAxe({ violations: [] }));
  assert.throws(() => parseLighthouse({ categories: {}, audits: {} }));
});
