# Versioned interfaces

This document defines contracts, not executable implementations. Canonical JSON Schema is the proposed source of truth; generate TypeScript and Pydantic bindings. Validate incoming and outgoing payloads at every trust boundary. Reject unknown execution actions and unrecognized major versions. Additive optional fields may be backward compatible; changed semantics require a new major version. Keep contract schema version, adapter version and policy version distinct.

## Common envelope

All commands/events include `schemaVersion`, `messageId`, `correlationId`, `orgId`, `assessmentId` where relevant, `issuedAt`, `expiresAt`, `idempotencyKey`, and a typed `payload`. Identity comes from the authenticated channel and is checked against IDs in the body. Errors include `code`, safe `message`, `retryable`, `details` with field paths, and `requestId`; no stack traces or secrets in public responses.

## ToolAdapter v1

| Operation | Input                                            | Output and constraint                                                                                                                                                                 |
| --------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| describe  | No target input                                  | Manifest: adapterId/version, tool/version, image digest, input/output schemas, modes, required capabilities, operation classes, effect classification, limits, supported environments |
| validate  | AdapterConfig, scoped target descriptor          | Validation result; no network or process side effects                                                                                                                                 |
| discover  | DiscoveryPermit, bounded target descriptor       | Capability observations and Evidence drafts; only permitted probes                                                                                                                    |
| prepare   | ExecutionPermit, pinned config, secret handles   | PreparedExecution with isolated workspace ID; no arbitrary commands                                                                                                                   |
| execute   | PreparedExecution, deadline, cancellation signal | Structured progress and RawResult references; approved fixed command/typed API only                                                                                                   |
| normalize | RawResult references, provenance                 | EvidenceDraft array, FindingDraft array, coverage counters; parser treats raw data as hostile                                                                                         |
| cancel    | executionId, fencingToken, reason                | Stop acknowledgement and remaining cleanup state                                                                                                                                      |
| cleanup   | workspaceId, executionId                         | Cleanup result; must run on failure/cancel too                                                                                                                                        |

`ExecutionPermit` contains org/project/target/assessment/module/execution IDs, operation classes, exact scopeHash, target revision, adapter/config hashes, policyVersion, fencingToken, lease expiry, secretRef IDs and numeric budgets. It is signed/audience-bound and checked by both central supervisor and runner. Transporting a permit does not transfer a secret value. Limits include wall time, requests, concurrency, bytes, crawl depth and, where relevant, VUs/rate/duration or database rows. Effective limits are the minimum of grant, platform, plan, adapter and local runner limits.

`AdapterConfig` is adapter-specific, schema validated and effect-classified. There is no generic `command`, `script`, `shell`, raw database query or executable code field. Descriptors refer to registered targets, repo revisions and named credential handles. Adapter output is not inserted directly into MongoDB: ingestion validates tenant, execution identity, lease generation, size, schema and artifact integrity.

## EvidenceDraft v1

Required: `sourceRecordKey`, `executionId`, `kind`, `subject`, `observedAt`, `observation`, `toolProvenance`, `scopeHash`, `sensitivity`, `artifactRefs` (possibly empty). The ingestion service assigns Evidence IDs and immutable hashes. Observation schemas are discriminated by kind: browser assertion, HTTP observation, accessibility rule, performance measurement, source diagnostic, DB validation, SEO observation or verified external provider record. Include measured units and tool-native severity where applicable; never substitute generated prose for a measured field.

## FindingDraft v1

Required: `category`, `title`, `subject`, `severity`, `origin`, `verification`, `ruleId`, `evidenceSourceKeys`, `fingerprintInput`. Optional: `description`, `proposedRemediation`, `confidenceLabel`, `limitations`. AI proposals use existing Evidence IDs rather than source keys. Ingestion resolves all links and rejects unsupported claims or places them in a non-published rejected-proposal audit record. Tool-confirmed wording is restricted to the observation actually demonstrated by a tool.

## ArtifactDescriptor v1

Required: `artifactId`, `kind`, `sha256`, `sizeBytes`, `mediaType`, `classification`, `redactionStatus`, `parentRef`. Clients request access through an authorized endpoint which issues a short-lived scoped download URL or streams the file. `storageKey` is server-internal. Upload tickets bind parent, tenant, media type, size ceiling and expiry; a user-controlled object path is never accepted.

## TestCaseSpec v1

A proposed schema has `id`, `specVersion`, `orgId`, `assessmentId`, `targetId`, `targetRevision`, `name`, `purpose`, `inputEvidenceIds`, `preconditions`, `operationClasses`, `dataFixtureRefs`, `steps`, `assertions`, `budgets`, `cleanupPlanRef`, `source`, `specHash` and `approval`. Source is human/template/AI with aiRunId where relevant.

Allowed step variants: `navigate` (registered origin plus allowed relative path), `click` (typed locator), `fill` (typed locator and approved fixture/secret reference), `select`, `waitFor` (bounded condition), `assert` and `capture`. Locators allow approved role/name/test-id/CSS forms with length and complexity limits; no JavaScript expressions. Assertions use allow-listed predicates such as visible, text equals, URL matches an approved pattern, status equals or approved timing threshold. No eval, arbitrary imports, shell, SQL, MongoDB expressions, custom JavaScript, unrestricted network requests, or arbitrary code assertions.

