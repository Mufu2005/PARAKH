# Data model

## Persistence conventions

Use MongoDB ObjectIds represented as 24-character strings in JSON. Every mutable record has `_id`, `createdAt`, `updatedAt`, `schemaVersion`, `revision`; tenant-owned records also have immutable `orgId`. Timestamps are UTC ISO 8601 on the wire. Domain versions are distinct from schema versions. Immutable records omit update behavior and use corrections/superseding records. Public APIs use `id`, not Mongo-specific field syntax.

Enforce tenant filters centrally and validate all referenced records belong to the same org/project/assessment where applicable. MongoDB references are not foreign-key constraints: application services and reconciliation checks enforce integrity. Store large content outside MongoDB. Monetary amounts use integer minor units and currency; never floating-point totals. Duration and byte counts use documented units.

## Collections and keys

| Collection                                                  | Main fields and relationships                                                                                                                                                        | Important indexes / invariants                                                    |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| users                                                       | emailNormalized, passwordHash or identityRef, status, authVersion                                                                                                                    | Unique emailNormalized; no plaintext credentials                                  |
| organizations                                               | name, status, settingsVersion                                                                                                                                                        | Status filtering                                                                  |
| memberships                                                 | orgId, userId, role, projectScopes, status                                                                                                                                           | Unique orgId+userId                                                               |
| projects                                                    | orgId, name, ownerId, classification, retentionPolicyId                                                                                                                              | orgId+createdAt                                                                   |
| targets                                                     | orgId, projectId, kind, environment, normalizedEndpoints, repoRef, dbDescriptor, secretRefs                                                                                          | orgId+projectId; revision changes invalidate capabilities                         |
| authorizations                                              | orgId, projectId, targetIds, scopeSnapshot, scopeHash, issuer, approver, proofArtifactIds, validFrom, expiresAt, revokedAt, revision                                                 | orgId+targetIds+expiresAt; immutable approved revisions                           |
| capabilityProfiles                                          | assessmentId, targetRevision, scopeHash, discoveredAt, expiresAt, moduleCapabilities, evidenceIds                                                                                    | orgId+assessmentId+createdAt                                                      |
| assessments                                                 | projectId, targetIds, mode, state, stateReason, planSnapshot, authorizationIds, capabilityProfileId, policyVersion, entitlementSnapshot, coverage, parentAssessmentId                | orgId+projectId+createdAt; state+updatedAt                                        |
| moduleRuns                                                  | assessmentId, moduleId, adapterVersion, state, prerequisiteIds, counts, blockedReason                                                                                                | Unique orgId+assessmentId+moduleId+planVersion                                    |
| toolExecutions                                              | moduleRunId, attemptNo, runnerId, fencingToken, leaseUntil, toolVersion, imageDigest, configHash, timestamps, exitStatus, resourceUse, outcome                                       | Unique moduleRunId+attemptNo; runnerId+leaseUntil                                 |
| evidence                                                    | assessmentId, moduleRunId, executionId, kind, subject, observation, ruleId, toolProvenance, observedAt, artifactRefs, contentHash, sensitivity                                       | Unique executionId+sourceRecordKey; orgId+assessmentId+kind                       |
| findings                                                    | assessmentId, category, title, subject, severity, priority, confidence, verification, origin, fingerprint, ruleVersion, proposedRemediation, reviewState                             | orgId+assessmentId+fingerprint; orgId+projectId+reviewState                       |
| findingEvidence                                             | findingId, evidenceId, relation, locator, addedBy                                                                                                                                    | Unique findingId+evidenceId+relation; same tenant and authorized assessment chain |
| artifacts                                                   | assessmentId or billingOwnerRef, kind, storageKey, sha256, sizeBytes, mediaType, sensitivity, redactionStatus, uploadState, retentionUntil                                           | Unique orgId+storageKey; retentionUntil; never a permanent public URL             |
| retests                                                     | originalFindingId, newAssessmentId, evidenceIds, outcome, reviewerId, comparabilityNotes                                                                                             | orgId+originalFindingId+createdAt                                                 |
| runners                                                     | orgId, projectIds, publicKeyRef, fingerprint, status, policyRevision, allowedTargets, lastSeenAt, capabilities                                                                       | Unique runner public-key fingerprint; orgId+status                                |
| secretReferences                                            | orgId, provider, opaqueRef, allowedConsumers, expiresAt                                                                                                                              | orgId+opaqueRef; values live in secret storage                                    |
| aiRuns                                                      | assessmentId, purpose, modelVersionId, promptTemplateVersion, inputEvidenceIds, redactionManifestId, providerConsentId, outputArtifactId, schemaResult, policyDecisionId, tokenUsage | orgId+assessmentId+createdAt                                                      |
| testCaseSpecs                                               | assessmentId, specVersion, source, aiRunId, specHash, structuredSpec, approval, policyDecisionId, lifecycle                                                                          | orgId+assessmentId+specHash; approved spec immutable                              |
| policyEvents                                                | assessmentId, actor, action, decision, reasonCodes, inputHash, scopeHash, policyVersion                                                                                              | orgId+assessmentId+createdAt; append-only                                         |
| auditEvents                                                 | orgId, actor, action, entityType, entityId, requestId, beforeHash, afterHash, reason                                                                                                 | orgId+createdAt; restricted append-only writes                                    |
| outbox                                                      | orgId, aggregateId, eventId, eventType, payloadRef, publishedAt, attempts                                                                                                            | Unique eventId; publishedAt+createdAt                                             |
| usageReservations / usageRecords                            | orgId, assessmentId, metric, quantity, unit, period, idempotencyKey, state                                                                                                           | Unique orgId+idempotencyKey; orgId+period+metric                                  |
| plans / subscriptions / invoices / payments / paymentProofs | Commercial fields detailed in 07                                                                                                                                                     | Provider references unique where present; tenant-scoped retrieval                 |
| datasetConsents / datasets / datasetItems                   | Approval, lineage and allowed use detailed in 08                                                                                                                                     | orgId+datasetId; immutable dataset versions                                       |
| modelVersions / evaluationRuns                              | Provider/model identity, frozen benchmarks, config and measured metrics                                                                                                              | Unique model identity+version; evaluation datasetVersionId                        |

