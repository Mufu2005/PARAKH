import { useEffect, useState, type FormEvent } from 'react';
import { Button, Field, Notice } from '@parakh/ui';
import { api, errorMessage } from './api';
import './mfa-panel.css';

interface Status { enabled: boolean; recoveryCodesRemaining: number }
interface Setup { secret: string; otpauthUrl: string; expiresInSeconds: number }

export default function MfaPanel() {
  const [status, setStatus] = useState<Status | null>(null);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    let active = true;
    void api<Status>('/auth/mfa').then((data) => {
      if (active) setStatus(data);
    }).catch((failure) => {
      if (active) setError(errorMessage(failure));
    });
    return () => { active = false; };
  }, []);

  async function begin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError(''); setMessage('');
    try {
      setSetup(await api<Setup>('/auth/mfa/setup', {
        method: 'POST', body: { password },
      }));
      setPassword('');
    } catch (failure) { setError(errorMessage(failure)); }
    finally { setBusy(false); }
  }

  async function enable(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const result = await api<{ recoveryCodes: string[] }>('/auth/mfa/enable', {
        method: 'POST', body: { code },
      });
      setRecovery(result.recoveryCodes);
      setStatus({
        enabled: true,
        recoveryCodesRemaining: result.recoveryCodes.length,
      });
      setSetup(null); setCode('');
    } catch (failure) { setError(errorMessage(failure)); }
    finally { setBusy(false); }
  }

  async function disable(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError(''); setMessage('');
    try {
      await api('/auth/mfa/disable', {
        method: 'POST', body: { password, code },
      });
      setStatus({ enabled: false, recoveryCodesRemaining: 0 });
      setRecovery(null); setPassword(''); setCode('');
      setMessage('Two-factor authentication is disabled.');
    } catch (failure) { setError(errorMessage(failure)); }
    finally { setBusy(false); }
  }

  return (
    <section className="mfa-panel" aria-labelledby="mfa-title">
      <div className="mfa-panel__heading">
        <div>
          <h2 id="mfa-title">Two-factor authentication</h2>
          <p className="muted">
            Add an authenticator app to protect your account when you sign in.
          </p>
        </div>
        {status && (
          <span className="mfa-panel__status">
            <span className="mfa-panel__dot" aria-hidden="true" />
            {status.enabled ? 'Enabled' : 'Off'}
          </span>
        )}
      </div>

      {status === null && !error && (
        <p role="status" className="muted">Loading security settings…</p>
      )}

      {status?.enabled && (
        <div className="mfa-panel__content">
          <p className="mfa-panel__summary">
            Recovery codes remaining: <strong>{status.recoveryCodesRemaining}</strong>
          </p>

          {recovery && (
            <div className="mfa-panel__codes" role="status">
              <strong>Save these recovery codes now.</strong>
              <p>They are shown only once. Each code can be used once.</p>
              <pre>{recovery.join('\n')}</pre>
              <Button variant="secondary" onClick={() => setRecovery(null)}>
                I saved my codes
              </Button>
            </div>
          )}

          <div className="mfa-panel__divider" />
          <h3>Turn off 2FA</h3>
          <p className="muted">Confirm with your password and a code.</p>

          <form className="stack" onSubmit={(event) => void disable(event)}>
            <fieldset className="form-fields" disabled={busy}>
              <Field
                label="Current password"
                name="mfaDisablePassword"
                type="password"
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="current-password"
              />
              <Field
                label="Authenticator code or recovery code"
                name="mfaDisableCode"
                required
                value={code}
                onChange={(event) => setCode(event.target.value)}
                autoComplete="one-time-code"
              />
              <div className="mfa-panel__actions">
                <Button variant="secondary" type="submit" disabled={busy}>
                  {busy ? 'Please wait…' : 'Disable 2FA'}
                </Button>
              </div>
            </fieldset>
          </form>
        </div>
      )}

      {status && !status.enabled && setup && (
        <div className="mfa-panel__content">
          <p>Add this secret to your authenticator app:</p>
          <div className="mfa-panel__secret">
            <code>{setup.secret}</code>
          </div>

          <p className="muted">If your app accepts setup links, use this one:</p>
          <div className="mfa-panel__secret">
            <code>{setup.otpauthUrl}</code>
          </div>

          <p className="muted">
            Enter its current six-digit code within{' '}
            {Math.ceil(setup.expiresInSeconds / 60)} minutes.
          </p>

          <form className="stack" onSubmit={(event) => void enable(event)}>
            <fieldset className="form-fields" disabled={busy}>
              <Field
                label="Authenticator code"
                name="mfaSetupCode"
                required
                inputMode="numeric"
                pattern="[0-9]{6}"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                autoComplete="one-time-code"
              />
              <div className="mfa-panel__actions">
                <Button type="submit" disabled={busy}>
                  {busy ? 'Please wait…' : 'Confirm and enable 2FA'}
                </Button>
              </div>
            </fieldset>
          </form>
        </div>
      )}

      {status && !status.enabled && !setup && (
        <div className="mfa-panel__content">
          <p className="muted">
            You will receive one-use recovery codes when setup is complete.
          </p>

          <form className="stack" onSubmit={(event) => void begin(event)}>
            <fieldset className="form-fields" disabled={busy}>
              <Field
                label="Current password"
                name="mfaSetupPassword"
                type="password"
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="current-password"
              />
              <div className="mfa-panel__actions">
                <Button type="submit" disabled={busy}>
                  {busy ? 'Please wait…' : 'Set up 2FA'}
                </Button>
              </div>
            </fieldset>
          </form>
        </div>
      )}

      {error && <Notice>{error}</Notice>}
      {message && <Notice tone="info">{message}</Notice>}
    </section>
  );
}