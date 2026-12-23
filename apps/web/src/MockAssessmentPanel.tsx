import { useEffect, useState } from 'react';
import { api, errorMessage } from './api';
import { LocalAssessmentPanel } from './LocalAssessmentPanel';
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
export function MockAssessmentPanel({
  base,
  canStart,
  draft,
  assessmentId,
  onState,
}: {
  assessmentId: string;
  onState: (id: string, state: string) => void;
  base: string;
  canStart: boolean;
  draft: boolean;
}) {
  const [refresh, reload] = useState(0);
  const [mockExists, setMockExists] = useState(false);
  const [open, show] = useState(false),
    [data, setData] = useState<Snapshot | null>(null),
    [findings, setFindings] = useState<Finding[]>([]),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    if (draft) return;
    const controller = new AbortController();
    void api<Snapshot>(base + '/mock-job', { signal: controller.signal })
      .then(() => { if (!controller.signal.aborted) setMockExists(true); })
      .catch(() => {});
    return () => controller.abort();
  }, [draft, base]);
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
      if (s.state === 'completed' && s.runId) {
        const page = await api<{ items: Finding[] }>(
          base + '/data/runs/' + s.runId + '/findings',
          { signal: controller.signal },
        );
        if (!controller.signal.aborted) setFindings(page.items);
      }
    }
    void (async () => {
      const first = await api<Snapshot>(base + '/mock-job', {
        signal: controller.signal,
      });
      await display(first);
      if (
        controller.signal.aborted ||
        ['completed', 'failed', 'cancelled'].includes(first.state)
      )
        return;
      stream = new EventSource('/v1' + base + '/mock-job/events');
      stream.onmessage = (e) => {
        const s: Snapshot = JSON.parse(e.data);
        if (['completed', 'failed', 'cancelled'].includes(s.state))
          stream?.close();
        void display(s).catch(fail);
      };
    })().catch(fail);
    return () => {
      controller.abort();
      stream?.close();
    };
  }, [open, base, refresh, assessmentId, onState]);
  async function command(cancel = false) {
    setBusy(true);
    setError('');
    try {
      await api(base + '/mock-job' + (cancel ? '/cancel' : ''), {
        method: 'POST',
        body: {},
      });
      setMockExists(true);
      show(true);
      reload((n) => n + 1);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      <LocalAssessmentPanel base={base} assessmentId={assessmentId} canStart={canStart} draft={draft} onState={onState} />
      {draft && canStart && !data && (
        <button disabled={busy} onClick={() => void command()}>
          Run mock assessment
        </button>
      )}
      {(mockExists || data) && (
        <button
          onClick={() => {
            setError('');
            show(!open);
          }}
        >
          {open ? 'Hide results' : 'View mock results'}
        </button>
      )}
      {open && data && (
        <div aria-live="polite">
          <p>
            Mock fixture · {data.state} · Attempt {data.attempt}
          </p>
          <ol>
            {data.events.map((e, i) => (
              <li key={i}>{e.reason}</li>
            ))}
          </ol>
          {canStart && ['running', 'queued'].includes(data.state) && (
            <button disabled={busy} onClick={() => void command(true)}>
              Cancel mock job
            </button>
          )}
          {findings.map((f) => (
            <p key={f.id}>
              {f.title} · Evidence{' '}
              {f.evidence.map((e) => e.evidenceId).join(', ')}
            </p>
          ))}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}