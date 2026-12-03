# ShellGPT V6 Release Notes — Autonomous Engineering Intelligence & Production Activation

ShellGPT V6 extends the V5 architecture into a production-ready autonomous software engineering CLI:

## Key V6 Capabilities Added

- **Honest 12-Dimension Certification & Live Acceptance (`shellgpt verify live`, `shellgpt runtime repair`)**: Strictly separates `LIVE_VERIFIED`, `FIXTURE_VERIFIED`, and `UNSUPPORTED` states (`RuntimeCapabilityRegistry`), plans safe host-side remediation (`SetupManager.repairRuntime --dry-run|--yes`), and executes consented live checks with pre-flight cost/scope disclosures and redacted evidence export.
- **Standalone Tarball Installability**: Added `.npmignore` packaging hygiene, `bin/bootstrap.mjs` (`node:module` `registerHooks` + `stripTypeScriptTypes` bypassing Node 24 `node_modules` restrictions), and E2E clean tarball verification (`tests/e2e/v6_clean_install.test.ts`).
- **6 Autonomous Team Modes & Durable Priority DAG**: Supports `solo`, `pair`, `full`, `review`, `redteam`, and `auto` (trivial-prompt solo fallback), extended SQLite `tasks` columns (`priority`, `retry_budget`, `cost_budget_usd`, `dependencies_json`, `cancellation_requested`) + `WAITING_FOR_APPROVAL` / `READY` crash recovery, and interactive `/team pause|resume|reprioritize|modify|cancel`.
- **Adaptive Router V6 & Incremental RepoIndex**: Added `adaptive` and `max-quality` strategies, persistent SQLite `routing_outcomes` learning (`/route history|stats|reset-learning`) gated by minimum sample thresholds (`>= 3`) and data-classification boundaries (`public|internal|confidential|restricted`), 10 prompt task specializations, incremental `.shellgpt/index.json` repository indexing (`shellgpt index build|status|search|refresh|clear`), and upgraded `CanonicalContextEngine` V6.
- **Claude/Hermes Parity, 14-Category Command Palette & UX**: Created extensible `CommandPaletteRegistry` (`/palette`, `/commands`), compact/expanded TUI display modes (`/display`), collapsible tool outputs, inline git diff colorization with `NO_COLOR`, narrow-terminal layout support, searchable `/history search`, keyboard dispatch, `$ARGUMENTS` skill substitution, and plugin `dependencies` checking.
- **Self-Learning Review Lifecycle & Permission-Gated Self-Healing**: Added `PROPOSED -> REVIEWED -> APPROVED -> ENABLED` (+ `reject`, `edit`, `disable`, `delete`) skill review workflows (`SkillManager`), selective multi-hunk patch application (`applySelectivePatch`), session-scoped checkpoint ownership checks, and permission-gated `planAndExecuteSelfHealing`.
- **Startup Latency Optimization & Red Team Round 3**: Dynamic lazy imports in `apps/cli/src/index.ts` reduced `shellgpt --version` subprocess wall-clock time from `739.009 ms` to `134.675 ms` (-81.8%), and Round 3 fixed `SG-21`..`SG-23`.

## Host Runtime Environment Note

Inside the offline build sandbox container, external cloud runtimes and live endpoints (`antigravity`, `codex`, `hermes`, `claude`, `rea`, Ollama/cloud APIs) remain honestly `BLOCKED` or unconfigured. All local suites run against real workspace processes and deterministic protocol fixtures; run `shellgpt verify live` on an authenticated host workstation for live external certification.
