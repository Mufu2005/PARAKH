a# PARAKH Local Runner

Runs bounded, read-only checks from a machine with access to authorized loopback, Docker or private targets. The control API listens only on `127.0.0.1`. A one-time pairing code binds it to an organization ID and issues a random bearer token. Only the token hash is persisted in `.private/local-runner/state.json`. Keep the issued token private. Pairing can occur once per state file. To revoke it, stop the runner, remove its state file, and pair again.

From the PARAKH project root:

```powershell
npm run typecheck --prefix services/local-runner
npm test --prefix services/local-runner
npm run dev --prefix services/local-runner
```

Copy the pairing code from the runner's terminal. Use the actual 24-character organization ID from your signed-in PARAKH organization URL:

```powershell
$origin = 'http://127.0.0.1:3107'
$pair = Invoke-RestMethod " " -Method POST -ContentType 'application/json' -Body (@{ organizationId='YOUR_ORGANIZATION_ID'; code='CODE_FROM_RUNNER_TERMINAL' } | ConvertTo-Json)
$headers = @{ Authorization = "Bearer $($pair.token)" }
```

Register a self-owned target. The host must be an exact hostname or IP. For Docker, run the local runner on the network that resolves the named service to an RFC1918 or ULA address. For internal networks, use `private`. Network category is checked again at connection time, and the DNS result is pinned for the request.

```powershell
$target = @{
  id = 'parakh-local-web'
  environment = 'test'
  network = 'localhost'
  scheme = 'http'
  host = '127.0.0.1'
  includeSubdomains = $false
  ports = @(5173)
  pathPrefixes = @('/')
  excludedPaths = @('/admin')
  allowedCommands = @('http.head','api.get','ui.static','crawl.static','performance.response','accessibility.static','seo.static','security.headers')
  credentialRefs = @()
  maxPages = 5
  maxDepth = 1
  maxRequests = 10
  timeoutMs = 3000
}
Invoke-RestMethod "$origin/targets" -Method POST -Headers $headers -ContentType 'application/json' -Body ($target | ConvertTo-Json -Depth 8)
Invoke-RestMethod "$origin/profile" -Headers $headers
$run = @{ targetId='parakh-local-web'; command='ui.static'; url='http://127.0.0.1:5173/' }
Invoke-RestMethod "$origin/execute" -Method POST -Headers $headers -ContentType 'application/json' -Body ($run | ConvertTo-Json)
```

The exported `workerCommand(base, token, request)` checks the advertised target capability before posting a request. The runner repeats the command and scope checks. It permits only `HEAD` and `GET`, rejects redirects, URL credentials, query strings, encoded path segments and cross-scope links, caps responses at 1 MiB and timeouts at 10 seconds, and limits two concurrent executions. Crawl requests obey `maxDepth`, `maxPages` and `maxRequests` per target and minute. Production caps are 5 pages, depth 1 and 10 requests per minute. Staging caps are 20, 2 and 40. Test and development caps are 100, 3 and 100. Defaults are the production caps.

`ui.static` reads the HTML title. `accessibility.static` counts image tags without alt text. `seo.static` reads title and meta description. `security.headers` reports CSP and HSTS header values. `performance.response` reports request duration and body length. `api.get` returns a bounded response sample. The profile exposes source, database and load as empty arrays because no providers implement them. HTML checks do not execute JavaScript.

Credential references are opaque. To use `secret://test/token`, register it in `credentialRefs` and restrict it through `credentialPermissions`, for example `{ "ref": "secret://test/token", "commands": ["api.get"] }`. Supply the actual bearer value through the local runner's `PARAKH_RUNNER_SECRET_TEST_TOKEN` environment variable. Credentials are sent only to the pinned approved host and are redacted from the returned observations. Redirects remain disabled. Do not put credential values in target definitions.

The isolated integration test starts a local HTTP target and verifies pairing, persistence, worker capability checks, scope and redirect denial, crawl bounds, credential references and static observations. This package does not mount routes in the main PARAKH API or replace the mock assessment adapter. Connecting it to real assessment jobs requires a coordinator-side runner registration and job dispatch flow, including matching the saved target approval and snapshot before calling `workerCommand`.
