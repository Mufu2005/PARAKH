# PARAKH architecture baseline

Architecture baseline • 29 October 2026 • Design version 0.1

The monorepo now contains a setup-only scaffold. See [scaffold decisions](11-scaffold-decisions.md), [validation](12-scaffold-validation.md), and the [repository README](../README.md). The original architecture below describes planned behavior, not completed features.

PARAKH is an automated software quality, security and SEO assessment platform for authorized web applications. This package defines a MERN control plane, isolated deterministic execution, and a separate controlled AI interpretation service. It contains design documents only: no application scaffolding, executable adapters, scanners, deployments, training scripts or production features.

## Read order

1. [Architecture and monorepo](01-architecture.md)
2. [Assessment modes and lifecycle](02-assessment-lifecycle.md)
3. [Data model](03-data-model.md)
4. [Versioned interfaces](04-interfaces.md)
5. [Security and trust boundaries](05-security-boundaries.md)
6. [Sequence diagrams](06-sequence-diagrams.md)
7. [Billing and subscriptions](07-billing-subscriptions.md)
8. [Dataset and model evaluation boundaries](08-ai-datasets-evaluation.md)
9. [Milestones and feature dependencies](09-milestones-dependencies.md)
10. [Decisions and verification plan](10-decisions-verification.md)

## Authority and traceability

The supplied `AGENTS(1).md` is treated as the project's AGENTS.md. The supplied `Final Proposal-PARAKH.docx`, titled September 2026, is treated as the latest approved proposal as identified by the user; independent panel approval has not been verified. The project workspace contained no implementation to reconcile. Neither source is modified.

| Requirement                                        | Source                                      | Design location |
| -------------------------------------------------- | ------------------------------------------- | --------------- |
| MERN, queues, FastAPI, adapters and Local Runner   | Proposal 5.3–5.4 and 9; AGENTS Architecture | 01, 04, 05      |
| Black-box, white-box, full; access-aware coverage  | Proposal 6.1–6.2                            | 02              |
| Deterministic modules                              | Proposal 5.5, 6.3–6.5, 11                   | 04, 09          |
| Controlled AI and evidence grounding               | Proposal 5.6, 6.5–6.6                       | 03–06, 08       |
| Known-defect evaluation                            | Proposal 5.7 and 11.2                       | 08, 10          |
| FYP-I 45%, FYP-II 55%                              | AGENTS Project identity                     | 09              |
| Billing and bank reconciliation in FYP-I           | AGENTS Priorities and Hard safety rules     | 03, 07, 09      |
| Conditional industry data and optional fine-tuning | AGENTS FYP-II priority 7                    | 08, 09          |

Billing and conditional fine-tuning are explicit AGENTS requirements, not claims that those details appear in the proposal's milestone list. The proposal places the Trustworthy AI module in FYP-II; essential deterministic authorization and scope enforcement start in FYP-I because safe execution depends on them. FYP-II extends that foundation to model outputs and grounding.

Weights are proposed planning allocations, not completion percentages or academic marks earned. Runtime versions, hosting vendor, payment provider, prices and retention periods remain implementation decisions. All examples describe proposed contracts rather than implemented behavior.

## Why evidence comes from tools

Tools produce reproducible observations with versions, inputs, timestamps, scope and artifacts. Those observations can still contain scanner false positives or incomplete coverage. AI interprets the observations: it proposes relationships, candidate tests, probable causes and remediations. An AI explanation cannot create a missing measurement or prove causality. Every technical claim must resolve to tool Evidence or a verified record; inferred causes remain probable or need verification until independently tested. A successful job means execution completed, not that the application is defect-free.
