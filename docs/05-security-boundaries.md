# Security and trust boundaries

## Identity and authority

| Role                           | Proposed permissions                                                                                         | Restrictions                                                                 |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| Organization owner/admin       | Manage membership, projects, runner enrollment and authorization approvals                                   | Must have documented target authority; cannot override platform prohibitions |
| Assessor                       | Configure targets, propose plans, start permitted assessments, request retests                               | Cannot self-grant scope or bypass action approval                            |
| Reviewer                       | Review evidence, mark false positives, verify findings, approve permitted test specifications when delegated | Cannot turn an AI assertion into evidence without independent verification   |
| Viewer                         | Read permitted project results and sanitized artifacts                                                       | No executions, secrets or financial proof access by default                  |
| Billing manager                | Manage subscription/invoices and upload payment proof                                                        | No automatic scanner or target authority                                     |
| Platform finance administrator | Reconcile actual bank/gateway settlement and audit decisions                                                 | No default access to client source/evidence; cannot bypass tenant scope      |
| Service identity               | Narrow API/worker/runner/agent operation grants                                                              | No interactive user authority or cross-tenant blanket credential             |

Use project-scoped membership grants in addition to organization roles. Require a recorded approver and authority proof. Production/high-risk permissions require a separate authorized approver where feasible; the FYP demo can use separate test identities. Support staff access, if later introduced, requires explicit time-limited access and audit.

## Boundary controls

| Boundary                  | Main threats                                                       | Required controls                                                                                |
| ------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| Browser to API            | Tenant-ID tampering, CSRF, excessive requests                      | Server tenant/project checks, secure sessions, CSRF, validation and rate limits                  |
| API to queues/workers     | Forged jobs, duplicate delivery, stale permissions                 | Internal credentials, reference-only payloads, scope recheck, fencing and idempotency            |
| Supervisor to target      | SSRF, redirects, DNS rebinding, side effects                       | Egress enforcement, normalized scoped destinations, pinned resolution, request/action budgets    |
| Runner to private network | Lateral movement, broad internal access, replay                    | Explicit local target bindings, outbound leases, local allow-list, no subnet enumeration         |
| Source package to tools   | Archive traversal, malicious scripts, secrets, resource exhaustion | Archive limits, read-only snapshot, no install/build hooks by default, sandbox and egress limits |
| Tool output to platform   | Hostile report content, parser attacks, false provenance           | Schema/size checks, isolated parsing, content hash, safe previews, provenance and trust labels   |
| Evidence to model         | Prompt injection, client-data export, hallucination                | Untrusted-data framing, redaction, consent, no executor tools, schema and grounding gates        |
| Proof upload to billing   | Forged receipt, duplicate payment, malicious image                 | Quarantine, private storage, independent settlement reconciliation and audit                     |

## Scope enforcement details

Normalize IDNs, schemes, hostnames, ports and paths once using strict URL parsing. Reject credentials in URLs, ambiguous encodings and unsupported protocols. Enforce path boundaries rather than naive string prefixes. Check resolved IPv4/IPv6 destinations and every redirect, WebSocket, browser subresource and API request. Block metadata endpoints, loopback, link-local and private addresses from central execution. Explicit private access is possible only through an authorized Local Runner binding. Never allow the tool to use a second resolver or unrestricted direct socket to bypass validated DNS resolution.

Apply both an egress proxy/firewall and adapter-level checks; a validation function alone is insufficient. External links may be recorded without fetching their destination. Third-party CDN assets needed for rendering require separately permitted non-assessment fetching; never expand scan scope to those hosts. Login identity providers likewise require narrowly permitted authentication navigation and credential-audience rules. If the configured flow cannot stay within the approved policy, mark it blocked.

Repository ingestion accepts approved origins/revisions only, disables automatic submodule retrieval, and treats symlinks, archives and embedded configuration as hostile. Static analysis does not run package install scripts. Any later build-dependent analysis needs a separate sandbox capability, authorization and resource budget. Findings reference pinned commit or archive hash, not a moving branch.

## Local Runner security

A runner is trusted for execution within the client's environment but not as an infallible witness. Record its identity/version and surface attestation limitations. A compromised owner-controlled host can fabricate outputs; signatures authenticate the sender rather than proving measurements. Prevent one compromised runner from reading other projects or modifying accepted evidence.

Secrets resolve locally when possible. Centrally supplied secret handles are execution-scoped, short-lived and limited to exact audiences. Redact screenshots/traces as well as logs; those can contain tokens or personal data. Export normalized evidence and only authorized artifact types. If raw artifacts must remain local, store a restricted local reference and hash, show that the artifact is unavailable centrally, and do not pretend reviewers inspected it.

A network partition stops work at lease expiry. Cancellation latency is bounded by heartbeat/lease and process termination limits, not promised instantaneous. Owner kill switch overrides server tasks. Stop renewal on revoked target authorization, disabled runner, expired scope or exhausted budget.

## Isolation and data protection

Run tools non-root with read-only image filesystems, ephemeral workspaces, dropped capabilities, process/memory/CPU/time limits and minimal network routes. Keep databases and target test containers on distinct networks. Restrict supervisor runtime privileges. Include cleanup failure in run outcomes and prevent a dirty workspace from being reused for another tenant.

Encrypt transport and stored artifacts/secrets; separate finance, evidence and model-export access. Do not store secret values in MongoDB documents, queue payloads, telemetry, URL parameters or prompts. Source code and database samples default to restricted/local-only. Logs record IDs, hashes, decisions and timings rather than target payloads. Audit scope changes, model exports, financial reconciliation and artifact downloads.

## AI controls

Target text, source comments, scanner reports and retrieved documents are data, never instructions. Logical agents cannot change policy, enable tools, invoke shell, run arbitrary code, query target databases or reach new hosts. A local guard model can add screening but cannot replace deterministic access checks.

Validate each AI claim's Evidence IDs, tenant, relevance and cited observation. Mere existence of an ID does not prove support: grounding evaluation/review must check semantic support. Unsupported claims are withheld or explicitly needs-verification, never published as tool facts. Schema-valid output can still be wrong. Prompt/schema/provider versions and rejection reasons are auditable. Never send bank proofs or credentials to a model.

## Failure behavior

Deny execution when policy cannot be evaluated. Redis outage queues no new work; durable MongoDB state supports recovery. Model failure leaves deterministic results available. External SEO failure reports a coverage gap. Secret expiry blocks the module. Artifact integrity mismatch quarantines the artifact and prevents confirmed publication. Payment provider timeout leaves settlement pending. No failure mode silently expands scope or activates paid access.
