import { useEffect, useState } from 'react';
import type { PlatformOrganization } from '@parakh/contracts';
import { Button, Card, Notice } from '@parakh/ui';
import { api, ApiError, errorMessage } from './api';
import MemberManagement from './MemberManagement';

type Member = {
  userId: string;
  name: string;
  email: string | null;
  role: PlatformOrganization['role'];
};

type MembersResponse = {
  members: Member[];
  truncated: boolean;
};

type MembersState =
  | { status: 'loading' }
  | { status: 'ready'; data: MembersResponse }
  | { status: 'error'; message: string };

type MembersPanelProps = {
  organization: PlatformOrganization;
};

export default function MembersPanel({ organization }: MembersPanelProps) {
  const [state, setState] = useState<MembersState>({
    status: 'loading',
  });
  const [refreshKey, setRefreshKey] = useState(0);

  const canReadMembers =
    organization.role === 'owner' || organization.role === 'admin';

  useEffect(() => {
    if (!canReadMembers) return;

    // Cancel obsolete requests when switching organizations or leaving the page.
    const controller = new AbortController();

    setState({ status: 'loading' });

    async function loadMembers() {
      try {
        const data = await api<MembersResponse>(
          `/organizations/${encodeURIComponent(organization.id)}/members`,
          { signal: controller.signal },
        );

        if (!controller.signal.aborted) {
          setState({ status: 'ready', data });
        }
      } catch (error) {
        if (controller.signal.aborted) return;

        let message = errorMessage(error);

        if (error instanceof ApiError) {
          if (error.status === 401) {
            message =
              'Your session has expired. Select Refresh access to sign in again.';
          } else if (error.status === 403 || error.status === 404) {
            message =
              'You no longer have access to this member list. Select Refresh access to update your permissions.';
          }
        }

        setState({ status: 'error', message });
      }
    }

    void loadMembers();

    return () => controller.abort();
  }, [organization.id, canReadMembers, refreshKey]);

  return (
    <Card>
      <div className="members-header">
        <div>
          <p className="eyebrow">Workspace access</p>
          <h2>Organization members</h2>
          <p className="muted">{organization.name}</p>
        </div>

        {canReadMembers && (
          <Button
            variant="secondary"
            disabled={state.status === 'loading'}
            onClick={() => {
              setState({ status: 'loading' });
              setRefreshKey((value) => value + 1);
            }}
          >
            Refresh members
          </Button>
        )}
      </div>

      {!canReadMembers ? (
        <Notice tone="info">
          Only organization owners and admins can view the member list.
        </Notice>
      ) : state.status === 'loading' ? (
        <p className="muted" role="status">
          Loading members…
        </p>
      ) : state.status === 'error' ? (
        <Notice>{state.message}</Notice>
      ) : (
        <>
          <p className="muted members-count" role="status">
            {state.data.members.length}{' '}
            {state.data.members.length === 1 ? 'member' : 'members'} shown
          </p>

          {state.data.members.length === 0 ? (
            <p className="muted">No members were returned.</p>
          ) : (
            <ul className="member-list" aria-label="Organization members">
              {state.data.members.map((member) => (
                <li className="member-row" key={member.userId}>
                  <div className="member-identity">
                    <p className="member-name">{member.name}</p>
                    <p className="member-email">
                      {member.email ?? 'Email unavailable'}
                    </p>
                  </div>

                  <span className="badge">{member.role}</span>
                </li>
              ))}
            </ul>
          )}

          {state.data.truncated && (
            <Notice tone="info">Only the first 100 members are shown.</Notice>
          )}
          <MemberManagement
            organization={organization}
            members={state.data.members}
            onChanged={() => {
              // Hide the old list and fetch the updated server state.
              setState({ status: 'loading' });
              setRefreshKey((value) => value + 1);
            }}
          />
        </>
      )}
    </Card>
  );
}
