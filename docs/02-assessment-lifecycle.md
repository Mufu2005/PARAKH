# Assessment modes and lifecycle

## Modes describe inputs, not permission

| Mode      | Minimum inputs                                                      | Eligible coverage                                                                                             | Missing access behavior                                           |
| --------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Black-box | Authorized running URL                                              | Browser/UI, Lighthouse, axe, technical SEO, passive security; configured/discovered API behavior within scope | No source or database coverage inferred from a URL                |
| White-box | Authorized repository or source archive and immutable revision/hash | Semgrep, Trivy and SonarQube supported source/dependency checks                                               | No runtime tests or live reachability assumed                     |
| Full      | Authorized running target plus authorized source revision           | Union of runtime and source checks; optional OpenAPI, test DB and SEO owner/provider data                     | Report absent optional surfaces; full is not exhaustive assurance |

Reject a full-mode start missing either required surface; the user can explicitly choose black-box or white-box instead. API and DB attachments do not redefine mode. Target databases are customer test systems, separate from PARAKH MongoDB. Off-page SEO provider results are third-party observations; a crawler cannot derive internet-wide backlink or traffic data. Private sites may have technical checks but SEO visibility can be not applicable.

## Authorization record

An organization-authorized approver records target ownership or written client permission, verification method and evidence reference, exact hosts, schemes, ports, path prefixes/exclusions, repository/revision scope, database/schema/collection scope, environment, allowed operation classes and module IDs, start/end times, credentials by reference, data export permissions and limits. URL possession and successful login do not establish permission. Domain-control verification supports ownership but does not establish permission to test a shared third-party service.

Operation classes: `observe`, `navigate_readonly`, `authenticated_read`, `api_read`, `source_read`, `db_read`, `ui_write_test`, `api_write_test`, `db_write_test`, `load_test`, `active_security`. Production starts with conservative observations; browser navigation can trigger side effects, so method checks alone are insufficient. Deny risky routes/actions and unknown effects. This roadmap allows k6 only for staging/disposable non-production targets. Active intrusive security is not enabled in the planned core modules.

Approval produces an immutable scope snapshot and hash, expiry and revocation version. Changes require a new revision and invalidate pending approval/leases. A permit is the intersection of organization role, project access, valid target authorization, local runner policy, current capabilities, module policy and entitlement. A paid plan never grants target permission. Recheck at request, lease, operation and artifact-export boundaries.

## Capability discovery

1. Validate metadata without contacting the target: inputs, scope, environment, repository identity and required attachments.
2. Obtain a limited discovery permit. Probe only approved endpoints using bounded requests, or use local inventory; do not crawl unapproved networks to discover scope.
3. Record runner reachability, credential/session validity, repo revision, optional OpenAPI schema validity, database engine/permissions, installed adapter/tool versions and resource limits.
4. Produce a versioned CapabilityProfile with observation time, expiry, source Evidence IDs and a matrix for each module.
5. Freeze the proposed module plan; require explicit approval for any newly requested action class or expanded scope. Preflight again before execution and after relevant input changes.

Capability statuses: `available`, `missing_input`, `unsupported`, `unreachable`, `unauthorized`, `policy_blocked`, `not_applicable`, `resource_unavailable`. An unavailable capability is never a passed test. Reachability says nothing about ownership. Discovery that cannot safely prove a capability marks it unknown/missing, not available.

The report lists requested, eligible, attempted, completed, failed, skipped and blocked modules, plus reasons. Report test counts and automated limitations separately; do not invent a universal quality score. A deterministic later score requires a published versioned formula and coverage context.

## Assessment state machine

```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> discovering: valid discovery permit
  discovering --> awaiting_approval: capability profile ready
  discovering --> failed: discovery cannot finish
  awaiting_approval --> queued: plan approved and usage reserved
  queued --> running: execution lease granted
  queued --> blocked: authorization or capability changed
  blocked --> discovering: revised inputs and permit
  running --> finalizing: selected runs terminal
  running --> cancelling: stop or revocation
  queued --> cancelling: cancel
  finalizing --> completed: coverage plan satisfied
  finalizing --> partial: usable evidence with gaps
  finalizing --> failed: no usable result or fatal integrity failure
  finalizing --> cancelling: cancel
  cancelling --> cancelled: work stopped or leases expired
  draft --> cancelled: discard
  discovering --> cancelling: stop
  awaiting_approval --> cancelled: cancel
  blocked --> cancelled: cancel
  completed --> [*]
  partial --> [*]
  failed --> [*]
  cancelled --> [*]
```

All transitions require optimistic revision checks, actor/service identity, reason and audit event. Only the orchestrator transitions execution states; users request commands. Discovery performs only its separately authorized observations. Expired approval cannot enqueue; it remains awaiting approval with a reason. A blocked run releases unused reservations. Redis job states are not domain assessment states.

`completed` means every module in the approved executable plan completed successfully, not that findings are absent or all requested modules were available. `partial` means some usable results exist but planned execution or required reporting has gaps. `failed` means no usable results or a fatal integrity problem; isolate any retained untrusted data. AI being disabled does not degrade a deterministic plan; failure of an explicitly requested AI stage is shown as partial interpretation coverage. `cancelled` can retain evidence but cannot be reported as completed.

Persist one finalization manifest containing execution outcomes and evidence/artifact IDs. Publish a report version from this manifest; retries cannot duplicate findings or usage. Finalization failure gets bounded retries then partial/failed with a reason. Completed assessments remain immutable; retests create child assessments linked to original findings and target revision.

ModuleRun states: `pending`, `blocked`, `queued`, `running`, `succeeded`, `partial`, `failed`, `skipped`, `cancelled`. ToolExecution attempts: `leased`, `running`, `succeeded`, `failed`, `timed_out`, `cancelled`, `lost`. Queue retries create new attempts. An assessment stays running while recovery remains allowed and moves to finalizing once all selected modules are terminal.

Retest outcomes: `still_present`, `not_reproduced`, `inconclusive`, `blocked`. “Not reproduced” is not automatically “fixed”; reviewer resolution records the environment, comparable test and evidence. Changed source/runtime versions must be visible.
