# Decisions and verification plan

## Architecture decisions

| Decision                                                     | Rationale and tradeoff                                                                                                 |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| MERN modular control plane with separate workers             | Keeps the mandated stack and reduces operational complexity while isolating slow work                                  |
| Python FastAPI for logical AI workflows                      | Matches CrewAI ecosystem without moving authorization or data ownership into AI                                        |
| Language-neutral shared schemas                              | Prevents TypeScript/Python/runner drift; requires generation and compatibility discipline                              |
| MongoDB is domain source of truth; BullMQ is delivery        | Supports recovery and billing consistency despite queue redelivery; needs outbox/reconciliation                        |
| Shared ToolAdapter contracts for local and central execution | Normalizes diverse tools and preserves portability; adapters still need specific safety validation                     |
| Immutable Evidence and reviewable Findings                   | Separates observation from interpretation and supports false-positive review; more records and artifact lifecycle work |
| Outbound Local Runner with expiring leases                   | Supports private systems without inbound network access; partitions interrupt runs                                     |
| Full assessment is access-combined, not complete assurance   | Honest scope and reporting; may require users to supply more inputs                                                    |
| Billing in FYP-I                                             | Required by AGENTS; reserve five planning units without replacing evidence foundation                                  |
| Training is conditional post-core research                   | Avoids a critical dependency on unavailable industry data and hardware                                                 |

## Proposed verification matrix

These tests are acceptance criteria for later implementation. They were not run in this architecture-only task.

| Area                 | Required verification                                                                                                                    |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Tenant authorization | Cross-org IDs in paths, bodies, evidence links, uploads, progress streams and runner claims are denied                                   |
| Scope                | Redirects, DNS rebinding, IPv6, encoded paths, third-party links and private addresses cannot escape authorization                       |
| State machine        | Invalid transitions rejected; concurrent start requests produce one effective run/reservation                                            |
| Queue recovery       | Duplicate events, worker crash, Redis restart and outbox replay do not duplicate accepted findings or charges                            |
| Runner               | Revocation, expiry, stale fencing token, replay and disconnection stop or reject work as designed                                        |
| Adapters             | Version mismatch, malformed reports, oversized artifacts, parser failure and cleanup failure produce explicit outcomes                   |
| Evidence             | Each published finding resolves to same-tenant evidence and provenance; hash mismatch blocks artifact publication                        |
| TestCaseSpec         | Arbitrary code/actions rejected; edited spec invalidates approval; side effects require independent permission                           |
| AI                   | Injection attempts cannot change grants; fabricated IDs rejected; unsupported semantic claims flagged; no cloud fallback without consent |
| Billing              | Forged/duplicate receipt cannot activate; webhook duplicates/out-of-order events and concurrent quota reservations handled               |
| Dataset              | Missing consent blocks export; splits exclude shared lineage; revoked data use is tracked across derivatives                             |
| Report               | Missing access/failed modules shown as gaps; completed does not mean no defects; tool and AI labels remain distinct                      |

## Open decisions before corresponding implementation

Choose supported Node/Python/tool versions and test their compatibility; runtime versions are deliberately not guessed here. Confirm payment sandbox provider, currencies/prices and finance-verification responsibilities. Choose artifact/secret storage and explicit retention durations. Confirm supervisor-approved evaluation thresholds, hardware budget, local model size/license and any cloud API constraints. Define production route allow-lists and supported authentication flows for the initial fixtures. Confirm actual semester dates before assigning calendar deadlines.

Risks remain: Docker is not a complete sandbox; owner-controlled runners can fabricate results; scanner output can contain false positives; known-defect benchmarks do not establish general production accuracy; full coverage depends on supplied access; local model hardware demand may constrain concurrency. These risks are addressed through isolation, provenance labels, scope accounting and measured evaluation rather than unsupported guarantees.

## Deliverable validation

Architecture package checks verify expected Markdown files, relative links, code-fence balance, required scope terms, phase-weight totals and absence of executable application/configuration files. Manual review checks mode/state/contract consistency and source alignment. These are documentation checks, not application, scanner, security or model tests. Mermaid source is included for repository rendering; no rendered diagram validation is claimed.
