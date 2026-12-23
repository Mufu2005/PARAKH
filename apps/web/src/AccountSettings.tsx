import { useState, type FormEvent } from 'react';
import type { PlatformSession } from '@parakh/contracts';
import { Button, Card, Field, Notice } from '@parakh/ui';
import { api, errorMessage } from './api';
import MfaPanel from './MfaPanel';

export default function AccountSettings({ user }: { user: PlatformSession['user'] }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  async function changePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const currentPassword = String(fields.get('currentPassword') ?? '');
    const newPassword = String(fields.get('newPassword') ?? '');
    const confirmPassword = String(fields.get('confirmPassword') ?? '');
    setMessage('');
    setError('');
    if (newPassword !== confirmPassword) {
      setError('The new passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      await api('/auth/password', {
        method: 'POST',
        body: { currentPassword, newPassword },
      });
      form.reset();
      setMessage('Password changed. Other sessions have been signed out.');
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <Card>
        <h2>Your account</h2>
        <dl className="account-details">
          <div><dt>Name</dt><dd>{user.name}</dd></div>
          <div><dt>Email</dt><dd>{user.email}</dd></div>
        </dl>
      </Card>
      <Card>
        <h2>Change password</h2>
        <p className="muted">Changing your password signs out your other sessions.</p>
        <form className="stack" onSubmit={(event) => void changePassword(event)}>
          <fieldset className="form-fields" disabled={busy}>
            <Field label="Current password" name="currentPassword" type="password" autoComplete="current-password" required />
            <Field label="New password" name="newPassword" type="password" autoComplete="new-password" minLength={15} maxLength={128} required />
            <Field label="Confirm new password" name="confirmPassword" type="password" autoComplete="new-password" minLength={15} maxLength={128} required />
            <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Change password'}</Button>
          </fieldset>
          {error && <Notice>{error}</Notice>}
          {message && <Notice tone="info">{message}</Notice>}
        </form>
      </Card>
      <Card>
        <MfaPanel />
      </Card>
    </div>
  );
}
