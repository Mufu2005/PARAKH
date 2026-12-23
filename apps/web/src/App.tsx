import { useEffect, useState, type FormEvent } from 'react';
import type { PlatformSession } from '@parakh/contracts';
import { Button, Card, Field, Notice, Page } from '@parakh/ui';

import ProjectWorkspace, { OrganizationActions } from './ProjectWorkspace';
import MembersPanel from './MembersPanel';
import BillingPanel, { BillingAdmin } from './BillingPanel';
import { api, ApiError, errorMessage } from './api';
import AccountSettings from './AccountSettings';

import './workspace-nav.css';

type SessionState =
  | { status: 'loading' }
  | { status: 'guest' }
  | {
      status: 'authenticated';
      data: PlatformSession;
    }
  | {
      status: 'error';
      message: string;
    };

type WorkspaceView =
  | 'overview'
  | 'projects'
  | 'billing'
  | 'team'
  | 'review'
  | 'account';

const viewContent: Record<
  WorkspaceView,
  { title: string; description: string }
> = {
  overview: {
    title: 'Workspace overview',
    description: 'Manage your account and organizations from one place.',
  },
  projects: {
    title: 'Projects',
    description:
      'Organize projects, configure authorized targets and manage assessment drafts.',
  },
  billing: {
    title: 'Plans & billing',
    description: 'Manage your subscription, invoices and simulated payments.',
  },
  team: {
    title: 'Your team',
    description: 'View organization members and manage permitted access.',
  },
  account: {
    title: 'Account settings',
    description: 'Manage your profile, password and two-factor authentication.',
  },
  review: {
    title: 'Payment review',
    description:
      'Review submitted receipts and record independent payment verification.',
  },
};

// Hash navigation supports refresh and browser Back/Forward
// without introducing a routing dependency.
function readView(): WorkspaceView {
  const value = window.location.hash.slice(1);

  switch (value) {
    case 'projects':
    case 'billing':
    case 'team':
    case 'review':
    case 'account':
      return value;

    default:
      return 'overview';
  }
}

function Brand() {
  return (
    <div className="brand">
      <span className="brand-mark" aria-hidden="true">
        P
      </span>
      <span>PARAKH</span>
    </div>
  );
}

