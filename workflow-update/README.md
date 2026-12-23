# PARAKH mock assessment workflow

This update builds on the PARAKH assessment data v1 update. The tool operates on a built-in synthetic heading fixture. Its output describes that fixture exclusively, regardless of which approved target the draft references.

## Apply the source changes

Copy the contents of `new-files` into your project root, preserving the `apps` paths. Review `existing-files.patch` for the four existing files. It adds the BullMQ dependency and worker script, mounts authenticated routes, enables ledger writes in the existing worker transaction, and adds controls to the project dashboard. Apply the displayed changes manually or use Git from the project root:

```powershell
git apply --check .\workflow-update\existing-files.patch
git apply .\workflow-update\existing-files.patch
npm install
npm run build -w @parakh/contracts
npm run build -w @parakh/ui
npm run typecheck -w @parakh/api
npm run build -w @parakh/web
```

If a hunk differs because you customized a file, merge that hunk into your current code. Keep the existing draft creation, billing, approval and cancellation routes.

## Run

Use the development MongoDB database with the assessment v1 migration installed. Start your existing development Redis service. The worker reads the root .env, including MONGODB_URI, MONGODB_DATABASE and optionally REDIS_URL (default redis://127.0.0.1:6379). Start each process in its own terminal:

```powershell
npm run dev:api
npm run worker:mock -w @parakh/api
npm run dev:web
```

In Projects, open a project with an approved target and an active subscription. Create a draft, select **Run mock assessment**, and watch the job progress. **View mock results** reopens a result after page refresh. A completed job displays the heading mismatch and its verified evidence ID. See dashboard-verified.png for the actual Chromium run.

## API

Append `/mock-job` to the existing organization/project/assessment URL. Session cookies and the existing trusted-request headers apply.

| Operation | Behavior |
|---|---|
| POST /mock-job | Submit an empty object or an integer timeoutMs between 50 and 10000. Returns 202. Repeat submissions reuse the assessment's job. |
| GET /mock-job | Return state, attempt number, revision, run ID and the bounded transition audit history. |
| GET /mock-job/events | SSE snapshots include monotonically increasing event IDs and the complete history. Each poll rechecks live membership. |
| POST /mock-job/cancel | An assessor may cancel a queued or running job. Terminal requests are idempotent. |
| Existing /data/runs/{runId}/findings and /evidence | Use the returned run ID to inspect published findings and evidence. |

## Worker behavior and defaults

AssessmentService writes the job and daily quota in the draft-to-queued transaction. The default is ten accepted mock jobs per user per UTC day, across organizations. Retries and duplicate submissions reuse that charge. Draft billing continues through the existing billing policy.

AssessmentQueue polls MongoDB's durable pending records and submits revision-keyed jobs to Redis/BullMQ. AssessmentWorker claims jobs with a version check, allows two concurrent executions per worker and recovers expired 60-second leases. Tool failures and timeouts have up to three total attempts with exponential backoff. Cancellation fences late results. Job transitions record timestamp, actor and reason. The normalized execution, evidence, finding, descriptor, terminal status and ledger audit records commit together. A successfully completed fixture demonstrates a failed quality assertion.

ArtifactService writes checksum-addressed JSON under the dedicated private directory. It defaults to .private/mock-artifacts under the project root. Set MOCK_ARTIFACT_DIR to a persistent shared private volume if running multiple workers. Files written before an aborted publication can remain on disk until storage reconciliation. The existing retention consumer can remove the run prefix when the ledger emits its purge event. Job metadata retains audit history independently.

Runtime database access includes the previous ledger permissions plus job reads/inserts/updates, daily-counter reads/inserts/updates, assessment status updates and worker startup index creation on mockAssessmentJobs. Use development credentials with these privileges when exercising the demo.

## Repeat the automated demonstration

Build the web app first, have a local development Redis available, and use the project's Playwright test dependency and Chromium installation. The script boots disposable MongoDB, starts the real Express router and queue consumer, and opens the built dashboard. It also verifies cancellation, timeout retries, quota rollback and the integrity of the artifact and evidence link.

```powershell
npx playwright install chromium
node --import tsx apps/api/demo/mock-workflow.ts
```

TEST_REDIS_PORT selects a local Redis port. PARAKH_TEST_MONGO_VERSION selects the disposable server version. CHROMIUM_PATH can select an existing Chromium binary. MOCK_DEMO_SCREENSHOT optionally saves the completed assessment row.

Verified in the reference workspace with MongoDB 7.0.16, Redis 7.2.5 and headless Chromium. The browser demonstration passed. The shared UI and web build, API type check, 70 API tests and 10 existing integration tests passed. Deployment to your Windows project and Atlas is separate from this isolated verification.
