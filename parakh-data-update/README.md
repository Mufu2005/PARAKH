# PARAKH assessment data v1

This update adds the assessment records to the existing Express, MongoDB and TypeScript workspaces. Draft creation still uses the existing approval, billing and quota transaction. A run can be registered only for an assessment already marked running by a trusted orchestrator.

## Apply from your PROJECT folder

Extract the archive into a folder named `parakh-data-update` in your project, then run the following PowerShell commands.

```powershell
node .\parakh-data-update\apply.mjs .
npm install
npm run build -w @parakh/contracts
npm run typecheck -w @parakh/api
npm test -w @parakh/api
npm run test:integration -w @parakh/api
```

The source installer merges the new export and CLI script into both package manifests, connects the existing router to the read endpoints and shares the assessment-create and state contracts with existing callers. It checks all source edits first. It can be rerun. Tests run against disposable databases and do not read the Atlas URI.

## Install the database schema

Use a development database first. Stop application writers during migration. The CLI reads the project's root `.env` and existing `MONGODB_URI` and `MONGODB_DATABASE` settings. Use a migration credential that can inspect collections and indexes, create collections/indexes and run `collMod`. Run these manually against the intended database.

```powershell
npm run assessment:data -w @parakh/api -- migrate
npm run assessment:data -w @parakh/api -- check
npm run assessment:data -w @parakh/api -- roles
```

The migration inspects existing records before installing strict BSON validators and indexes. It detects incompatible validators, independent TTL indexes, invalid legacy drafts and nonempty unmanaged result collections. It reports the collection for review. Rerunning completes an interrupted schema installation. The readiness check validates the installed schema and indexes before result operations.

The `roles` command prints collection-level grants for the HTTP reader, trusted ingestion writer and retention worker. Apply equivalent custom grants to the respective database identities in Atlas or self-managed MongoDB. Add PARAKH's existing auth, billing and CRUD privileges only on their specific collections. MongoDB combines grants across all assigned roles. A database-wide `readWrite` grant would allow evidence edits even when the insert-only writer role is also assigned. Use a separate credential for migration. Role printing does not change credentials or grants.

## Records and lookup keys

| Contract | Storage | Relationship or index |
|---|---|---|
| Assessment | Existing `assessments` | Existing BSON target snapshot, target ID and tenant/project must agree. Existing draft/cancelled documents are supported. |
| AssessmentRun | `assessmentRuns` | Unique attempt per organization/project/assessment. Each run owns its own result data and retention deadline. |
| AssessmentModule | `assessmentModules` | Unique module key per run. Stores a versioned module result. |
| ToolExecution | `toolExecutions` | Unique attempt per run/module. Includes tool, adapter versions, approved scope hash, execution state and check outcome. |
| Evidence | `evidence` | Unique source record per run/execution. Stores typed observations, provenance, sensitivity, artifact IDs and a content hash. |
| Finding | `findings` | Unique publication key per run. The writer checks every cited record before publishing. |
| FindingEvidence | Embedded in `Finding.evidence[]` | Each link has a unique evidence ID within the finding, a pinned SHA-256 and a relationship. A reverse multikey index finds claims citing an observation. |
| Artifact | `artifacts` | Private object descriptor scoped to an execution, with SHA-256, byte count, media type, classification and redaction state. |
| TestCaseSpec | `testCaseSpecs` | Proposed, versioned and hashed declarative steps, pinned target revision, input evidence, bounded time and human/template/AI provenance. |
| AuditEvent | `assessmentAuditEvents` | Append-only, run-scoped action, subject, actor and timestamp. Membership, platform and billing audit collections retain their existing formats. |
| AgentDecision | `agentDecisions` | Model, model version, prompt version, input evidence, interpretation or test proposal, and limitations. |
| PolicyDecision | `policyDecisions` | Policy ID/version, subject hash, allow/deny/review decision, rationale and optional grounding evidence. |

Every result collection has a scoped pagination index. Agent, policy and spec records deduplicate by source key within a run. Edits require a new revision/source key. A completed module is a recorded summary. A tool attempt is recorded when its outcome is known. Queue dispatch, lifecycle transitions and model calls belong to the orchestrator.

## How a finding earns its label

For example, a tool expected a page heading to be visible and observed `false`. Its attempt may have completed successfully while the check outcome is `failed`. An unavailable browser produces `error`, a denied check produces `blocked`, and a check omitted from the plan can remain `not-tested`. A successful assertion produces `passed`.