function AuthForm({ onSuccess }: { onSuccess: () => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [challenge, setChallenge] = useState('');
  const [mfaCode, setMfaCode] = useState('');

  const registering = mode === 'register';

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (busy) return;

    const form = event.currentTarget;
    const values = new FormData(form);

    const credentials = {
      email: String(values.get('email') ?? ''),
      password: String(values.get('password') ?? ''),
    };

    const body = registering
      ? {
          ...credentials,
          name: String(values.get('name') ?? ''),
          organizationName: String(values.get('organizationName') ?? ''),
        }
      : credentials;

    setBusy(true);
    setError('');

    try {
      const response = await api<{
        mfaRequired?: boolean;
        challenge?: string;
      }>(`/auth/${mode}`, {
        method: 'POST',
        body,
      });

      form.reset();

      if (response.mfaRequired && response.challenge) {
        setChallenge(response.challenge);
      } else {
        onSuccess();
      }
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  async function verifyMfa(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (busy) return;

    setBusy(true);
    setError('');

    try {
      await api('/auth/mfa/verify', {
        method: 'POST',
        body: { challenge, code: mfaCode },
      });

      setChallenge('');
      setMfaCode('');
      onSuccess();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-layout">
      <section className="intro">
        <Brand />
        <p className="eyebrow">YOUR TEAM. ONE WORKSPACE.</p>
        <h1>A clear starting point for better software.</h1>
        <p className="intro-copy">
          Bring your team together, organize access, and build your quality
          assessment workspace.
        </p>
      </section>

      <Card>
        <p className="eyebrow">GET STARTED</p>
        <h2>
          {challenge
            ? 'Verify your sign-in'
            : registering
              ? 'Create your account'
              : 'Welcome back'}
        </h2>

        <p className="muted">
          {registering
            ? 'Create your account. You can optionally create a new organization.'
            : 'Sign in to continue to your account.'}
        </p>

        {challenge ? (
          <form onSubmit={verifyMfa} className="stack">
            <p>Enter your authenticator code or a recovery code.</p>

            <Field
              label="Verification code"
              name="mfaCode"
              value={mfaCode}
              onChange={(event) => setMfaCode(event.target.value)}
              autoComplete="one-time-code"
              required
            />

            <Button type="submit" disabled={busy}>
              {busy ? 'Verifying…' : 'Verify and sign in'}
            </Button>

            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setChallenge('');
                setMfaCode('');
                setError('');
              }}
            >
              Start over
            </Button>

            {error && <Notice>{error}</Notice>}
          </form>
        ) : (
          <form key={mode} onSubmit={submit} className="stack">
            <fieldset disabled={busy} className="form-fields">
              {registering && (
                <>
                  <Field
                    label="Full name"
                    name="name"
                    autoComplete="name"
                    minLength={2}
                    maxLength={80}
                    required
                  />

                  <Field
                    label="Organization name (optional)"
                    name="organizationName"
                    type="text"
                    maxLength={100}
                    hint="Leave blank if an existing organization will add you."
                  />
                </>
              )}

              <Field
                label="Email address"
                name="email"
                type="email"
                autoComplete="email"
                maxLength={254}
                required
              />

              <Field
                label="Password"
                name="password"
                type="password"
                autoComplete={
                  registering ? 'new-password' : 'current-password'
                }
                minLength={registering ? 15 : 1}
                maxLength={128}
                required
              />

              {registering && (
                <p className="muted form-hint">
                  Use a passphrase of 15–128 characters.
                </p>
              )}

              <Button type="submit" disabled={busy}>
                {busy
                  ? 'Please wait…'
                  : registering
                    ? 'Create account'
                    : 'Sign in'}
              </Button>
            </fieldset>

            {error && <Notice>{error}</Notice>}
          </form>
        )}

        {!challenge && (
          <div className="auth-switch">
            <span className="muted">
              {registering
                ? 'Already have an account?'
                : 'New to PARAKH?'}
            </span>

            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setMode(registering ? 'login' : 'register');
                setError('');
              }}
            >
              {registering ? 'Sign in instead' : 'Create an account'}
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
}

function Dashboard({
  session,
  onLogout,
  onRefresh,
}: {
  session: PlatformSession;
  onLogout: () => void;
  onRefresh: () => void;
}) {
  const [view, setView] = useState<WorkspaceView>(readView);

  const [selectedId, setSelectedId] = useState(
    session.organizations[0]?.id ?? '',
  );

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reviewer, setReviewer] = useState<boolean | null>(null);
  const [capabilityError, setCapabilityError] = useState('');

  const organization =
    session.organizations.find((item) => item.id === selectedId) ??
    session.organizations[0];

  const content = viewContent[view];

  useEffect(() => {
    function handleHashChange() {
      setView(readView());
    }

    window.addEventListener('hashchange', handleHashChange);

    return () =>
      window.removeEventListener('hashchange', handleHashChange);
  }, []);

  // This controls navigation visibility only.
  // The API enforces reviewer permission independently.
  useEffect(() => {
    const controller = new AbortController();

    void api<{ reviewer: boolean }>('/billing/capabilities', {
      signal: controller.signal,
    })
      .then((result) => {
        if (!controller.signal.aborted) {
          setReviewer(result.reviewer);
        }
      })
      .catch((failure) => {
        if (!controller.signal.aborted) {
          setReviewer(false);
          setCapabilityError(errorMessage(failure));
        }
      });

    return () => controller.abort();
  }, []);

  async function logout() {
    if (busy) return;

    setBusy(true);
    setError('');

    try {
      await api<void>('/auth/logout', {
        method: 'POST',
        body: {},
      });

      window.location.hash = 'overview';
      onLogout();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  const navigation: Array<{
    id: WorkspaceView;
    label: string;
  }> = [
    { id: 'overview', label: 'Overview' },
    { id: 'projects', label: 'Projects' },
    { id: 'billing', label: 'Billing' },
    { id: 'team', label: 'Team' },
    { id: 'account', label: 'Account settings' },
  ];

  if (reviewer) {
    navigation.push({
      id: 'review',
      label: 'Review',
    });
  }

  const needsOrganization =
    view === 'projects' || view === 'billing' || view === 'team';

  return (
    <div className="workspace">
      <header className="topbar workspace-header">
        <Brand />

        <div className="toolbar">
          <Button
            variant="secondary"
            disabled={busy}
            onClick={onRefresh}
          >
            Refresh access
          </Button>

          <Button disabled={busy} onClick={() => void logout()}>
            {busy ? 'Signing out…' : 'Sign out'}
          </Button>
        </div>
      </header>

      <div className="workspace-nav-wrap">
        <nav
          className="workspace-nav"
          aria-label="Workspace navigation"
        >
          {navigation.map((item) => (
            <a
              key={item.id}
              className="workspace-nav__link"
              href={`#${item.id}`}
              aria-current={
                view === item.id ? 'page' : undefined
              }
            >
              {item.label}
            </a>
          ))}
        </nav>
      </div>

      {error && <Notice>{error}</Notice>}

      <div className="workspace-context">
        <div className="workspace-context__identity">
          <p className="workspace-context__name">
            {organization?.name ?? 'Personal account'}
          </p>

          {organization && (
            <span className="badge">{organization.role}</span>
          )}
        </div>

        {organization && (
          <div className="workspace-context__selector">
            <label htmlFor="organization">Organization</label>

            <select
              id="organization"
              className="input"
              value={organization.id}
              onChange={(event) =>
                setSelectedId(event.target.value)
              }
            >
              {session.organizations.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      <section className="welcome workspace-page-heading">
        <p className="eyebrow">PARAKH / {view}</p>
        <h1>{content.title}</h1>
        <p className="muted">{content.description}</p>
      </section>

      <div className="workspace-view">
        {view === 'overview' && (
          <>
            <div className="dashboard-grid">
              <Card>
                <h2>Your account</h2>

                <dl className="account-details">
                  <div>
                    <dt>Name</dt>
                    <dd>{session.user.name}</dd>
                  </div>
                  <div>
                    <dt>Email</dt>
                    <dd>{session.user.email}</dd>
                  </div>
                  <div>
                    <dt>Organizations</dt>
                    <dd>{session.organizations.length}</dd>
                  </div>
                </dl>
              </Card>

              <Card>
                <h2>Your organization</h2>

                {organization ? (
                  <div className="stack">
                    <h3>{organization.name}</h3>
                    <p>Your role: {organization.role}</p>
                    <p className="muted">
                      Use the navigation above to manage
                      projects, billing and team access.
                    </p>
                  </div>
                ) : (
                  <div className="stack">
                    <Notice tone="info">
                      You do not belong to an organization yet.
                    </Notice>

                    <p className="muted">
                      Create an organization below, or ask an
                      existing organization owner or admin to add
                      your registered email.
                    </p>

                    <p className="muted">
                      After joining, select Refresh access.
                    </p>
                  </div>
                )}
              </Card>
            </div>

            <div className="workspace-overview-actions">
              <OrganizationActions
                key={organization?.id ?? 'none'}
                {...(organization ? { organization } : {})}
                onChanged={onRefresh}
              />
            </div>
          </>
        )}

        {needsOrganization && !organization && (
          <Card>
            <h2>Select an organization first</h2>
            <p>
              This section belongs to an organization. Create or
              join one before continuing.
            </p>
            <a href="#overview">Go to overview</a>
          </Card>
        )}

        {view === 'projects' && organization && (
          <ProjectWorkspace
            key={organization.id}
            organization={organization}
          />
        )}

        {view === 'billing' && organization && (
          <BillingPanel
            key={`${organization.id}:${organization.role}`}
            orgId={organization.id}
            role={organization.role}
          />
        )}

        {view === 'team' && organization && (
          <MembersPanel
            key={`${organization.id}:${organization.role}`}
            organization={organization}
          />
        )}

        {view === 'account' && (
          <AccountSettings user={session.user} />
        )}

        {view === 'review' && (
          <>
            {reviewer === null && (
              <p role="status">
                Checking reviewer access…
              </p>
            )}

            {reviewer === true && <BillingAdmin />}

            {reviewer === false && (
              <Notice>
                {capabilityError ||
                  'This account does not have platform billing reviewer access.'}
              </Notice>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export default function App() {
  const [state, setState] = useState<SessionState>({
    status: 'loading',
  });

  const [refreshKey, setRefreshKey] = useState(0);

  function refreshSession() {
    setState({ status: 'loading' });
    setRefreshKey((value) => value + 1);
  }

  useEffect(() => {
    const controller = new AbortController();

    async function restoreSession() {
      try {
        const session = await api<PlatformSession>('/auth/me', {
          signal: controller.signal,
        });

        if (!controller.signal.aborted) {
          setState({
            status: 'authenticated',
            data: session,
          });
        }
      } catch (failure) {
        if (controller.signal.aborted) return;

        if (failure instanceof ApiError && failure.status === 401) {
          setState({ status: 'guest' });
        } else {
          setState({
            status: 'error',
            message: errorMessage(failure),
          });
        }
      }
    }

    void restoreSession();

    return () => controller.abort();
  }, [refreshKey]);

  return (
    <Page>
      {state.status === 'loading' && (
        <div className="center-panel">
          <Brand />
          <p role="status">Opening your workspace…</p>
        </div>
      )}

      {state.status === 'error' && (
        <div className="center-panel stack">
          <Brand />
          <Notice>{state.message}</Notice>
          <Button onClick={refreshSession}>
            Try again
          </Button>
        </div>
      )}

      {state.status === 'guest' && (
        <AuthForm onSuccess={refreshSession} />
      )}

      {state.status === 'authenticated' && (
        <Dashboard
          session={state.data}
          onRefresh={refreshSession}
          onLogout={() => setState({ status: 'guest' })}
        />
      )}
    </Page>
  );
}