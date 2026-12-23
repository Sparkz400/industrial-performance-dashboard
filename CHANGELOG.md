# Changelog

Notable changes to Performance Dashboard, newest first. Task status lives in the
[TODO checklist](TODO.md); [current status](docs/STATUS.md) states what is and is
not qualified. Versions follow [Semantic Versioning](https://semver.org/); before
1.0.0 any minor version may change behaviour, APIs or migrations. A version label
never closes an open acceptance item.

## [Unreleased]

- Links to the removed predecessor repository now point to the matching commits here. Proposals that
  were never merged keep only their number, because their pages no longer exist.
- Security and dependency updates (2026-12-24): parse5 8.1.1 and koa 3.3.1 close two
  advisories, and the image runs the official Node.js 24.24.0 binary because Wolfi does not
  package that security release yet; the container scan now requires the newest Node.js 24
  security release. Major updates: helmet 9, framer-motion 15, Storybook 11 and aedes 2
  (test broker only).
- Plant insights, experimental (2026-11-26): a managed downtime-reason list operators pick
  from (one spelling per reason; recorded labels never change), MTBF/MTTR per machine and
  line from observed states, first-pass yield per inspection check, losses in money from
  per-product unit value and scrap cost, an hour-by-hour plan-vs-actual board, and Slack or
  Microsoft Teams alarm messages on webhook destinations. Unknown time stays unknown in all
  of them. Migrations 0044–0046 are additive.
- Fix whole-repo audit findings (2026-11-26). Collection: the queue drains a backlog
  without waiting, the spool checks capacity once per batch, machines offline at startup
  are retried with backoff, and SPC profiles are cached per signal. Correctness: dashboard
  saves keep a failed history row from undoing the save, legacy OEE days follow plant
  local midnight, alarm acknowledge and annotations send the CSRF token, Backup/Restore
  uses the dashboard API, and widgets keep their last values while the time window moves.
  Security: the line cycle check is linear, edge sync authenticates before parsing,
  e-signatures have a per-account limit, and an OIDC sign-in that drops a site revokes
  live sessions. Webhooks are claimed then sent outside the transaction; receipts and
  delivered webhooks are pruned hourly (migration 0043 adds their indexes). The unused
  tRPC endpoint and duplicate `/alarms/rules` API are removed; the server is linted in CI;
  dead files, 12 unused dependencies and 128 unused shared types are gone; coverage
  thresholds now track measured coverage.
- Legacy OEE uses the gap limit and counter policy (including rollover) of the
  machine's latest production profile; machines without one keep 60 seconds and
  reset-to-zero. Endurance receipts record host kernel pool and handle totals to
  test the WSAENOBUFS lead behind FR01's transport failures. The server declares
  its coverage dependency, and the Modbus and rate-limit tests no longer flake or
  log store errors.
- Fix data-path audit findings: unusual OPC UA values no longer stop collection, heartbeat
  rows use the server clock, overlapping machine connects cannot duplicate samples, alarms
  and SPC limits ignore Bad readings, the PDF report prints unknown metrics as N/A, energy
  and period comparisons tolerate millisecond timestamps, forecasts use product runs of
  reconciled shifts, rollups reject infinite counters, and CSV exports neutralize formulas.
- Load the chart library on demand and framer-motion only with the dashboard page, and
  remove the unused client tRPC provider: the Production page downloads 32 % less
  script (U10). UI measurement receipts list each loaded script.
- Store OPC UA samples whose actual data type differs from the mapping as
  `BadTypeMismatch`, keeping raw value and reported status (C10).
- Record independent downtime with a tolerance in the shift ledger; a difference beyond
  it or unknown state time prevents verification (O09). The synthetic evidence sample
  was regenerated for the changed calculator.
- Show the net collector backlog change per minute and an estimated clearing time (H09).
- Add a repeatable UI measurement script for the production build with a fixed
  synthetic workload and a developer-workstation baseline (U10).
- Let production profiles declare supported endpoint builds and compare them with the
  endpoint's OPC UA BuildInfo during commissioning preview (C04).
- Adopt node-opcua 2.187.23 with the upstream overflow fix and remove the local
  patch, its `postinstall` hook and Dockerfile steps; update react-window to 2.5.2.
- Complete the initial contributor backlog: glossary, German demo and evidence
  guides, demo screenshots, accessibility observation template, synthetic shift
  evidence sample, Boolean-state and 16-bit rollover profiles, catalog path-escape,
  comparator CLI and example-client error tests. The offline evidence recipe now
  includes `server/package.json`.
- Review November dependency updates, align Node declarations with the supported
  Node 24 runtime, and preserve unstaged work during pre-commit checks.
- Correct the dependency-audit status and record the failed November 1 endurance
  attempt; the 72-hour acceptance gate remains open.

## 0.1.0 — 2026-10-31

First tagged pre-release: an **unsigned candidate** for isolated evaluation with
owned simulators and test equipment. It is not physically qualified, and the
publisher signing key is not yet established ([releasing](docs/RELEASING.md)).
The generated release notes list every open P0/P1 item and gate at this revision.

### Added

- Container image on the GitHub Container Registry for `linux/amd64` and
  `linux/arm64`, with build provenance attestations
  ([getting started](docs/GETTING_STARTED.md#run-the-published-image)).
- One-click demo in GitHub Codespaces through a development container; the demo
  serves the browser one origin and accepts its own forwarded address.
- Read-only Sparkplug B MQTT sources: births, data and deaths with sequence and alias
  checks; no STATE or rebirth requests. Migration `0041` adds
  `mqtt_sources.payload_format` (default `json`) ([MQTT sources](docs/PRODUCTION_WORKFLOW.md#mqtt-sources)).
- The correctness benchmark is published as the `shift-v1` OEE conformance suite with
  an informative ISO 22400-2 mapping, a claim report and an issue form
  ([specification](benchmarks/correctness/CONFORMANCE.md)).
- Grafana provisioning and Node-RED flows on the integration API with a read-only
  service token ([guide](docs/INTEGRATIONS.md)).
- README screenshots of synthetic demo shifts; this changelog, with dated history
  moved here from the TODO checklist.

### Development history before 0.1.0

#### 2026-10-31 — Open-source readiness

- **Dependencies (OSS point 10):** the dated development-dependency exception is
  removed through the [coordinated lint migration](docs/DEPENDENCY_REVIEW.md#exception-removed-and-upstream-follow-through--2026-10-31).
  Strict audit and lint-policy regressions preserve the checks. The latest OPC UA
  package still reproduces the overflow defect; [upstream issue #1849](https://github.com/node-opcua/node-opcua/issues/1849)
  contains the tested proposed fix, and the local hash-guarded patch stays in place.
- **Maintainers (OSS point 9):** the [maintainer handbook](MAINTAINERS.md) names current
  responsibility, scope decisions, review/merge and release procedures, triage,
  incident handling and a bounded onboarding/handover rehearsal. Appointing another
  maintainer and their independent rehearsal remain human milestones.
- **Contributors (OSS point 4):** an initial [12 contributor issues](docs/CONTRIBUTOR_BACKLOG.md),
  linked to TODO IDs with observed gaps, starting files, bounded completion criteria
  and validation. Closing one does not automatically satisfy its parent acceptance item.
- **Correctness and feedback (OSS points 6 and 8):** the [public correctness benchmark](benchmarks/correctness/README.md)
  and [engineering feedback](docs/ENGINEERING_FEEDBACK.md): 15 independently specified
  cases, a standalone external-results comparator, four isolated CI groups retaining
  all 61 original commands, failure/timing receipts and sustained browser resource
  diagnostics ([PR #90](https://github.com/Sparkz400/industrial-performance-dashboard/commit/85db3dd1e705814bcc51c99478e9dd73db58801a)).
- **Community workflows (OSS points 1, 5 and 7):** a [persistent factory demo](docs/INTERACTIVE_DEMO.md),
  [validated profile catalog](profiles/README.md) and [portable shift/OEE evidence](docs/SHIFT_EVIDENCE.md),
  validated by `scripts/test-community-workflows.mjs`, `scripts/test-interactive-demo.mjs`
  and the shift-calculation unit tests.
- **Endurance:** the full runs on `3385acb0` and `9e75ca68` failed after 179 and 11
  cycles with `ERR_NO_BUFFER_SPACE`; the harness now retains a bounded Chromium NetLog
  ([investigation](docs/FACTORY_READINESS.md#browser-transport-investigation--2026-10-31)).
  Database outages restart PostgreSQL inside a constant network namespace.
- **Audit corrections:** legacy OEE preserves stale/bad-quality time and counter gaps;
  report deletion cannot revive a cancelled job; retention rechecks its reviewer.
  The [acceptance execution record](docs/ACCEPTANCE_EXECUTION.md) reopens U06/X04
  because their manual/pilot Done criteria remain unmet (95 checked, 22 open).

None of these additions closes the physical, operator, publisher-key or 72-hour
qualification items.

#### 2026-10-30 — Interface and recovery follow-through

- Desktop and phone administration share one navigation model; see the
  [interface guide](DESIGN.md).
- [PR #81](https://github.com/Sparkz400/industrial-performance-dashboard/commit/423d03252a89accf3da4abd339b0b489791bd2de) serves the compiled
  frontend during endurance and passes a four-cycle local recovery smoke. The replacement
  run on `1a5abff7` failed at hourly session renewal after 11 recovery cycles; the harness
  now confirms logout before login and exercises renewal in its short smoke.
- FR02 follow-through removes the 100-correction ceiling with a preserving history
  migration and machine-scoped paging. Manual-state calculation sweeps sorted
  boundaries while retaining measured-state precedence and unknown/conflict rules.

#### 2026-10-29 — Backlog reconciliation

The checklist lagged behind PRs #57, #59, #62, #63 and #64, whose acceptance
documents did not name backlog IDs. Each item was compared with its Done text and the
merged evidence: 23 items whose software criteria are covered by named tests were
checked with links, and stale progress notes now state the concrete remaining gap.
Items waiting for hardware, customers, supervised users or experimental-module
qualification stay open. The same day closed the remaining P0 software items F01,
F07, F08, F09, F10 and D01 ([security and deployment boundaries](docs/SECURITY_BOUNDARIES.md)).
A following P1 gap wave closed R04, O05, H05, D05 and U07; backlog wave 1 closed E01,
R05, R02 and A08, and recorded research decisions ([decisions](docs/RESEARCH_DECISIONS.md)):
I08, E06 and X02 closed as rejected; the rest stay open with explicit triggers.

#### 2026-10-28 — Data integrity, factory operations and factory readiness

- **Data integrity and reviewed operations** (H03/H07/H10/U09/I04/M05): honest widgets,
  reviewed measurement corrections, bounded calculated signals, explicit offline
  drafts, reviewed CMMS handoffs and versioned energy estimates. See
  [contracts, verification and remaining boundaries](docs/DATA_INTEGRITY.md).
- **Factory operations expansion:** portable setup bundles (I05), connection
  diagnostics (C09), alarm usefulness (A06), reviewed work-order exchange (I03),
  practical asset overview (U08), and repeatable demonstration/release packaging
  (P02/P04). See [implementation, usage and limits](docs/FACTORY_OPERATIONS.md).
- **Factory readiness** (FR01–FR03): full-application endurance, supervisor/maintenance
  workflows and fair period comparisons ([scope and acceptance](docs/FACTORY_READINESS.md),
  [PR #63](https://github.com/Sparkz400/industrial-performance-dashboard/commit/9a4adec5933601fa25b23a4897a06f5b81a70140)). FR01's harness and
  short-run recovery checks pass; sustained/CI failures keep its 72-hour gate open.
  A reproduced checked-out database-client crash has a focused fix and a
  forced-disconnect regression.

#### 2026-10-26 to 2026-10-28 — Daily factory workflows and factory pilot software

- **Daily factory workflows** (DF01–DF07; priorities 1–4, 6 and 7 of the next-wave
  review): [daily workflow acceptance](docs/DAILY_OPERATIONS_ACCEPTANCE.md) records tests
  and remaining hardware/operator boundaries; [PR #59](https://github.com/Sparkz400/industrial-performance-dashboard/commit/3b2da7a02e3f60810b098bc9c61a800e6b52a6f4)
  supplies integration evidence. TIA MCP integration is excluded.
- **Factory pilot software** for the nominated Siemens SIMATIC S7-1500 family: secure
  onboarding, installation/recovery, operator and supervisor flows, unattended operation,
  a read-only gateway and incident replay ([factory-pilot acceptance](docs/FACTORY_PILOT_ACCEPTANCE.md),
  [PR #57](https://github.com/Sparkz400/industrial-performance-dashboard/commit/ff230f3be18128fe60d1c412b63508a083060314)). The read-only gateway
  passes owned two-unit commissioning, profile reuse, write rejection, bad-quality
  persistence, reconnect and managed identity restart checks ([gateway scope](docs/LEGACY_GATEWAY.md)).
- **First P0 wave:** F02/F04/F05/H01/H02 in [PR #40](https://github.com/Sparkz400/industrial-performance-dashboard/commit/61e658e3e3a451fc0dda1424acb573cd04f00986)
  ([P0 acceptance](docs/P0_ACCEPTANCE.md)). The production-workflow wave completes
  F03/F06/A01 and the bounded stop-reason, explainable-OEE and reconciled-report slice
  O02/O03/R01 ([evidence](docs/P0_ACCEPTANCE.md#production-workflow-wave)).
- **Dependency review:** all 29 dependency PRs were reviewed. Fifteen obsolete or
  incompatible proposals were closed with reasons; fourteen compatible proposals were
  consolidated into PR #40 ([PR dispositions](docs/DEPENDENCY_REVIEW.md)). Node 26
  proposal #41 was reviewed and closed; Docker major updates require an explicit F09
  support decision. The Gitleaks action (PR #42) was merged separately.

The backlog itself was created on 2026-10-26 from a code review of
`6b5556493e7c48687a43cc9d90df3aba0be1374e` and [primary-source research](docs/RESEARCH.md).

[Unreleased]: https://github.com/Sparkz400/industrial-performance-dashboard/commits/main
