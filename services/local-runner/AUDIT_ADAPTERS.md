# Lighthouse and axe local audits

Install workspace dependencies with `npm install`. Install a local Chromium browser
and set `PARAKH_CHROMIUM_PATH` when Chrome cannot be found automatically.
Build the packages, then start the API, local runner, and local assessment worker
in separate terminals. Register an approved local target with the additional
commands `audit.lighthouse` and/or `audit.axe`.

`audit.lighthouse` requires an approved HTTP target. The runner starts Chrome
behind a loopback proxy that accepts only scoped GET/HEAD requests, pins the
approved target address, and denies redirects and write methods. The proxy
respects the target's maximum request count; resource-heavy pages may need
an explicitly approved, higher non-production limit.

`audit.axe` uses a pinned Playwright browser and the installed axe-core
engine. It blocks cross-origin, out-of-scope, and write requests. Neither
command accepts a credential reference or user-supplied JavaScript.

Queue one audit per assessment draft. In the local progress view, coverage
and measurements appear after completion. Raw reports are confidential JSON
artifacts linked to their normalized Evidence. Axe findings are based on rule
violations; Lighthouse opportunities remain actionable observations rather
than findings based on an arbitrary score threshold.

Automated accessibility checks test only the content and states they encounter.
They provide partial coverage and do not certify WCAG conformance. Perform
manual accessibility review as well.

Fixture-based parsers and the isolated HTTP gateway are exercised with:

```powershell
npm run typecheck --prefix services/local-runner
npm test --prefix services/local-runner
npm run typecheck --prefix apps/api
npm run build --prefix apps/web
```
