import { useState, type FormEvent } from 'react';
import type { PlatformOrganization } from '@parakh/contracts';
import { Button, Field, Notice } from '@parakh/ui';
import { api, ApiError, errorMessage } from './api';

type Role = PlatformOrganization['role'];
type EditableRole = Exclude<Role, 'owner'>;

type Member = {
  userId: string;
  name: string;
  email: string | null;
  role: Role;
};

type Props = {
  organization: PlatformOrganization;
  members: Member[];
  onChanged: () => void;
};

// Convert API failures into useful messages without exposing internal errors.
function managementError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) {
      return 'Your session has expired. Select Refresh access to sign in again.';
    }

    if (error.status === 403) {
      return 'This action is not permitted. Your access may have changed. Select Refresh access.';
    }
  }

  return errorMessage(error);
}

export default function MemberManagement({
  organization,
  members,
  onChanged,
}: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedUserId, setSelectedUserId] = useState('');
  const [nextRole, setNextRole] = useState<EditableRole>('viewer');

  const isOwner = organization.role === 'owner';
  const canManage = isOwner || organization.role === 'admin';

  // Owners can manage non-owner members.
  // Admins can manage only assessors and viewers.
  const editableMembers = members.filter((member) =>
    isOwner
      ? member.role !== 'owner'
      : member.role === 'assessor' || member.role === 'viewer',
  );

  const selectedMember = editableMembers.find(
    (member) => member.userId === selectedUserId,
  );

  const availableRoles: EditableRole[] = isOwner
    ? ['admin', 'assessor', 'viewer']
    : ['assessor', 'viewer'];

  // The API rechecks authorization for every write.
  if (!canManage) return null;

  async function addMember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;

    const form = event.currentTarget;
    const values = new FormData(form);

    setBusy(true);
    setError(null);

    try {
      await api(
        `/organizations/${encodeURIComponent(organization.id)}/members`,
        {
          method: 'POST',
          body: {
            email: String(values.get('email') ?? '').trim(),
            role: String(values.get('role') ?? 'viewer'),
          },
        },
      );

      form.reset();
      onChanged();
    } catch (caught) {
      setError(managementError(caught));
    } finally {
      setBusy(false);
    }
  }

  async function changeRole(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (busy || !selectedMember || selectedMember.role === nextRole) {
      return;
    }

    setBusy(true);
    setError(null);

    try {
      await api(
        `/organizations/${encodeURIComponent(organization.id)}/members/${encodeURIComponent(selectedMember.userId)}`,
        {
          method: 'PATCH',
          body: { role: nextRole },
        },
      );

      onChanged();
    } catch (caught) {
      setError(managementError(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="member-management">
      {error && <Notice>{error}</Notice>}

      <div className="management-grid">
        <form onSubmit={addMember}>
          <h3>Add a member</h3>
          <p className="muted management-help">
            Enter the email of an existing PARAKH account.
          </p>

          <fieldset className="form-fields" disabled={busy}>
            <Field
              label="Account email"
              name="email"
              type="email"
              autoComplete="off"
              maxLength={254}
              required
            />

            <label className="management-field">
              <span>Organization role</span>
              <select
                className="input"
                name="role"
                defaultValue="viewer"
                required
              >
                {availableRoles.map((role) => (
                  <option value={role} key={role}>
                    {role}
                  </option>
                ))}
              </select>
            </label>

            <Button type="submit">
              {busy ? 'Please wait…' : 'Add member'}
            </Button>
          </fieldset>
        </form>

        <form onSubmit={changeRole}>
          <h3>Change a role</h3>
          <p className="muted management-help">
            Only members you are permitted to manage appear here.
          </p>

          {editableMembers.length === 0 ? (
            <p className="muted">No editable members are available.</p>
          ) : (
            <fieldset className="form-fields" disabled={busy}>
              <label className="management-field">
                <span>Member</span>
                <select
                  className="input"
                  value={selectedUserId}
                  required
                  onChange={(event) => {
                    const userId = event.target.value;
                    const member = editableMembers.find(
                      (item) => item.userId === userId,
                    );

                    setSelectedUserId(userId);
                    setError(null);

                    if (member && member.role !== 'owner') {
                      setNextRole(member.role);
                    }
                  }}
                >
                  <option value="">Select a member</option>

                  {editableMembers.map((member) => (
                    <option key={member.userId} value={member.userId}>
                      {member.name} — {member.email ?? member.userId}
                    </option>
                  ))}
                </select>
              </label>

              <label className="management-field">
                <span>New role</span>
                <select
                  className="input"
                  value={nextRole}
                  disabled={!selectedMember}
                  onChange={(event) =>
                    setNextRole(event.target.value as EditableRole)
                  }
                >
                  {availableRoles.map((role) => (
                    <option value={role} key={role}>
                      {role}
                    </option>
                  ))}
                </select>
              </label>

              <Button
                type="submit"
                disabled={!selectedMember || selectedMember.role === nextRole}
              >
                {busy ? 'Please wait…' : 'Save role'}
              </Button>
            </fieldset>
          )}
        </form>
      </div>
    </div>
  );
}