1. A trusted normalizer calls `runWriter(db, runScope, servicePrincipal).acceptEvidence(input)`. Identity, scope and provenance come from the trusted context and execution record. The server assigns the evidence ID and hashes the complete normalized record.
2. `publishAssertion` takes an evidence ID, a publication key and severity. It resolves that record inside the same organization, project, assessment and run, recomputes its hash, and derives a tool-confirmed claim from an observed assertion mismatch.
3. `recordAgent` accepts an interpretation with existing evidence IDs. `publishInference` takes the decision ID, resolves its grounding and records the claim as `ai-inference / needs-verification`. Client-supplied confirmation labels or deterministic observation fields fail validation. The model receives neither a database credential nor an ingestion dispatcher.
4. The finding, embedded links and audit event commit in one transaction. A per-run write serializes publication with close, holds and retention. Identical evidence/publication retries return the existing ID. Reusing a key for different content produces a conflict. A later attempt to retrieve an invalid imported link fails integrity verification.

MongoDB validates each document's shape. The trusted writer enforces cross-collection relationships. A privileged database administrator can bypass application invariants. The reader independently verifies each finding's links against the scoped evidence and compares hashes in one snapshot.

## API and shared contracts

Use `@parakh/contracts/assessment-data` for TypeScript types, strict Zod validators, input schemas and typed response envelopes. The portable JSON Schema is at `packages/contracts/schemas/assessment-data.v1.schema.json`. Select a definition such as `FindingEvidence`, `publishInference`, `findingsDetail` or `findingsPage`. The v1 runtime also checks relational constraints and distinct evidence IDs within a finding. To verify the generated catalogue after rebuilding contracts, run `node packages/contracts/scripts/export-assessment-schemas.mjs --check`.

The base for authenticated reads is `/v1/organizations/{orgId}/projects/{projectId}/assessments/{assessmentId}/data/runs`.

| GET relative to base | Response |
|---|---|
| Base | Page of runs |
| `/{runId}` | One run |
| `/{runId}/{kind}` | Page of that run's records |
| `/{runId}/{kind}/{recordId}` | One record |

Supported kinds are `assessmentModules`, `toolExecutions`, `evidence`, `findings`, `artifacts`, `testCaseSpecs`, `assessmentAuditEvents`, `agentDecisions` and `policyDecisions`. List responses contain `items` and `nextCursor`. Detail responses contain `item`. Use `?limit=25&after=<last-id>` for a subsequent page. The maximum page size is 100. The server authenticates the existing cookie and checks current organization membership and parent IDs. An inaccessible resource returns 404, invalid pagination returns 400 and a corrupt grounding link returns 409. Publication and ingestion are trusted server APIs. No browser write endpoints are introduced.

## Artifact bytes and retention

A trusted artifact adapter writes private, write-once bytes under `artifactPrefix(scope) + sha256`, verifies their digest and size, then registers the descriptor. `artifactObjectKey` derives the same key from a registered descriptor. Evidence may reference only artifact IDs from the same execution. Public responses contain descriptor metadata. Storage credentials, physical paths and signed URLs stay with the object-store adapter.

The proposed default is **90 days after run closure**. A hold suspends deletion. Active runs and retained audit events have no expiry. Invoke `setRetentionHold` from an authorized administrative process to place or release a hold.

```powershell
npm run assessment:data -w @parakh/api -- retention
```

The retention worker rechecks closure, expiry and hold inside the transaction, then deletes the whole eligible run and its dependent metadata atomically. An interrupted or oversized transaction leaves the graph intact for retry. The parent assessment and an append-only `run.purged` audit event survive. An external storage adapter can consume that event and retry deletion of the run's entire private object prefix. Scheduling the retention command and attaching the blob deletion consumer are deployment steps. The package does not configure either on your Atlas deployment.

## Verification

The API and shared contracts were built with strict TypeScript. The API test suite passed 70 tests. The integration runner passed 10 tests, including its parent test, on an authenticated disposable MongoDB 7.0.16 replica set for the new suite. Coverage includes tenant and project isolation over HTTP, append-only database credentials, concurrent publication, rollback, tamper detection, retained audit, holds and expiry. Existing CRUD and billing suites ran alongside the new tests. The integration suite defaults to the project's MongoDB 8.0.16 binary on a developer machine. Set `PARAKH_TEST_MONGO_VERSION` to select the version for the new suite.

MongoDB documentation for the underlying mechanisms is available in [schema validation](https://www.mongodb.com/docs/manual/core/schema-validation/), [transactions](https://www.mongodb.com/docs/manual/core/transactions-production-consideration/) and [collection-level privileges](https://www.mongodb.com/docs/manual/core/collection-level-access-control/).
