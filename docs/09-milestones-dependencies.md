# Milestones and feature dependency map

The following allocations total 100 planning units: FYP-I 45 and FYP-II 55. They are proposed relative effort/scope weights, not a claim of progress. Exact dates depend on the university calendar. FYP-I is planned for Fall 2026 and FYP-II for Spring 2027, consistent with the proposal. Every milestone includes tests and documentation; optional work cannot displace mandatory gates.

## FYP-I 45 percent

| ID    | Deliverable                                                                                  | Weight | Depends on                 | Acceptance gate                                                                                                     |
| ----- | -------------------------------------------------------------------------------------------- | -----: | -------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| I1    | Requirements, architecture, UI flows, contracts and security/data design                     |      6 | Approved sources           | Review scope, modes, lifecycle, billing and evidence boundaries; this package is the architecture contribution only |
| I2    | Identity, tenant/project/target authorization and assessment foundation                      |      8 | I1                         | Cross-tenant denial, immutable scope approval and draft lifecycle demonstrated                                      |
| I3    | Plans, subscription/invoice/usage models, sandbox checkout and bank reconciliation           |      5 | I2                         | Proof alone cannot activate; duplicate settlement and quota-race tests pass                                         |
| I4    | Queues, Local Runner, capability discovery, adapter contracts, evidence/artifacts            |     10 | I2; I3 for metered starts  | Authorized local fixture executes; cancellation, revocation, retry and stale-result rejection demonstrated          |
| I5    | Playwright UI, Lighthouse and axe                                                            |      6 | I4                         | Authorized fixture produces traceable observations, screenshots/traces and explicit automated limits                |
| I6    | Custom technical SEO, passive ZAP/config checks and initial MongoDB/PostgreSQL test adapters |      6 | I4; I5 observation support | Bounded crawling; passive scope; test DB read checks; no production writes                                          |
| I7    | Initial dashboard/report, integration tests and controlled demo                              |      4 | I3–I6                      | Coverage, evidence and failures visible; authorization-to-report flow passes                                        |
| Total |                                                                                              |     45 |                            |                                                                                                                     |

FYP-I gate: a working deterministic platform accepts authorized targets, discovers implemented capabilities, executes permitted modules, retains traceable evidence and displays a consolidated report. AI is not needed to pass this gate. Initial DB work focuses on bounded schema/index/integrity checks against test systems; advanced CRUD is deferred.

## FYP-II 55 percent

| ID    | Deliverable                                                                                            | Weight | Depends on                      | Acceptance gate                                                                             |
| ----- | ------------------------------------------------------------------------------------------------------ | -----: | ------------------------------- | ------------------------------------------------------------------------------------------- |
| II1   | Advanced API/OpenAPI, DB validation and non-production k6                                              |      9 | I7                              | Schema coverage, explicitly permitted test writes and hard load limits validated            |
| II2   | Semgrep, Trivy and SonarQube white-box coverage                                                        |      8 | I4, I7                          | Pinned source analysis with isolated ingestion and full-mode coverage accounting            |
| II3   | External off-page SEO provider; optional verified Search Console inputs                                |      4 | I6, I7                          | Provider estimates distinguished from owner-verified data; outage/quota gaps visible        |
| II4   | Local/cloud provider boundary and structured TestCaseSpec interpretation                               |      8 | I5, I7, schema/policy contracts | Validated proposals run only after policy and required approval; no arbitrary code          |
| II5   | CrewAI workflows, grounding, prompt-injection defenses, AI audit                                       |      8 | II4, I4 safety foundation       | Malicious target content cannot grant execution; unsupported claims are labeled/rejected    |
| II6   | Evidence correlation, deterministic scoring, proposed remediation and retests                          |      8 | II1, II2, II5                   | Traceable correlations, versioned scoring and comparable retests without invented causality |
| II7   | Final dashboard/report, benchmarks, cost evaluation, documentation and available practitioner feedback |     10 | II1–II6                         | End-to-end demo and measured evaluation with limitations and reproducible protocol          |
| Total |                                                                                                        |     55 |                                 |                                                                                             |

Conditional post-core work: authorized real-site evaluation and dataset collection if a willing collaborator exists; optional LoRA/QLoRA only after the gate in 08. These are not required 55-unit completion claims. Search Console, issue/CI integrations and additional databases remain optional. Absence of industry access is reported honestly and controlled-fixture evaluation proceeds.

## Feature dependency map

```mermaid
flowchart TD
  I1["I1 Design and contracts"] --> I2["I2 Identity and scope"]
  I2 --> I3["I3 Billing and limits"]
  I2 --> I4["I4 Orchestration and runner"]
  I3 --> I4
  I4 --> I5["I5 Browser quality"]
  I4 --> I6["I6 SEO security and DB foundations"]
  I5 --> I7["I7 FYP-I integration gate"]
  I6 --> I7
  I7 --> II1["II1 API DB and load"]
  I7 --> II2["II2 White-box"]
  I7 --> II3["II3 External SEO"]
  I7 --> II4["II4 AI and TestCaseSpec"]
  II4 --> II5["II5 Controlled agents"]
  II1 --> II6["II6 Correlation and retests"]
  II2 --> II6
  II5 --> II6
  II3 --> II7["II7 Final evaluation"]
  II6 --> II7
  II7 --> Optional["Consent-dependent data and optional tuning"]
```

Design work for later modules can proceed in parallel; their production execution cannot bypass foundation gates. Basic policy exists in I2/I4, while AI-specific controls are implemented in II4/II5.

## Module capability prerequisites

| Module                  | Required inputs                                       | Operation / execution boundary                                              | Phase |
| ----------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------- | ----- |
| Playwright UI           | Authorized URL; optional session; approved scenarios  | Read navigation by default; writes separately approved                      | I     |
| Lighthouse              | Reachable scoped page; resource budget                | Repeated page loads bounded as active traffic even though observational     | I     |
| axe                     | Rendered scoped page                                  | Automated accessibility subset only                                         | I     |
| Custom SEO              | Crawlable scoped pages and crawl budget               | robots/sitemap/directive parsing; external links not automatically followed | I     |
| Passive ZAP/config      | Approved bounded traffic observations                 | No active attack mode; even baseline crawling must obey policy              | I     |
| Initial DB              | Authorized test DB binding and read credentials       | MongoDB/PostgreSQL only; no platform DB reuse                               | I     |
| Advanced API            | Approved endpoint inventory/OpenAPI; optional session | Read/schema checks; mutating operations need separate permission            | II    |
| Advanced DB             | Test fixtures, schema scope and cleanup plan          | Explicit write approval; ambiguity prevents blind retry                     | II    |
| k6                      | Non-production target and signed load limits          | Bounded VUs/rate/duration; stop conditions                                  | II    |
| Semgrep/Trivy/SonarQube | Pinned approved repo/archive/container digest         | Source isolation; no arbitrary build hooks                                  | II    |
| External SEO            | Scoped domain/provider credential and budget          | Estimates labeled with source and retrieval date                            | II    |
| AI generation/analysis  | Accepted Evidence, approved provider and policy       | Structured proposals only                                                   | II    |

## First implementation slice after architecture approval

Build only identity/organization isolation and a project-target-authorization-to-draft-assessment flow, using the approved contract shapes. Include a read-only coverage placeholder explicitly labeled not evaluated. Acceptance: tenant B cannot read tenant A's target; an expired authorization cannot approve a plan; a URL alone cannot authorize execution; revisions prevent stale approvals. No scanner, model, runner execution or payment integration in that first slice. Subsequent slices add a fixture-only no-op adapter before integrating real tools.
