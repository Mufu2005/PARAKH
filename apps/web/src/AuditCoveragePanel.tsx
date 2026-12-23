type Evidence = {
  id: string;
  observation: { kind: string; ruleId?: string; message?: string; metric?: string; value?: number; unit?: string };
  artifactIds: string[];
};

function coverage(message: string | undefined): Record<string, string | number> | null {
  if (!message) return null;
  try {
    const value: unknown = JSON.parse(message);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ?
      value as Record<string, string | number> : null;
  } catch { return null; }
}

export default function AuditCoveragePanel({ evidence }: { evidence: Evidence[] }) {
  const summaries = evidence.filter(e => e.observation.ruleId?.endsWith('.coverage'));
  if (!summaries.length) return null;
  return <div className="stack">
    {summaries.map(item => {
      const axe = item.observation.ruleId === 'axe.coverage';
      const seo = item.observation.ruleId === 'seo.coverage';
      const values = coverage(item.observation.message);
      return <div className="notice notice--info" key={item.id}>
        <strong>{seo ? 'PARAKH SEO crawl coverage' : axe ? 'axe accessibility coverage' : 'Lighthouse assessment coverage'}</strong>
        {values && <dl className="account-details">
          {Object.entries(values).map(([name, value]) => <div key={name}>
            <dt>{name.replace(/([A-Z])/g, ' $1').replace(/^./, c => c.toUpperCase())}</dt>
            <dd>{value}</dd>
          </div>)}
        </dl>}
        {seo ? <p>Scores count applicable checks passed in the pages inspected. Unvisited pages, unchecked internal links, and external links are outside link validation. These scores do not predict search rankings.</p> :
          <p>Automated accessibility testing gives partial coverage. It does not certify WCAG conformance. Manual review is required.</p>}
      </div>;
    })}
    {evidence.filter(e => e.observation.kind === 'measurement').map(item =>
      <p key={item.id}><strong>{item.observation.metric}</strong>: {item.observation.value} {item.observation.unit}</p>)}
    {evidence.filter(e => e.observation.ruleId?.startsWith('lighthouse.') &&
      !e.observation.ruleId.endsWith('.coverage')).map(item =>
      <p key={item.id}>{item.observation.message}</p>)}
    {evidence.filter(e => e.observation.ruleId?.startsWith('axe.') &&
      !e.observation.ruleId.endsWith('.coverage')).map(item =>
      <p key={item.id}><strong>{item.observation.ruleId}</strong>: {item.observation.message ?? 'Rule violation; see linked evidence and report.'}</p>)}
    {evidence.filter(e => e.observation.ruleId?.startsWith('seo.') &&
      !e.observation.ruleId.endsWith('.coverage')).map(item =>
      <p key={item.id}><strong>{item.observation.ruleId}</strong>: {item.observation.message ?? 'Rule violation; see linked evidence and report.'}</p>)}
  </div>;
}
