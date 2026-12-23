import { MockAssessmentPanel } from './MockAssessmentPanel';
import {
  useCallback,
  useEffect,
  useState,
  type FormEvent,
} from 'react';
import type {
  AssessmentView,
  PlatformOrganization,
  ProjectView,
  TargetConfiguration,
  TargetView,
} from '@parakh/contracts';
import { Button, Card, Field, Notice } from '@parakh/ui';
import { api, errorMessage } from './api';
import TargetEditor from './TargetEditor';

export function OrganizationActions({
  organization,
  onChanged,
}: {
  organization?: PlatformOrganization;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const manage =
    organization && ['owner', 'admin'].includes(organization.role);

  async function submit(
    e: FormEvent<HTMLFormElement>,
    update: boolean,
  ) {
    e.preventDefault();

    const form = e.currentTarget;
    const name = String(new FormData(form).get('name') ?? '');

    setBusy(true);
    setError('');

    try {
      await api(
        update
          ? `/organizations/${organization!.id}`
          : '/organizations',
        {
          method: update ? 'PATCH' : 'POST',
          body: { name },
        },
      );

      onChanged();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (
      !organization ||
      !window.confirm(
        `Delete ${organization.name}? Its projects must be removed first. All memberships will be removed.`,
      )
    )
      return;

    setBusy(true);
    setError('');

    try {
      await api(`/organizations/${organization.id}`, {
        method: 'DELETE',
      });

      onChanged();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <h2>Organization settings</h2>

      {error && <Notice>{error}</Notice>}

      <div className="management-grid">
        <form
          className="stack"
          onSubmit={(e) => void submit(e, false)}
        >
          <Field
            label="New organization name"
            name="name"
            minLength={2}
            maxLength={100}
            required
            disabled={busy}
          />
          <Button type="submit" disabled={busy}>
            Create organization
          </Button>
        </form>

        {manage && (
          <form
            className="stack"
            onSubmit={(e) => void submit(e, true)}
          >
            <Field
              label="Organization name"
              name="name"
              defaultValue={organization.name}
              minLength={2}
              maxLength={100}
              required
              disabled={busy}
            />
            <Button type="submit" disabled={busy}>
              Rename organization
            </Button>

            {organization.role === 'owner' && (
              <Button
                disabled={busy}
                variant="secondary"
                onClick={() => void remove()}
              >
                Delete organization
              </Button>
            )}
          </form>
        )}
      </div>
    </Card>
  );
}

export default function ProjectWorkspace({
  organization,
}: {
  organization: PlatformOrganization;
}) {
  const [selected, setSelected] = useState('');
  const [projects, setProjects] = useState<ProjectView[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);

  const manage = ['owner', 'admin'].includes(organization.role);
  const base = `/organizations/${organization.id}/projects`;

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);

    void api<{
      projects: ProjectView[];
      truncated: boolean;
    }>(base, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) {
          setProjects(data.projects);
          setTruncated(data.truncated);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setError(errorMessage(err));
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [base, refresh]);

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();

    const form = e.currentTarget;
    const values = new FormData(form);

    setBusy(true);
    setError('');

    try {
      const data = await api<{ project: ProjectView }>(base, {
        method: 'POST',
        body: {
          name: values.get('name'),
          description: values.get('description'),
        },
      });

      form.reset();
      setSelected(data.project.id);
      setRefresh((x) => x + 1);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (selected)
    return (
      <ProjectDetail
        key={selected}
        organization={organization}
        projectId={selected}
        onBack={() => {
          setSelected('');
          setRefresh((x) => x + 1);
        }}
      />
    );

  return (
    <Card>
      <div className="members-header">
        <h2>Projects</h2>

        <Button
          variant="secondary"
          onClick={() => {
            setError('');
            setRefresh((x) => x + 1);
          }}
        >
          Refresh projects
        </Button>
      </div>

      {error && <Notice>{error}</Notice>}

      {loading ? (
        <p role="status">Loading projects…</p>
      ) : (
        <ul className="member-list">
          {projects.map((p) => (
            <li className="member-row" key={p.id}>
              <div>
                <h3>{p.name}</h3>
                <p className="muted">{p.description}</p>
              </div>

              <Button
                variant="secondary"
                onClick={() => setSelected(p.id)}
              >
                Open project
              </Button>
            </li>
          ))}
        </ul>
      )}

      {!loading && !projects.length && (
        <p>No projects yet.</p>
      )}

      {truncated && (
        <Notice tone="info">
          The first 100 projects are shown.
        </Notice>
      )}

      {manage && (
        <form
          className="stack member-management"
          onSubmit={(e) => void create(e)}
        >
          <h3>Create project</h3>

          <fieldset className="form-fields" disabled={busy}>
            <Field
              label="Project name"
              name="name"
              minLength={2}
              maxLength={100}
              required
            />
            <Field
              label="Description"
              name="description"
              maxLength={2000}
            />
            <Button type="submit">
              Create project
            </Button>
          </fieldset>
        </form>
      )}
    </Card>
  );
}

function ProjectDetail({
  organization,
  projectId,
  onBack,
}: {
  organization: PlatformOrganization;
  projectId: string;
  onBack: () => void;
}) {
  const [data, setData] = useState<{
    project: ProjectView;
    targets: TargetView[];
    assessments: AssessmentView[];
    truncated: boolean;
  } | null>(null);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [editor, setEditor] =
    useState<TargetView | 'new' | null>(null);
  const [jobStates, setJobStates] =
    useState<Record<string, string>>({});
  const [detail, setDetail] =
    useState<AssessmentView | null>(null);

  const onJobState = useCallback(
    (id: string, state: string) =>
      setJobStates((old) =>
        old[id] === state
          ? old
          : { ...old, [id]: state },
      ),
    [],
  );

  const base =
    `/organizations/${organization.id}/projects/${projectId}`;

  const manage =
    ['owner', 'admin'].includes(organization.role);
  const assess = organization.role !== 'viewer';

  useEffect(() => {
    const controller = new AbortController();

    setLoading(true);
    setData(null);
    setDetail(null);

    void Promise.all([
      api<{ project: ProjectView }>(
        base,
        { signal: controller.signal },
      ),
      api<{
        targets: TargetView[];
        truncated: boolean;
      }>(
        `${base}/targets`,
        { signal: controller.signal },
      ),
      api<{
        assessments: AssessmentView[];
        truncated: boolean;
      }>(
        `${base}/assessments`,
        { signal: controller.signal },
      ),
    ])
      .then(([project, targets, assessments]) => {
        if (!controller.signal.aborted) {
          setData({
            ...project,
            targets: targets.targets,
            assessments: assessments.assessments,
            truncated:
              targets.truncated ||
              assessments.truncated,
          });
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setError(errorMessage(err));
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [base, refresh]);

  async function action(fn: () => Promise<unknown>) {
    if (busy) return;

    setBusy(true);
    setError('');

    try {
      await fn();
      setEditor(null);
      setRefresh((x) => x + 1);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function saveProject(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();

    const values = new FormData(e.currentTarget);

    void action(() =>
      api(base, {
        method: 'PATCH',
        body: {
          name: values.get('name'),
          description: values.get('description'),
        },
      }),
    );
  }

  function saveTarget(value: TargetConfiguration) {
    void action(() =>
      api(
        editor === 'new'
          ? `${base}/targets`
          : `${base}/targets/${(editor as TargetView).id}`,
        {
          method: editor === 'new' ? 'POST' : 'PATCH',
          body: value,
          ...(editor && editor !== 'new'
            ? { version: editor.version }
            : {}),
        },
      ),
    );
  }

  function approve(
    e: FormEvent<HTMLFormElement>,
    target: TargetView,
  ) {
    e.preventDefault();

    const values = new FormData(e.currentTarget);

    void action(() =>
      api(`${base}/targets/${target.id}/approval`, {
        method: 'POST',
        version: target.version,
        body: {
          evidenceRef: values.get('evidenceRef'),
          expiresAt: new Date(
            String(values.get('expiresAt')),
          ).toISOString(),
        },
      }),
    );
  }

  function createAssessment(
    e: FormEvent<HTMLFormElement>,
  ) {
    e.preventDefault();

    const values = new FormData(e.currentTarget);

    void action(() =>
      api(`${base}/assessments`, {
        method: 'POST',
        body: {
          name: values.get('name'),
          targetId: values.get('targetId'),
          mode: values.get('mode'),
        },
      }),
    );
  }

  return (
    <div className="stack">
      <div className="toolbar">
        <Button
          variant="secondary"
          disabled={busy}
          onClick={onBack}
        >
          Back to projects
        </Button>

        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => {
            setEditor(null);
            setError('');
            setRefresh((x) => x + 1);
          }}
        >
          Refresh project
        </Button>
      </div>

      {error && <Notice>{error}</Notice>}
      {loading && (
        <p role="status">Loading project…</p>
      )}

      {data && (
        <>
          <Card>
            <h2>{data.project.name}</h2>
            <p>{data.project.description}</p>

            {manage && (
              <form
                className="stack"
                onSubmit={saveProject}
              >
                <fieldset
                  className="form-fields"
                  disabled={busy}
                >
                  <Field
                    label="Project name"
                    name="name"
                    defaultValue={
                      data.project.name
                    }
                    minLength={2}
                    maxLength={100}
                    required
                  />

                  <Field
                    label="Description"
                    name="description"
                    defaultValue={
                      data.project.description
                    }
                    maxLength={2000}
                  />

                  <div className="toolbar">
                    <Button type="submit">
                      Save project
                    </Button>

                    <Button
                      variant="secondary"
                      onClick={() => {
                        if (
                          window.confirm(
                            'Delete this project? It must have no targets or assessment history.',
                          )
                        )
                          void action(async () => {
                            await api(base, {
                              method: 'DELETE',
                            });
                            onBack();
                          });
                      }}
                    >
                      Delete project
                    </Button>
                  </div>
                </fieldset>
              </form>
            )}
          </Card>

          <Card>
            <div className="members-header">
              <h2>Targets</h2>

              {manage && (
                <Button
                  disabled={busy}
                  onClick={() =>
                    setEditor('new')
                  }
                >
                  New target
                </Button>
              )}
            </div>

            {editor && (
              <TargetEditor
                key={
                  editor === 'new'
                    ? 'new'
                    : `${editor.id}:${editor.version}`
                }
                {...(editor === 'new'
                  ? {}
                  : { target: editor })}
                busy={busy}
                onSave={saveTarget}
                onCancel={() =>
                  setEditor(null)
                }
              />
            )}

            {!data.targets.length && (
              <p>No targets configured.</p>
            )}

            {data.targets.map((target) => (
              <article
                className="target-card"
                key={target.id}
              >
                <h3>{target.name}</h3>

                <p>
                  {target.kind} ·{' '}
                  {target.environment} ·{' '}
                  {target.accessTypes.join(', ')}
                </p>

                <p className="badge">
                  {target.approval &&
                  new Date(
                    target.approval.expiresAt,
                  ) > new Date()
                    ? 'Scope approved'
                    : 'Approval required'}
                </p>

                <ul>
                  {target.scope.map(
                    (scope, index) => (
                      <li key={index}>
                        <code>
                          {scope.scheme}://
                          {scope.host.includes(':')
                            ? `[${scope.host}]`
                            : scope.host}
                          :{scope.port}
                        </code>

                        <p>
                          Allowed:{' '}
                          {scope.pathPrefixes.join(
                            ', ',
                          )}{' '}
                          · Excluded:{' '}
                          {scope.excludedPaths.join(
                            ', ',
                          ) || 'None'}
                        </p>
                      </li>
                    ),
                  )}
                </ul>

                <ul>
                  {target.repositories.map(
                    (repository, index) => (
                      <li key={index}>
                        <code>
                          {repository.url}@
                          {repository.revision}
                        </code>

                        <p>
                          Paths:{' '}
                          {repository.paths.join(
                            ', ',
                          )}
                        </p>
                      </li>
                    ),
                  )}
                </ul>

                {target.approval && (
                  <p className="muted">
                    Approval expires{' '}
                    {new Date(
                      target.approval.expiresAt,
                    ).toLocaleString()}
                  </p>
                )}

                {manage && (
                  <>
                    <div className="toolbar">
                      <Button
                        disabled={busy}
                        variant="secondary"
                        onClick={() =>
                          setEditor(target)
                        }
                      >
                        Edit target
                      </Button>

                      <Button
                        disabled={busy}
                        variant="secondary"
                        onClick={() => {
                          if (
                            window.confirm(
                              `Delete ${target.name}? Targets with assessment history are protected.`,
                            )
                          )
                            void action(() =>
                              api(
                                `${base}/targets/${target.id}`,
                                {
                                  method:
                                    'DELETE',
                                  version:
                                    target.version,
                                },
                              ),
                            );
                        }}
                      >
                        Delete target
                      </Button>
                    </div>

                    <form
                      className="stack member-management"
                      onSubmit={(e) =>
                        approve(e, target)
                      }
                    >
                      <h4>
                        Record scope approval
                      </h4>

                      <p className="muted">
                        Confirm you have
                        permission for the
                        exact hosts, ports,
                        paths and repositories
                        above. This records
                        your attestation; it
                        does not verify
                        ownership automatically.
                      </p>

                      <fieldset
                        className="form-fields"
                        disabled={busy}
                      >
                        <Field
                          label="Permission evidence reference"
                          name="evidenceRef"
                          placeholder="evidence://permissions/client-agreement"
                          required
                          pattern="evidence://[a-zA-Z0-9/_-]{1,180}"
                        />

                        <Field
                          label="Expires at (local time, within 90 days)"
                          name="expiresAt"
                          type="datetime-local"
                          required
                        />

                        <Button type="submit">
                          Approve this scope
                        </Button>
                      </fieldset>
                    </form>
                  </>
                )}
              </article>
            ))}
          </Card>

          <Card>
            <h2>Assessments</h2>

            <Notice tone="info">
              Run the built-in heading
              fixture on a draft to view
              its evidence and finding.
            </Notice>

            {assess &&
              data.targets.length > 0 && (
                <form
                  className="stack member-management"
                  onSubmit={
                    createAssessment
                  }
                >
                  <fieldset
                    className="form-fields"
                    disabled={busy}
                  >
                    <Field
                      label="Assessment name"
                      name="name"
                      minLength={2}
                      maxLength={100}
                      required
                    />

                    <label className="field">
                      Target
                      <select
                        className="input"
                        name="targetId"
                        required
                      >
                        <option value="">
                          Select an approved
                          target
                        </option>

                        {data.targets
                          .filter(
                            (target) =>
                              target.approval &&
                              new Date(
                                target
                                  .approval
                                  .expiresAt,
                              ) >
                                new Date(),
                          )
                          .map(
                            (target) => (
                              <option
                                key={
                                  target.id
                                }
                                value={
                                  target.id
                                }
                              >
                                {
                                  target.name
                                }
                              </option>
                            ),
                          )}
                      </select>
                    </label>

                    <label className="field">
                      Assessment mode
                      <select
                        className="input"
                        name="mode"
                      >
                        <option value="black-box">
                          Black-box — runtime
                        </option>
                        <option value="white-box">
                          White-box —
                          repository
                        </option>
                        <option value="full">
                          Full — runtime and
                          repository
                        </option>
                      </select>
                    </label>

                    <Button type="submit">
                      Create assessment
                      draft
                    </Button>
                  </fieldset>
                </form>
              )}

            <ul className="member-list">
              {data.assessments.map(
                (assessment) => (
                  <li
                    className="member-row"
                    key={
                      assessment.id
                    }
                  >
                    <div>
                      <h3>
                        {
                          assessment.name
                        }
                      </h3>

                      <p>
                        {
                          assessment.mode
                        }{' '}
                        ·{' '}
                        <strong>
                          {jobStates[
                            assessment.id
                          ] ??
                            assessment.status}
                        </strong>
                      </p>
                    </div>

                    <div className="toolbar">
                      <MockAssessmentPanel
                        base={
                          base +
                          '/assessments/' +
                          assessment.id
                        }
                        assessmentId={
                          assessment.id
                        }
                        onState={
                          onJobState
                        }
                        canStart={
                          assess
                        }
                        draft={
                          (jobStates[
                            assessment.id
                          ] ??
                            assessment.status) ===
                          'draft'
                        }
                      />

                      <Button
                        variant="secondary"
                        onClick={() =>
                          setDetail(
                            assessment,
                          )
                        }
                      >
                        View details
                      </Button>

                      {assess &&
                        (jobStates[
                          assessment.id
                        ] ??
                          assessment.status) ===
                          'draft' && (
                          <Button
                            disabled={
                              busy
                            }
                            variant="secondary"
                            onClick={() =>
                              void action(
                                () =>
                                  api(
                                    `${base}/assessments/${assessment.id}/cancel`,
                                    {
                                      method:
                                        'POST',
                                      version:
                                        assessment.version,
                                    },
                                  ),
                              )
                            }
                          >
                            Cancel draft
                          </Button>
                        )}
                    </div>
                  </li>
                ),
              )}
            </ul>

            {!data.assessments.length && (
              <p>No assessments yet.</p>
            )}

            {detail && (
              <section className="target-card">
                <h3>
                  {detail.name}
                </h3>

                <p>
                  Status:{' '}
                  {detail.status}
                </p>

                <p>
                  Created:{' '}
                  {new Date(
                    detail.createdAt,
                  ).toLocaleString()}
                </p>

                <p>
                  Target:{' '}
                  {
                    detail.targetSnapshot
                      .name
                  }{' '}
                  · Revision{' '}
                  {
                    detail.targetSnapshot
                      .version
                  }
                </p>

                <p>
                  Mode: {detail.mode}
                </p>

                <p className="muted">
                  The target configuration
                  and approval were
                  captured when this draft
                  was created. Execution
                  will require fresh
                  authorization in a later
                  phase.
                </p>

                <Button
                  variant="secondary"
                  onClick={() =>
                    setDetail(null)
                  }
                >
                  Close details
                </Button>
              </section>
            )}
          </Card>

          {data.truncated && (
            <Notice tone="info">
              Lists show the first 100
              records.
            </Notice>
          )}
        </>
      )}
    </div>
  );
}