Click/fill are potentially mutating even if a model calls them read-only. Classify them by a trusted action policy and known workflow; unknown effects require review or denial. Default production specifications omit side-effecting actions. Form submission, purchases, emails, account creation and destructive flows need explicit permitted test fixtures/actions. Cleanup is an approved deterministic procedure, not generated code; irreversible external effects cannot be promised away by rollback.

Lifecycle: `proposed -> schema_valid -> policy_checked -> approved -> executing -> completed/failed/blocked/cancelled`. An edit changes specHash and resets approval. Deterministic interpreter maps approved actions to fixed Playwright operations and enforces policy throughout navigation, redirects and requests. An AI model cannot approve its own proposal. Read-only template auto-approval may be a later policy choice; write scenarios require explicit authorized human approval.

## REST API surface v1

| Endpoint family                                                            | Purpose / access                                                   |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `/v1/auth/*`, `/v1/orgs/{orgId}/memberships`                               | Session lifecycle and organization administration                  |
| `/v1/projects`, `/v1/targets`, `/v1/authorizations`                        | Scoped configuration; approve/revoke via explicit action endpoints |
| `POST /v1/assessments`                                                     | Draft only; Idempotency-Key required                               |
| `POST /v1/assessments/{id}/discover`                                       | Limited authorized discovery; returns 202 and operation ID         |
| `POST /v1/assessments/{id}/approve`                                        | Approve plan hash, scope revision, limits and export policy        |
| `POST /v1/assessments/{id}/start`                                          | CAS state change, reserve usage, enqueue outbox; 202               |
| `POST /v1/assessments/{id}/cancel`                                         | Durable cancellation; idempotent 202                               |
| `GET /v1/assessments/{id}/events`                                          | Authenticated resumable progress stream with event cursor          |
| `/v1/assessments/{id}/coverage`, `/findings`, `/evidence`, `/reports`      | Tenant-scoped paginated reads; versioned report                    |
| `POST /v1/findings/{id}/retests`                                           | New assessment linked to prior finding; fresh authorization        |
| `/v1/artifacts/upload-tickets`, `/v1/artifacts/{id}/finalize`, `/download` | Scoped artifact lifecycle                                          |
| `/v1/test-case-specs/{id}/approve`                                         | Approval bound to spec hash and scope                              |
| `/v1/billing/*`                                                            | Plan, invoices, payment proofs and authorized reconciliation       |

Use 400 for invalid syntax, 401 unauthenticated, 403 forbidden, 404 for unavailable/inaccessible resources according to anti-enumeration policy, 409 for stale revisions/state conflict, 422 for invalid schema/plan, 429 for rate/quota limits and 503 for transient service unavailability. Public responses never imply a tool ran merely because an operation was accepted. Browser sessions use secure HttpOnly cookies, CSRF protection and a narrow CORS policy; no runner secrets in the browser.

## Runner protocol v1

Enrollment uses a one-use short-lived token issued by an org admin and a locally generated key pair. Pin organization/project association; allow revocation and key rotation. Runner uses outbound authenticated HTTPS polling: register capabilities, heartbeat, claim lease, renew, upload results, acknowledge cancellation. Runner policies are locally configured and can only narrow server grants. No inbound LAN port or arbitrary tunneling API.

Task envelope contains `taskId`, execution permit, target-binding reference, adapter/config versions, expiry, nonce and artifact export policy. A lease grant is single-runner and single-generation. Repeated completion messages are deduplicated by executionId+generation+manifestHash. Late/stale results may be quarantined for investigation but cannot overwrite accepted outcomes. Reject replayed nonces. Revocation stops further leases and local work at latest on lease expiry.

## Agent API v1

Internal `POST /internal/v1/analysis-runs` accepts purpose, approved provider/model, sanitized Evidence objects/IDs, scope summary, output schema version, budget and consent reference. Return job ID; status/result endpoints return typed proposals, grounding links, limitations and usage. Cancellation endpoint stops new model requests; in-flight provider responses may arrive late and must be ignored after cancellation. Node owns queue orchestration; FastAPI does not consume BullMQ's internal data structures.

Logical CrewAI roles are planner, SQA analyst, security analyst, SEO analyst and correlator. Their tools only read the supplied evidence bundle or emit structured proposals. Model output crosses schema, evidence-reference, tenant, policy and approval gates before deterministic execution. Local Qwen-class via LM Studio is the private inference option; optional cloud Gemini needs explicit per-project data-export consent. No automatic local-to-cloud fallback.

## Domain events v1

Events include `AssessmentApproved`, `ExecutionRequested`, `ExecutionFinished`, `EvidenceAccepted`, `AssessmentCancelRequested`, `AuthorizationRevoked`, `ReportPublished`, `PaymentSettled`, `SubscriptionChanged`, `UsageSettled`. Payloads reference records rather than secrets/artifact bodies. Consumers persist eventId deduplication. Reports and progress are derived from authoritative state; duplicate/out-of-order events cannot roll the state backward.
