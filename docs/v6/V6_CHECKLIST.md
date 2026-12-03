# ShellGPT V6 Development Checklist (Delta Over Verified V5 Baseline)

This checklist tracks only unfinished, defective, or newly requested V6 capabilities over the reproduced V5 baseline (`22` packages, `77` TS tests, `11` Python tests, `SG-01`..`SG-20`).

## P0 Baseline & Verification
- [x] Reproduce V5 baseline (`npm run typecheck`, `npm run build`, `npm run test:all`, `git diff --check`, `release-artifacts.ts --check`, `doctor --json`, `runtime list --json`)

## P1 Host Setup, Runtime Repair & Live Certification
- [x] Upgrade `RuntimeCapabilityRegistry` with 12-dimension capability certification & persisted certification metadata (`LIVE_VERIFIED` requires live runtime evidence; `FIXTURE_VERIFIED` & `UNSUPPORTED` stay distinct)
- [x] Implement user-authorized `shellgpt runtime repair <runtime> --dry-run` (refuses execution without explicit `--yes`)
- [x] Implement user-controlled `shellgpt verify live` runner (`--runtime`, `--provider`, `--max-cost`, `--timeout`, `--workspace`, `--dry-run`, `--yes`, `--export`, `--json`, pre-flight disclosure, honest `BLOCKED` continuation)

## P2 Clean Tarball Package Installation Verification
- [x] Add `.npmignore` excluding sensitive/session/inventory/test artifacts while keeping runtime, templates, docs, and `THIRD_PARTY_NOTICES.md`
- [x] Add Node `registerHooks` CLI entrypoint (`bin/bootstrap.mjs`) so standalone `npm install` of packed `.tgz` resolves `@shellgpt/*` outside the dev repo
- [x] Automate real tarball pack -> clean temp install -> `--version`, `--help`, `doctor`, `setup --dry-run`, `runtime list --json` in `tests/e2e/v6_clean_install.test.ts`

## P3–P5 Autonomous Team Modes & Durable DAG Engine
- [x] Add V6 DAG task states (`READY`, `WAITING_FOR_APPROVAL`, `RECONCILIATION_REQUIRED`), `retryBudget`, `costBudget`, `priority`, `expectedArtifacts` in SQLite & scheduler
- [x] Implement team execution modes (`solo`, `pair`, `full`, `review`, `redteam`, `auto`), `/team <mode>`, `/team status|roles|cancel|pause|resume|reprioritize|modify`
- [x] Distinguish queue-dispatch pause from external process cancellation accurately + crash-recovery tests across interruption boundaries (`tests/unit/v6_team_dag_and_crash_recovery.test.ts`)

## P6–P7 Adaptive Router V6, Repo Index & Context Engine V6
- [x] Upgrade `ModelRouter` with `'adaptive'` & `'max-quality'` two-stage policy + SQLite `routing_outcomes` feedback (`/route history|stats|reset-learning`) + 10 task specializations respecting data-sharing boundaries
- [x] Implement local `RepoIndex` (`shellgpt index build|status|search|refresh|clear`) excluding credentials/protected/cache files
- [x] Upgrade `CanonicalContextEngine` with incremental repo index signals, deterministic truncation, and preserved permission constraints (`tests/unit/v6_router_and_index.test.ts`)

## P8–P10 Claude/Hermes Parity, Command Palette, Learning Lifecycle & Self-Healing V6
- [x] Build extensible Command Palette (`apps/cli/src/palette.ts`, 14 categories) + compact/expanded TUI display modes, searchable history, terminal resize/small-width & UX tests (`tests/e2e/v6_tui_ux.test.ts`)
- [x] Upgrade `proposeLearnedSkill()` to explicit lifecycle (`PROPOSED -> REVIEWED -> APPROVED -> ENABLED`) + reject/edit/disable/delete, `$ARGUMENTS` skill substitution, and plugin dependency validation
- [x] Upgrade Self-Healing V6 (`DETECT -> DIAGNOSE -> PLAN_REPAIR -> APPROVE -> REPAIR -> VERIFY -> REPORT`) and task-level checkpoints / selective patch apply (`tests/unit/v6_learning_and_healing.test.ts`)

## P11–P12 Performance, Red Team Round 3, Cross-Platform & Release Verification
- [x] Measure baseline startup/runtime timings, optimize lazy CLI initialization, and record measured before/after metrics in `docs/v6/BENCHMARKS_V6.md`
- [x] Conduct Red Team Round 3 across new V6 components and write `docs/security/RED_TEAM_V6_REPORT.md` + `tests/security/redteam_v6.test.ts` (`SG-21`..`SG-23`)
- [x] Update CI, `sbom.cdx.json`, `checksums.sha256`, `FEATURE_MATRIX.md`, `RELEASE_READINESS.md`, `implementation-status.json`, `feature-parity-matrix.json`, and `README.md`
