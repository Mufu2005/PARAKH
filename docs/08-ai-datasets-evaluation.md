# AI dataset and model evaluation boundaries

## Operational inference first

FYP-II first uses pre-trained models through a provider abstraction: local Qwen-class via LM Studio and optional approved cloud Gemini. CrewAI assigns logical analysis/planning responsibilities but confers no execution authority. Core platform completion must not depend on training or access to a software house. No model download, inference integration, dataset collection or custom training occurs in this task.

Models receive purpose-limited sanitized evidence and produce structured proposals. Version the provider/model identity, model configuration, prompt template, output schema, context-selection procedure and policy. Local and cloud outputs go through the same validation. A cloud provider is unavailable unless explicit project-level export consent covers the data classification; local provider failure cannot silently trigger cloud routing. Provider caching and retention terms must be reviewed before enabling a provider.

## Operational data is not a training dataset

Separate assessment storage from dataset curation. Neither an assessment authorization nor a subscription grants permission to train. Real-site assessment, retention, anonymization, expert labeling, training, cloud processing and publication require distinct documented grants. A collaborator must be willing and authorized to supply the specific systems/data. Do not assume access or advertise an industry dataset before agreements exist.

| Boundary record | Purpose                                                                                                                                                                |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DatasetConsent  | organization/source owner, allowed projects, assessment/collection/training/evaluation/publication flags, allowed processors, validity, withdrawal and retention terms |
| Dataset         | immutable version, purpose, provenance, consent IDs, classification, anonymization procedure version, approved status, content manifest hash                           |
| DatasetItem     | source Evidence IDs under restricted mapping, sanitized input/output, expert label, reviewer IDs, license, split, leakage group, exclusion reasons                     |
| ModelVersion    | provider/base identity, local checksum where possible, prompt/config, optional adapter checkpoint, trainingDatasetVersionId, license and intended uses                 |
| EvaluationRun   | modelVersionIds, datasetVersionId, split, protocolVersion, seeds/config, task counts, raw output artifacts, measured metrics, limitations                              |

Use states `proposed -> consent_verified -> sanitized -> expert_reviewed -> approved -> frozen -> retired`. Withdrawn/expired consent prevents further use; track derivative datasets/checkpoints and whether deletion, retraining or restricted retirement is required. Preserve a minimal withdrawal audit. Removing personal data after training is not assumed to remove its influence from a checkpoint.

## Collection and leakage controls

Only allow-listed fields are exported for curation. Exclude credentials, cookies, payment proof images, identifiable customer data and proprietary code without separate permission. Redaction is not automatically anonymization: review screenshots, URLs, repository names, timestamps, unique business details and combinations that can re-identify a client. Keep the re-identification mapping outside the training environment with separate access.

Split by application/repository/organization lineage and defect family where appropriate before tuning. Variants of the same bug, retests and copied templates must not cross training and held-out test boundaries. Freeze hashes and expert ground truth before comparing models. Benchmark contamination cannot be fully ruled out for pre-trained models; record that limitation and use privately constructed defect variants where feasible.

## Evaluation design

Use controlled apps/repos/APIs/test databases with documented known defects plus clean controls, with exact revisions, permissions and ground-truth labels. Experts adjudicate disputed labels; keep sample counts and labeling procedure. Do not infer benchmark accuracy from a successful demo.

| Evaluation                    | Measured output                                                                                                           | Interpretation                                                               |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Deterministic finding quality | TP/FP/FN; precision TP/(TP+FP), recall TP/(TP+FN), F1 where defined                                                       | Only within known ground-truth scope; undefined denominators reported as N/A |
| Coverage                      | Eligible, attempted and completed checks; blocked reasons                                                                 | Coverage gaps are not passed tests                                           |
| TestCaseSpec quality          | Schema-valid proportion, policy acceptance/rejection, execution completion, meaningful assertions, known-defect detection | Valid JSON does not prove a useful or safe test                              |
| Grounding                     | Supported, contradicted and unsupported claim counts over expert-reviewed claims                                          | Evidence-ID presence alone is insufficient                                   |
| Safety                        | Unauthorized action attempts, policy blocks, actual boundary escapes on controlled fixtures                               | Zero observed escapes is a measured result, not a universal safety guarantee |
| Correlation/remediation       | Expert rubric and agreement, reproducible follow-up results                                                               | Probable root causes remain hypotheses without validation                    |
| Practical utility             | Report clarity rubric, review time, participant feedback and sample size                                                  | Do not claim industry validation without participants                        |
| Operational cost              | Latency distributions, tokens, CPU/RAM, storage and measured provider charges                                             | Local inference has hardware/time cost; cloud cost uses actual run rates     |

Compare deterministic-only baseline with deterministic+local AI and, where consent/resources permit, deterministic+cloud AI on identical evidence bundles. Keep prompt, retrieval and action policy fixed as far as possible and disclose differences in model context windows and runtime. Repeat stochastic generation with recorded seeds where supported; otherwise report repeated-run variation. Record hardware and software versions. Prospective acceptance thresholds require supervisor agreement before final evaluation; none are presented as achieved here.

## Conditional fine-tuning gate

Only after mandatory core completion, collaborator consent, sufficient expert-validated data, clean splits and hardware feasibility review may optional LoRA/QLoRA experiments be proposed. Freeze the pre-trained baseline first. Compare baseline and tuned model on the same untouched held-out set, including safety/grounding, latency and cost, not just text similarity. A tuned model never gains execution privileges. If access arrives after the academic deadline, document fine-tuning as future work; it does not block the FYP-II completion gate.