Global plan catalogue and approved model catalogue records are service-admin owned; tenant-specific grants are separate. Global users do not imply cross-org membership. No hard-delete cascade is assumed: revoke access immediately, then perform a policy-driven retention/deletion workflow.

## Evidence, findings and artifacts

Evidence is an immutable normalized observation, not an AI explanation. `toolProvenance` includes tool/adapter version, image digest, configuration hash, target revision and authorization scope hash. `subject` is a scoped URL with locator, source path/line at a commit, API operation, or test-database object. Redact tokens, personal data and credentials before saving routine normalized observations. Raw evidence may remain in encrypted restricted artifacts when authorized. Hashes demonstrate byte consistency, not that a compromised runner told the truth.

A Finding is a reviewable issue derived from Evidence. Use `origin = tool_rule | human_verified | ai_inference`; `verification = tool_observed | human_verified | probable | needs_verification | rejected`. `confidence` is separate from severity and is not an invented probability. A scanner observation may still be a false positive. Findings need at least one supporting Evidence link; rejected or historical links remain auditable. AI inference never transitions directly to human_verified or tool_observed. A deterministic follow-up creates new Evidence and a new verified claim/version.

Relations are `supports`, `contradicts`, `context`, `retest`. Do not merge different tenants or revisions just because titles match. Fingerprints include rule family, normalized subject and defect identity; correlation groups link related findings without erasing individual observations. Severity describes technical impact; priority adds business context through a versioned deterministic rule or explicit human decision. AI-proposed priority is labeled pending policy/review.

Artifact states: `initiated`, `uploaded`, `quarantined`, `available`, `rejected`, `expired`, `deleted`. Verify byte size/hash/media type and authorized parent before availability. Sanitized previews use a separate artifact with provenance. Untrusted HTML reports must not execute under the application's origin. Payment proof artifacts are financial records, not assessment Evidence or model input.

## Relationships

```mermaid
erDiagram
  ORGANIZATION ||--o{ PROJECT : owns
  PROJECT ||--o{ TARGET : defines
  TARGET ||--o{ AUTHORIZATION : scopes
  PROJECT ||--o{ ASSESSMENT : schedules
  ASSESSMENT ||--o{ MODULE_RUN : contains
  MODULE_RUN ||--o{ TOOL_EXECUTION : attempts
  TOOL_EXECUTION ||--o{ EVIDENCE : observes
  EVIDENCE ||--o{ FINDING_EVIDENCE : links
  FINDING ||--|{ FINDING_EVIDENCE : requires
  EVIDENCE }o--o{ ARTIFACT : references
  ASSESSMENT ||--o{ FINDING : reports
  ASSESSMENT ||--o{ AI_RUN : interprets
  AI_RUN ||--o{ TEST_CASE_SPEC : proposes
```

The target/authorization edge is simplified: authorization records can cover several explicitly listed targets. Enforce scope membership, not just this diagram's cardinality.

## Atomicity and retention

Transactions cover approval+reservation+outbox, payment-settlement+invoice+subscription+audit, and finding+evidence-link publication. Use conditional revision updates for lifecycle transitions. Storage uploads cannot participate in a MongoDB transaction: stage, validate, commit the reference, then garbage-collect unreferenced objects after a grace period. Paginate evidence queries; never embed an unbounded evidence array in the assessment document.

TTL is suitable for disposable sessions/leases, not invoices, audit evidence or mandatory retention. Retention duration is organization policy with an explicit maximum for sensitive artifacts; dataset consent has a separate term. Deletion propagates to artifacts, provider caches where controllable, dataset derivatives and backups according to documented schedules. Preserve minimal deletion/audit records without retaining deleted sensitive content.
