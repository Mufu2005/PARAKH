import { useEffect, useState, type FormEvent } from 'react';
import { api, errorMessage } from './api';
import AuditCoveragePanel from './AuditCoveragePanel';
interface Snapshot {
  state: string;
  attempt: number;
  runId: string | null;
  events: { reason: string }[];
}
interface Finding {
  id: string;
  title: string;
  evidence: { evidenceId: string }[];
}
interface Evidence {
  id: string;
  observation: {
    kind: string;
    ruleId?: string;
    message?: string;
    metric?: string;
    value?: number;
    unit?: string;
  };
  artifactIds: string[];
}
interface Artifact {
  id: string;
  sha256: string;
  sizeBytes: number;
}
export function LocalAssessmentPanel({
  base,
  assessmentId,
  canStart,
  draft,
  onState,
}: {
  base: string;
  assessmentId: string;
  canStart: boolean;
  draft: boolean;
  onState: (id: string, state: string) => void;
}) {
  const [runnerId, setRunner] = useState(''),
    [targetId, setTarget] = useState('');
  const [url, setUrl] = useState(''),
    [command, setCommand] = useState('ui.discover');
  const [definitionText, setDefinitionText] = useState(''),
    [writeAuthorization, setWriteAuthorization] = useState(false);
  const [code, setCode] = useState(''),
    [ticket, setTicket] = useState('');
  const [token, setToken] = useState(''),
    [port, setPort] = useState('3107');
  const [open, setOpen] = useState(false),
    [tick, reload] = useState(0);
  const [localExists, setLocalExists] = useState(false);
  const [data, setData] = useState<Snapshot | null>(null),
    [error, setError] = useState('');
  const [busy, setBusy] = useState(false),
    [findings, setFindings] = useState<Finding[]>([]);
  const [connected, setConnected] = useState(false);
  const [evidence, setEvidence] = useState<Evidence[]>([]),
    [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const orgPath = base.match(/^\/organizations\/[a-f0-9]{24}/i)?.[0] ?? '';
  useEffect(() => {
    if (!draft || !orgPath) return;
    const controller = new AbortController();
    void api<{ items: { runnerId: string }[] }>(orgPath + '/local-runners', {
      signal: controller.signal,
    })
      .then((result) => {
        if (!controller.signal.aborted) setConnected(result.items.length > 0);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [draft, orgPath]);
  async function connect() {
    setBusy(true);
    setError('');
    try {
      await api(orgPath + '/local-runners/auto-connect', {
        method: 'POST',
        body: { port: 3107 },
      });
      setConnected(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  async function startSeo() {
    setBusy(true);
    setError('');
    try {
      await api(base + '/local-job', {
        method: 'POST',
        body: { auto: true, command: 'seo.crawl' },
      });
      setLocalExists(true);
      setOpen(true);
      reload((n) => n + 1);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (draft) return;
    const controller = new AbortController();
    void api<Snapshot>(base + '/local-job', { signal: controller.signal })
      .then(() => {
        if (!controller.signal.aborted) setLocalExists(true);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [draft, base]);
  async function issueTicket(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const answer = await api<{ ticket: string }>(
        orgPath + '/runner-pairing/tickets',
        { method: 'POST', body: { code } },
      );
      setTicket(answer.ticket);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  async function register(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api(orgPath + '/local-runners', {
        method: 'POST',
        body: { runnerId, token, port: Number(port) },
      });
      setToken('');
      setTicket('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    let stream: EventSource | undefined;
    const fail = (e: unknown) => {
      if (!controller.signal.aborted) setError(errorMessage(e));
    };
    async function display(s: Snapshot) {
      if (controller.signal.aborted) return;
      setData(s);
      onState(assessmentId, s.state);
      if (s.runId && s.state === 'completed') {
        const path = base + '/data/runs/' + s.runId + '/';
        const [f, e, a] = await Promise.all([
          api<{ items: Finding[] }>(path + 'findings', {
            signal: controller.signal,
          }),
          api<{ items: Evidence[] }>(path + 'evidence', {
            signal: controller.signal,
          }),
          api<{ items: Artifact[] }>(path + 'artifacts', {
            signal: controller.signal,
          }),
        ]);
        if (!controller.signal.aborted) {
          setFindings(f.items);
          setEvidence(e.items);
          setArtifacts(a.items);
        }
      }
    }
    void (async () => {
      const first = await api<Snapshot>(base + '/local-job', {
        signal: controller.signal,
      });
      await display(first);
      if (
        controller.signal.aborted ||
        ['completed', 'failed', 'cancelled'].includes(first.state)
      )
        return;
      stream = new EventSource('/v1' + base + '/local-job/events');
      stream.onmessage = (event) => {
        const next: Snapshot = JSON.parse(event.data);
        if (['completed', 'failed', 'cancelled'].includes(next.state))
          stream?.close();
        void display(next).catch(fail);
      };
      stream.onerror = () => {
        stream?.close();
        fail(
          new Error(
            'Progress stream interrupted. Refresh progress to reconnect.',
          ),
        );
      };
    })().catch(fail);
    return () => {
      controller.abort();
      stream?.close();
    };
  }, [open, tick, base, assessmentId, onState]);
  async function start(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const definition =
        command === 'ui.test'
          ? (JSON.parse(definitionText) as unknown)
          : undefined;
      await api(base + '/local-job', {
        method: 'POST',
        body: {
          runnerId,
          targetId,
          command,
          url,
          ...(definition ? { definition } : {}),
          ...(writeAuthorization ? { writeAuthorization: true } : {}),
        },
      });
      setLocalExists(true);
      setOpen(true);
      reload((n) => n + 1);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  async function cancel() {
    setBusy(true);
    setError('');
    try {
      await api(base + '/local-job/cancel', { method: 'POST', body: {} });
      reload((n) => n + 1);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section>
      <h4>Local runner</h4>
      {draft && canStart && (
        <div className="stack">
          <p>
            {connected
              ? 'Runner connected. Your approved target scope will sync when you start.'
              : 'Open the PARAKH Runner app, then connect it here.'}
          </p>
          <button disabled={busy} onClick={() => void connect()}>
            {connected
              ? 'Connect a different local runner'
              : 'Connect local runner'}
          </button>
          {connected && (
            <button disabled={busy} onClick={() => void startSeo()}>
              Run SEO crawl
            </button>
          )}
        </div>
      )}
      {draft && canStart && (
        <details>
          <summary>Advanced manual runner setup (owner/admin)</summary>
          <p>
            Start the local runner and copy its one-time code from the terminal.
          </p>
          <form className="stack" onSubmit={(e) => void issueTicket(e)}>
            <label>
              One-time runner code{' '}
              <input
                required
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </label>
            <button disabled={busy}>Create organization pairing ticket</button>
          </form>
          {ticket && (
            <p>
              Use this one-time ticket with the runner /pair endpoint within
              five minutes: <code>{ticket}</code>
            </p>
          )}
          <p>
            After pairing, register its runner ID and bearer token. The token is
            encrypted by the API.
          </p>
          <form className="stack" onSubmit={(e) => void register(e)}>
            <label>
              Runner ID{' '}
              <input
                required
                value={runnerId}
                onChange={(e) => setRunner(e.target.value)}
              />
            </label>
            <label>
              Runner token{' '}
              <input
                required
                type="password"
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
            </label>
            <label>
              Runner control port{' '}
              <input
                required
                type="number"
                min="1"
                max="65535"
                value={port}
                onChange={(e) => setPort(e.target.value)}
              />
            </label>
            <button disabled={busy}>Register runner</button>
          </form>
        </details>
      )}
      {draft && canStart && (
        <form className="stack" onSubmit={(e) => void start(e)}>
          <label>
            Registered runner ID{' '}
            <input
              required
              value={runnerId}
              onChange={(e) => setRunner(e.target.value)}
            />
          </label>
          <label>
            Runner target ID{' '}
            <input
              required
              value={targetId}
              onChange={(e) => setTarget(e.target.value)}
            />
          </label>
          <label>
            Approved local URL{' '}
            <input
              required
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </label>
          <label>
            Runner command{' '}
            <select
              value={command}
              onChange={(e) => setCommand(e.target.value)}
            >
              {[
                'ui.discover',
                'ui.test',
                'seo.crawl',
                'audit.lighthouse',
                'audit.axe',
                'accessibility.static',
                'seo.static',
                'security.headers',
                'performance.response',
                'ui.static',
                'api.get',
                'http.head',
                'crawl.static',
              ].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          {['audit.axe', 'audit.lighthouse'].includes(command) && (
            <p className="muted">
              Automated accessibility testing gives partial coverage. It does
              not certify WCAG conformance. Manual review is required.
            </p>
          )}
          {command === 'ui.test' && (
            <>
              <label>
                Validated test definition (JSON){' '}
                <textarea
                  required
                  rows={7}
                  value={definitionText}
                  onChange={(e) => setDefinitionText(e.target.value)}
                  placeholder={JSON.stringify({
                    id: 'heading',
                    assertions: [
                      {
                        type: 'visible',
                        locator: {
                          by: 'role',
                          role: 'heading',
                          value: 'Welcome',
                        },
                        expected: true,
                      },
                    ],
                  })}
                />
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={writeAuthorization}
                  onChange={(e) => setWriteAuthorization(e.target.checked)}
                />
                I explicitly authorize the write actions and request methods
                listed in this test definition on this approved non-production
                target.
              </label>
            </>
          )}
          <button disabled={busy}>Run local assessment</button>
        </form>
      )}
      {(localExists || data) && (
        <button
          onClick={() => {
            setOpen(!open);
            setError('');
            reload((n) => n + 1);
          }}
        >
          {open ? 'Hide local progress' : 'View local progress'}
        </button>
      )}
      {open && data && (
        <div aria-live="polite">
          <p>
            Local runner · {data.state} · Attempt {data.attempt}
          </p>
          <ol>
            {data.events.map((e, i) => (
              <li key={i}>{e.reason}</li>
            ))}
          </ol>
          {canStart && ['queued', 'running'].includes(data.state) && (
            <button disabled={busy} onClick={() => void cancel()}>
              Cancel local job
            </button>
          )}
          {findings.map((f) => (
            <p key={f.id}>
              {f.title} · Evidence{' '}
              {f.evidence.map((e) => e.evidenceId).join(', ')}
            </p>
          ))}
          <AuditCoveragePanel evidence={evidence} />
          {evidence.map((e) => (
            <p key={e.id}>
              Evidence {e.id} ·{' '}
              {e.observation.metric
                ? e.observation.metric +
                  ': ' +
                  e.observation.value +
                  ' ' +
                  e.observation.unit
                : e.observation.ruleId
                  ? e.observation.ruleId +
                    (e.observation.message ? ': ' + e.observation.message : '')
                  : e.observation.kind}{' '}
              · Artifact IDs {e.artifactIds.join(', ')}
            </p>
          ))}
          {artifacts.map((a) => (
            <p key={a.id}>
              Artifact {a.id} · SHA-256 {a.sha256} · {a.sizeBytes} bytes
            </p>
          ))}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
