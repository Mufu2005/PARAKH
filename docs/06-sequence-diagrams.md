# Sequence diagrams

Diagrams describe future behavior. No sequence has been executed by this architecture task.

## Approval and durable enqueue

```mermaid
sequenceDiagram
  actor User
  participant API as API and policy
  participant DB as MongoDB
  participant Dispatch as Outbox dispatcher
  participant Queue as BullMQ
  User->>API: Approve scope and discovered plan hash
  API->>DB: Validate membership, grant and capability revision
  alt Missing permission or stale plan
    API-->>User: Reject with specific reason
  else Valid plan
    API->>DB: Transaction: approval, usage reservation, queued state, outbox
    API-->>User: Accepted assessment ID
    Dispatch->>DB: Read unpublished event
    Dispatch->>Queue: Publish stable job ID
    Queue-->>Dispatch: Acknowledge
    Dispatch->>DB: Mark event published
  end
```

Discovery precedes this sequence under a separate limited permit. A crash after queue publication but before outbox acknowledgement can duplicate delivery; execution claims and event IDs absorb it.

## Private assessment and result ingestion

```mermaid
sequenceDiagram
  participant Runner as Local Runner
  participant API as API and policy
  participant Target as Private target
  participant Store as Artifact storage
  participant DB as MongoDB
  Runner->>API: Poll with runner identity and capability revision
  API->>DB: Claim task and issue fenced lease
  API-->>Runner: Signed permit and approved adapter config
  Runner->>Runner: Check signature, expiry, local scope and limits
  Runner->>Target: Execute approved deterministic operations
  loop While within deadline
    Runner->>API: Renew lease and check cancellation
    API-->>Runner: Renewal or stop
  end
  Runner->>API: Request scoped upload tickets
  API-->>Runner: Short-lived upload tickets
  Runner->>Store: Upload permitted redacted artifacts
  Runner->>API: Submit result manifest and hashes
  API->>Store: Verify finalized artifacts
  API->>DB: Accept once for current fencing token
  API-->>Runner: Accepted or stale/quarantined
  Runner->>Runner: Cleanup isolated workspace
```

In actual execution, heartbeat and cancellation run concurrently with tool work. Every target operation still passes local policy. Central execution uses the same permit/result contracts with the central supervisor instead of the Local Runner.

## AI proposal to controlled execution

```mermaid
sequenceDiagram
  participant Worker as Node worker
  participant Agent as FastAPI and CrewAI
  participant Model as Approved model
  participant Policy as Policy and reviewer
  participant Executor as Approved interpreter
  Worker->>Agent: Sanitized Evidence and constrained purpose
  Agent->>Model: Untrusted observations plus output schema
  Model-->>Agent: Interpretation or TestCaseSpec proposal
  Agent->>Agent: Parse and schema validation
  Agent-->>Worker: Typed proposal with Evidence IDs
  Worker->>Policy: Grounding, tenant, scope, effects and budget checks
  alt Invalid, unsupported or denied
    Policy-->>Worker: Reject and audit reasons
  else Requires approval
    Policy->>Policy: Authorized human reviews exact spec hash
    Policy-->>Worker: Approved spec and permit
    Worker->>Executor: Interpret allow-listed actions
    Executor-->>Worker: New tool Evidence and execution outcome
  end
```

Interpretation-only outputs are published with probable/needs-verification labels after grounding review; they do not require an execution permit because no tool action follows. Human approval cannot override an absolute platform prohibition.

## Revocation during execution

```mermaid
sequenceDiagram
  actor Owner
  participant API as API and policy
  participant DB as MongoDB
  participant Runner as Execution runner
  Owner->>API: Revoke target grant
  API->>DB: Record revocation and cancellation outbox
  Runner->>API: Renew current lease
  API-->>Runner: Deny renewal and stop
  Runner->>Runner: Terminate tool and cleanup
  Runner->>API: Stop acknowledgement and partial manifest
  API->>DB: Preserve accepted evidence and settle measured usage
  Note over API,Runner: If disconnected, local lease expiry forces stop
```

The platform enters cancelling immediately and records cancelled only after termination acknowledgement or bounded lease expiry. Late results cannot make the assessment completed.

## Bank transfer reconciliation

```mermaid
sequenceDiagram
  actor Customer
  participant API as Billing API
  participant Finance as Finance administrator
  participant Bank as Actual bank records
  participant DB as MongoDB
  Customer->>API: Invoice reference and proof image
  API->>DB: Store restricted proof and pending payment
  API-->>Customer: Submitted, awaiting verification
  Finance->>Bank: Verify settlement, amount, currency and reference
  Bank-->>Finance: Actual transaction record
  Finance->>API: Reconcile with unique transaction reference
  API->>DB: Transaction: settle payment, pay invoice, activate subscription, audit
  API-->>Customer: Verified subscription state
```

A receipt alone does not activate access. Gateway sandbox flow uses verified signature plus server-side payment confirmation, checks invoice/amount/currency and handles duplicate/out-of-order events idempotently.
