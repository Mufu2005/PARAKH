# Local runner setup from the PARAKH web app

This development workflow is available when the PARAKH API, worker, and runner
run on the **same Mac**. A hosted API cannot call a user's `127.0.0.1`; the
hosted deployment requires an authenticated outbound runner transport before
this workflow can be enabled there.

## Mac app

The `Build PARAKH Runner for Mac` workflow creates an unsigned development
`.app` ZIP. Open the app from Finder and choose the PARAKH project directory
if it is not detected automatically. The app starts the installed Node.js 24
runner without opening Terminal. It requires an existing project checkout and
installed npm dependencies. It does not install Node.js, PARAKH's API, Redis,
MongoDB, or Playwright browsers. Keep the app open during an assessment.

Unsigned development builds are not a public distribution channel. Before
publishing a production installer, add Developer ID signing and notarization
to the build pipeline and test the resulting app on a separate Mac.

## In the browser

1. Sign in as an organization owner or admin. Create a `localhost`, `docker`,
   or `private` target with exact scheme, host, port, path prefixes, excluded
   paths, and environment. Record a scope approval before creating an assessment.
2. Create a black-box runtime assessment draft for the target.
3. Open the Mac app, then click **Connect local runner** on the draft. The API
   reads a one-time local code, creates a short-lived organization ticket,
   pairs the runner, validates its identity, and stores the bearer token only
   in encrypted server-side storage. The browser receives only the runner ID.
4. Click **Run SEO crawl**. The API rechecks the current target version and
   approval, syncs the exact approved scope with read-only `seo.crawl` permission,
   and queues the job. Progress, Evidence, Findings, and report artifacts appear
   in the existing local assessment panel.

If a runner is already paired but has no usable server registration, select
**Reset local pairing** in the Mac app and reconnect through the browser.
The advanced manual controls remain available for developer diagnostics.

## Security and limitations

- The control API binds to loopback and rejects browser Origins and non-loopback
  Host headers. The unauthenticated `/setup` endpoint only exposes a short-lived
  pairing code to processes on the same machine. It never returns a token.
- The API requires a logged-in owner/admin to connect a runner. The scope is
  approved separately by an owner/admin; the assessment endpoint checks scope
  version, approval expiry, approver role, user quota, and job state again.
- Syncing a target changes only the single approved target ID. Production
  environments use at most 5 pages, depth 1, and 10 requests. Browser writes
  and credentials are not enabled by this SEO action.
- This slice intentionally rejects auto-connection in a hosted production API.
  Do not route a hosted server's `127.0.0.1` to a local runner or expose the
  runner's control API to the network.
