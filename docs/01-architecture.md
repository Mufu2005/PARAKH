# Architecture and monorepo

## System responsibilities

Use a modular monorepo rather than separate repositories or many independently deployed domain services. Keep the Express control plane modular while separating execution processes and AI by trust and resource needs.

| Component                    | Responsibility                                                                                         | Must not do                                                   |
| ---------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| React web with TypeScript    | Projects, scope approval, coverage, assessment progress, evidence, reports, billing views              | Hold tool credentials, authorize actions by UI controls alone |
| Express TypeScript API       | Authentication, tenant access, policy, domain state, billing, signed runner leases, result ingestion   | Run scanners in request handlers                              |
| Node TypeScript workers      | Outbox dispatch, orchestration, normalization, report preparation, AI requests, approved tool dispatch | Treat queue delivery as proof of authorization                |
| Python FastAPI agent service | CrewAI logical roles, provider abstraction, validated TestCaseSpec and interpretation proposals        | Direct shell, scanner, database or target access              |
| PARAKH Local Runner          | Outbound lease polling, local policy enforcement, isolated execution, redaction and result upload      | Become a general remote shell or expose the internal network  |
| Central execution supervisor | Launch allow-listed tool containers for public authorized targets                                      | Share tenant credentials or network namespaces                |
| MongoDB                      | Authoritative application records, state transitions, outbox, usage and payment ledgers                | Store large binaries or act as the assessed client's database |
| Redis or Valkey with BullMQ  | Delivery, locks, bounded retries, progress transport                                                   | Be the only record of billing or assessment state             |
| Artifact storage             | Encrypted screenshots, traces, raw reports, source snapshots where permitted                           | Serve private raw artifacts through public URLs               |

The Local Runner uses Node/TypeScript and the same execution contracts as central workers. Python is reserved for AI workflows. The API owns writes to domain collections; worker and execution-service identities access only their required repositories or authenticated internal endpoints. AI has no direct MongoDB credentials. Local Runners never connect directly to platform MongoDB or Redis.

## Proposed repository layout

Paths below are planned; this deliverable creates only `/docs`.

| Path                                                        | Ownership                                                                                                           |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `apps/web/`                                                 | React UI and typed API client                                                                                       |
| `apps/api/`                                                 | Express modules: identity, organizations, projects, targets, authorizations, assessments, results, billing, runners |
| `apps/worker/`                                              | Node orchestration, dispatcher, ingestion, reporting and AI queue consumers                                         |
| `services/local-runner/`                                    | Enrollment, leases, local scope policy and execution supervisor                                                     |
| `services/agent/`                                           | FastAPI, CrewAI workflows, provider adapters and output validation                                                  |
| `packages/contracts/`                                       | Canonical JSON Schema, OpenAPI and event schema sources                                                             |
| `packages/contracts-ts/`                                    | Generated TypeScript representations and validators                                                                 |
| `services/agent/generated/`                                 | Generated Python/Pydantic representations                                                                           |
| `packages/domain/`                                          | Framework-independent lifecycle and policy concepts                                                                 |
| `packages/tool-sdk/`                                        | Future approved adapter implementations and manifests                                                               |
| `packages/api-client/`                                      | Generated web/client API bindings                                                                                   |
| `packages/config/`                                          | Shared lint/build/test conventions; no secrets                                                                      |
| `infra/docker/`                                             | Future Compose topology, image definitions and network policy configuration                                         |
| `tests/contracts/`, `tests/integration/`, `tests/fixtures/` | Contract conformance and controlled fixtures                                                                        |
| `docs/`                                                     | This architecture baseline and future decision records                                                              |

Use a Node workspace manager with one lockfile; use npm workspaces and independent Python dependency locking. Pin tool images by digest and dependency versions during implementation. Do not import API internals into the web or Python service. Contracts are language-neutral sources, not TypeScript-only types copied manually into Python. Generate and drift-check bindings in future CI.

## Component topology

