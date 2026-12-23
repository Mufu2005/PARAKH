import { useState, type FormEvent } from 'react';
import type { TargetConfiguration, TargetView } from '@parakh/contracts';
import { Button, Field } from '@parakh/ui';

const initial: TargetConfiguration = {
  name: '',
  kind: 'staging',
  environment: 'staging',
  accessTypes: ['runtime'],
  scope: [
    {
      scheme: 'https',
      host: '',
      port: 443,
      pathPrefixes: ['/'],
      excludedPaths: [],
    },
  ],
  repositories: [],
  credentialRefs: [],
};
const lines = (text: string) =>
  text
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
export default function TargetEditor({
  target,
  busy,
  onSave,
  onCancel,
}: {
  target?: TargetView;
  busy: boolean;
  onSave: (value: TargetConfiguration) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState<TargetConfiguration>(
    target
      ? {
          name: target.name,
          kind: target.kind,
          environment: target.environment,
          accessTypes: target.accessTypes,
          scope: target.scope,
          repositories: target.repositories,
          credentialRefs: target.credentialRefs,
        }
      : initial,
  );
  function submit(e: FormEvent) {
    e.preventDefault();
    onSave(value);
  }
  return (
    <form className="stack" onSubmit={submit}>
      <fieldset className="form-fields" disabled={busy}>
        <h3>{target ? 'Edit target' : 'New target'}</h3>
        <Field
          label="Target name"
          value={value.name}
          required
          minLength={2}
          maxLength={100}
          onChange={(e) => setValue({ ...value, name: e.target.value })}
        />
        <label className="field">
          Target type
          <select
            className="input"
            value={value.kind}
            onChange={(e) => {
              const kind = e.target.value as TargetConfiguration['kind'];
              setValue({
                ...value,
                kind,
                ...(kind === 'repository-only'
                  ? {
                      scope: [],
                      accessTypes: [
                        'repository',
                      ] as TargetConfiguration['accessTypes'],
                    }
                  : {}),
              });
            }}
          >
            {[
              'public',
              'staging',
              'localhost',
              'docker',
              'private',
              'repository-only',
            ].map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        </label>
        <label className="field">
          Environment
          <select
            className="input"
            value={value.environment}
            onChange={(e) =>
              setValue({
                ...value,
                environment: e.target
                  .value as TargetConfiguration['environment'],
              })
            }
          >
            {['development', 'test', 'staging', 'production'].map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        </label>
        <fieldset className="access-options">
          <legend>Available access types</legend>
          {(
            [
              'runtime',
              'repository',
              'authenticated-browser',
              'api',
              'database',
            ] as const
          ).map((a) => (
            <label key={a}>
              <input
                type="checkbox"
                checked={value.accessTypes.includes(a)}
                onChange={(e) =>
                  setValue({
                    ...value,
                    accessTypes: e.target.checked
                      ? [...value.accessTypes, a]
                      : value.accessTypes.filter((x) => x !== a),
                  })
                }
              />
              {a}
            </label>
          ))}
        </fieldset>
        <h4>Runtime scope</h4>
        <p className="muted">
          Exact hosts only. Paths match at segment boundaries. No connections
          are made during setup.
        </p>
        {value.scope.map((s, index) => (
          <fieldset className="scope-row" key={index}>
            <legend>Endpoint {index + 1}</legend>
            <label className="field">
              Scheme
              <select
                className="input"
                value={s.scheme}
                onChange={(e) =>
                  setValue({
                    ...value,
                    scope: value.scope.map((x, i) =>
                      i === index
                        ? { ...x, scheme: e.target.value as 'http' | 'https' }
                        : x,
                    ),
                  })
                }
              >
                <option>https</option>
                <option>http</option>
              </select>
            </label>
            <Field
              label="Host (no scheme or port)"
              value={s.host}
              required
              onChange={(e) =>
                setValue({
                  ...value,
                  scope: value.scope.map((x, i) =>
                    i === index ? { ...x, host: e.target.value } : x,
                  ),
                })
              }
            />
            <Field
              label="Port"
              type="number"
              min={1}
              max={65535}
              required
              value={s.port}
              onChange={(e) =>
                setValue({
                  ...value,
                  scope: value.scope.map((x, i) =>
                    i === index ? { ...x, port: Number(e.target.value) } : x,
                  ),
                })
              }
            />
            <label className="field">
              Allowed path prefixes (one per line)
              <textarea
                className="input"
                value={s.pathPrefixes.join('\n')}
                onChange={(e) =>
                  setValue({
                    ...value,
                    scope: value.scope.map((x, i) =>
                      i === index
                        ? { ...x, pathPrefixes: e.target.value.split('\n') }
                        : x,
                    ),
                  })
                }
              />
            </label>
            <label className="field">
              Excluded paths (one per line)
              <textarea
                className="input"
                value={s.excludedPaths.join('\n')}
                onChange={(e) =>
                  setValue({
                    ...value,
                    scope: value.scope.map((x, i) =>
                      i === index
                        ? {
                            ...x,
                            excludedPaths: e.target.value
                              ? e.target.value.split('\n')
                              : [],
                          }
                        : x,
                    ),
                  })
                }
              />
            </label>
            <Button
              variant="secondary"
              onClick={() =>
                setValue({
                  ...value,
                  scope: value.scope.filter((_, i) => i !== index),
                })
              }
            >
              Remove endpoint
            </Button>
          </fieldset>
        ))}
        {value.kind !== 'repository-only' && (
          <Button
            variant="secondary"
            disabled={value.scope.length >= 20}
            onClick={() =>
              setValue({
                ...value,
                scope: [
                  ...value.scope,
                  {
                    scheme: 'https',
                    host: '',
                    port: 443,
                    pathPrefixes: ['/'],
                    excludedPaths: [],
                  },
                ],
              })
            }
          >
            Add endpoint
          </Button>
        )}
        <h4>Repository scope</h4>
        {value.repositories.map((r, index) => (
          <fieldset className="scope-row" key={index}>
            <legend>Repository {index + 1}</legend>
            <Field
              label="Repository HTTPS URL"
              type="url"
              required
              value={r.url}
              onChange={(e) =>
                setValue({
                  ...value,
                  repositories: value.repositories.map((x, i) =>
                    i === index ? { ...x, url: e.target.value } : x,
                  ),
                })
              }
            />
            <Field
              label="Full immutable commit hash"
              required
              value={r.revision}
              onChange={(e) =>
                setValue({
                  ...value,
                  repositories: value.repositories.map((x, i) =>
                    i === index ? { ...x, revision: e.target.value } : x,
                  ),
                })
              }
            />
            <label className="field">
              Repository paths (one per line)
              <textarea
                className="input"
                value={r.paths.join('\n')}
                onChange={(e) =>
                  setValue({
                    ...value,
                    repositories: value.repositories.map((x, i) =>
                      i === index
                        ? { ...x, paths: e.target.value.split('\n') }
                        : x,
                    ),
                  })
                }
              />
            </label>
            <Button
              variant="secondary"
              onClick={() =>
                setValue({
                  ...value,
                  repositories: value.repositories.filter(
                    (_, i) => i !== index,
                  ),
                })
              }
            >
              Remove repository
            </Button>
          </fieldset>
        ))}
        <Button
          variant="secondary"
          disabled={value.repositories.length >= 10}
          onClick={() =>
            setValue({
              ...value,
              repositories: [
                ...value.repositories,
                { url: '', revision: '', paths: ['/'] },
              ],
              accessTypes: value.accessTypes.includes('repository')
                ? value.accessTypes
                : [...value.accessTypes, 'repository'],
            })
          }
        >
          Add repository
        </Button>
        <label className="field">
          Credential references (optional, one per line)
          <textarea
            className="input"
            placeholder="secret://team/staging-browser"
            defaultValue={value.credentialRefs.join('\n')}
            onChange={(e) =>
              setValue({ ...value, credentialRefs: lines(e.target.value) })
            }
          />
        </label>
        <p className="muted">
          References only. Do not paste passwords, access tokens or connection
          strings. Saving changes clears any existing scope approval.
        </p>
        <div className="toolbar">
          <Button type="submit">Save target</Button>
          <Button variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </fieldset>
    </form>
  );
}
