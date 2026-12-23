# Daily workflow acceptance

Scope: TODO **DF01–DF04, DF06, DF07**, implemented independently of TIA MCP.
Integration: [PR #59](https://github.com/Sparkz400/industrial-performance-dashboard/commit/3b2da7a02e3f60810b098bc9c61a800e6b52a6f4).
Local evidence was collected on 2026-10-26 with Node 24.22.1, PostgreSQL 16,
Chromium and owned fixtures. Use the CI checks on the exact revision being deployed.
The behavioral contract and upgrade notes are in [daily operations](DAILY_OPERATIONS.md).

| Check | Evidence |
| --- | --- |
| Both builds and client type check | `npm run build`; `npx tsc --noEmit -p client/tsconfig.json` |
| Unit and coverage suites | 155 server tests, 72 client tests; `npm run test:coverage` |
| Roles and asset/site isolation | `node scripts/test-access.mjs`: five roles, two sites, REST, CSV, live rooms, negative routes, counts, grant revocation, browser grant editing and account cache isolation |
| Retention and sustained history | `node scripts/test-history.mjs`: 200,000-row raw export, disconnected-reader cursor release, explicit aggregation, concurrent reads/ingestion, policy revision rejection, 5,000-row deletion batches, late historical arrivals, quality summaries |
| Planning, maintenance, energy | `node scripts/test-daily-workflows.mjs`: calendars/holidays, replay-safe publication, run overlap/stale edits, non-running breaks, immutable canonical snapshots, metered energy, independent reconciliation, required checks and retry-safe service history |
| Browser daily work | Set `DAILY_BROWSER=1` for the preceding script: saved/published calendar, product run/revision download, German inspection without losing a draft, energy setup, 390-pixel layout, coarse-pointer targets, focus and retention confirmation |
| Existing factory workflow | `node scripts/test-production.mjs`: protected OPC UA, commissioning, reports/SMTP, operator/wallboard, read-only gateway, replay and deliberate storage failure |
| Existing browser regression | 12 Playwright tests against a disposable database/application; login, dashboard persistence/widget gallery, machines, disabled modules, trend metadata, CSRF and public certificate |
| Schema and packaging | Drizzle reports no ungenerated changes; Storybook builds. Container runtime/smoke checks and both OS validation jobs also run in CI |

The fixture helpers create random `pd_daily_*` databases and private temporary
directories, and close/remove them on completion. They require the owned PostgreSQL
on localhost:55432. They never seed/reset the user's running database. Browser evidence
and the history receipt are saved to ignored `.local/daily-evidence/`; CI uploads only
that explicit evidence directory, not credentials, database files or other local state.

## Measured bounds

In the final minute-long local history run, 176 history reads and 176 ingested rows
ran while exporting 200,000 rows. Total elapsed time was 64.967 seconds, with query
p95 **531 ms**. The summary retained **180,000 good samples** and kept bad quality
explicit. Other verification jobs were running on the same host; this is a synthetic
workload, not PLC throughput or a day-long factory soak.

The previously built `main` dashboard page chunk was **3,865,975 bytes**. Moving the
widget library to its open action reduced the page chunk to approximately **54 KB**;
the roughly **3.8 MB** library still downloads when opened. The entry chunk increased
from approximately **834 KB** to **901 KB** as the new UI/locale support was added.
These are uncompressed generated asset sizes, not total network load or a timing claim.
The comparison receipt lives alongside browser evidence.

### Repeatable UI measurement (U10)

`node scripts/measure-ui-performance.mjs [--runs 5] [--cpu-slowdown 4]` (after
`npm run build`) serves the **production client build** through `vite preview` against
an owned, isolated database with four synthetic shifts. Each run uses a fresh browser
context. It records the time until the Production page heading is visible after a full
load, first contentful paint, script bytes, in-app navigation to Operations, Wallboard
and back to Production, and the JS heap and DOM node count after garbage collection. The
medians and per-run samples go to `.local/ui-performance/*.json` with the source
revision, workload and host. `--cpu-slowdown` uses Chromium CPU throttling as a rough
stand-in for a slower device; it is not a device measurement. Live-update latency is
not measured yet: the views poll, and a latency budget needs the D04 workload.

Baseline on a developer workstation (AMD Ryzen 7 9800X3D, Windows 11, Chromium,
3 runs, no throttling, 2026-11-07): heading visible after **897 ms**, first contentful
paint **64 ms**, **962,245 script bytes**, in-app navigation about **31 ms** per view,
**10.6 MB** JS heap and **617** DOM nodes. A developer workstation is far faster than an
ordinary operator device; run the same command on the operator device for U10 evidence
before deciding which bundles or renders to reduce.

**First reduction (2026-11-07).** The receipt's per-script list showed the Production
page loading the 268 KB chart library only because its incident-replay tab (and the
Operations asset overview) imported the chart view statically. Those panels now load the
chart when they draw one, with an accessible loading indicator. framer-motion now loads
only with the dashboard page, which is the only place it animates; the loader, page and
login fades are CSS and stop under `prefers-reduced-motion`. The unused client tRPC
provider and its two packages were removed. Same workstation and workload, 5 runs each:

| Median | Before | After |
| --- | --- | --- |
| Script bytes on Production | 965,174 | **659,104** (−32 %) |
| Entry chunk (uncompressed) | 542 KB | 498 KB |
| JS heap after GC | 10.6 MB | **9.3 MB** |
| Navigation to Operations, 4× CPU throttling | 213 ms | **121 ms** |
| Production heading visible, no throttling | 883 ms | 878 ms |

Startup timing on this workstation is dominated by data requests, not script size; the
operator-device run decides whether further splitting is worthwhile.

## Remaining acceptance boundaries

- Physical S7-1500 CPU/firmware/licence/security settings, meter calibration, signal
  identities, sampling rates and independent full-shift totals need machine-owner checks.
- Tenant isolation, multi-instance coordination and long-running factory capacity are
  not established by these tests. Site/asset access applies within one installation.
- Keyboard/mobile/touch flows were exercised; complete screen-reader certification,
  glove use and viewing-distance/operator acceptance remain separate.
- Core workflows are bilingual. Specialist/experimental screens and server diagnostics
  may remain English. Raw-history retention is opt-in and protects report/service evidence.
- Unit coverage remains incomplete across the larger legacy application; passing this
  suite does not constitute exhaustive security or statistical qualification.