```mermaid
flowchart TD
  Web["React web"] --> API["Express API and policy"]
  API --> DB["MongoDB and outbox"]
  DB --> Dispatch["Node outbox dispatcher"]
  Dispatch --> Q["BullMQ on Redis or Valkey"]
  Q --> W["Node workers"]
  W --> Central["Central execution supervisor"]
  W --> AI["FastAPI agent service"]
  AI --> Model["Local model or approved cloud provider"]
  Central --> Public["Authorized public target"]
  Runner["Local Runner"] --> API
  Runner --> Private["Authorized private target"]
  Central --> Ingest["Result and artifact ingestion"]
  Runner --> Ingest
  Ingest --> DB
  Ingest --> Store["Protected artifact storage"]
```

Runner arrows to the API represent outbound requests and responses, not inbound connectivity. Workers create runner tasks through the API; runner leases are not BullMQ payloads exposed to client networks.

## Docker and deployment topology

Future Compose profiles: `core` (web/API/workers/MongoDB/queue/artifact storage), `agent` (FastAPI and configured local model endpoint), `tools` (ephemeral approved execution images), and `demo` (isolated known-defect fixtures). A Local Runner installation is a separate deployment in the target owner's network. Docker alone does not enforce tenant or network authorization.

MongoDB runs as a replica set where transactions are required, including single-node development configuration. Platform MongoDB and Redis/Valkey have no public port exposure in deployment. Only HTTPS ingress is public; internal service identities and network restrictions protect worker/API/agent traffic. Tool containers have no control-plane datastore access. Separate tool egress from core application and model-provider egress.

Use an object-storage abstraction: an S3-compatible service is a proposed local option; no vendor is required. LM Studio can run on the operator host rather than inside Compose; allow only its configured endpoint from the agent network. A container's localhost is its own namespace. Runner target bindings explicitly map owner-approved host/Docker service endpoints; never assume `localhost` resolves to the assessed app.

Do not mount a host Docker socket into the API, web or scanner containers. A dedicated constrained supervisor may manage containers using a separately protected runtime; the supervisor is a privileged trust boundary. No privileged tool containers, host networking by default, broad host mounts, or arbitrary image names from users/models.

## Reliability and resource control

Write assessment state, usage reservation and outbox event atomically in MongoDB. A dispatcher publishes stable job IDs; duplicate delivery is expected. Each worker atomically claims an execution attempt with a lease generation/fencing token. Reject results from stale generations. A recovery worker reconciles unfinished outbox records and expired leases with MongoDB; Redis loss must not erase domain history.

Separate discovery, execution, normalization, reporting and AI queues. Apply global, per-tenant, per-target and per-runner concurrency caps. As a proposed starting policy, read-only infrastructure operations get at most two retries with backoff and jitter; validation, authorization, unsupported-capability and policy failures do not retry. Never blindly retry a potentially mutating operation after an ambiguous outcome. Require reconciliation and, when needed, new human approval. Tool timeouts and process/container termination are independent of queue retry settings.

Cancellation is a durable control-plane command, checked before leasing, before each operation and during heartbeat renewal. Deny renewal on revocation. Stop local work when a short lease expires; a runner partition cannot grant indefinite offline permission. Proposed heartbeat 10 seconds and lease 30 seconds require later validation and stricter settings for higher-risk operations. Retain accepted evidence after cancellation, mark coverage incomplete and settle measured usage.

BullMQ stall recovery can redeliver work; idempotency and fencing belong in PARAKH. Redis/Valkey compatibility must be tested for the pinned version combination before deployment.

References checked 29 October 2026: [BullMQ stalled jobs](https://docs.bullmq.io/guide/workers/stalled-jobs), [idempotent jobs](https://docs.bullmq.io/patterns/idempotent-jobs), [Redis compatibility](https://docs.bullmq.io/guide/redis-tm-compatibility/). These support queue behavior; the topology and limits above are PARAKH design choices.
