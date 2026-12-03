# ShellGPT V6 Release Readiness

**STATUS: READY FOR PACKAGING / INTERNAL RELEASE — `BLOCKED` FOR LIVE HOST CLOUD / REA RUNTIME EXECUTION IN OFFLINE SANDBOX.**

ShellGPT V6 completes 12-dimension runtime certification (`FIXTURE_VERIFIED` vs `LIVE_VERIFIED`), user-consented `shellgpt runtime repair` & `shellgpt verify live`, standalone tarball packaging (`bin/bootstrap.mjs` + `.npmignore`), 6 autonomous team execution modes with priority DAG crash recovery, Adaptive Model Router V6 with SQLite learning feedback, incremental `RepoIndex` + `CanonicalContextEngine` V6, a 14-category Command Palette + TUI display/history polish, full learned-skill review lifecycle, permission-gated self-healing + selective hunk patching, measured lazy startup optimization (`docs/v6/BENCHMARKS_V6.md`), and Red Team Round 3 (`SG-21`..`SG-23`). Live external verification against unmocked CLIs/APIs remains dependent on host authentication and installed executables (`shellgpt verify live --yes` / `SHELLGPT_LIVE_TESTS=1 npm run test:live`).

## Automated Verification Summary (V6 Release Gate)

- **Workspace Packages & Assets**: `22` workspace packages, `13` native skills, `15` configurable worker roles, CLI `1.0.0`.
- **TypeScript & Production Build**: `npm run typecheck` (`tsc --noEmit`) & `npm run build` (`scripts/build.ts`).
- **Automated Test Suite (`npm run test:all`)**:
  - **V6 Tests**: `v6_certifier_and_live_runner.test.ts`, `v6_clean_install.test.ts`, `v6_team_dag_and_crash_recovery.test.ts`, `v6_router_and_index.test.ts`, `v6_tui_ux.test.ts`, `v6_learning_and_healing.test.ts`, `redteam_v6.test.ts` (`SG-21`..`SG-23`).
  - **Preserved V4 & V5 Suites**: unit, integration, E2E, security (`SG-01`..`SG-20`), compatibility suites, plus `npm run test:python` (`11` Python tests in `tests/test_gateway.py` and `tests/test_server.py`).
- **Packaging & Release Provenance**:
  - CycloneDX SBOM: [sbom.cdx.json](release/sbom.cdx.json)
  - Core SHA-256 Digest Manifest: [checksums.sha256](release/checksums.sha256)
  - Clean Tarball Installation Report: [CLEAN_INSTALL_VERIFICATION.md](v6/CLEAN_INSTALL_VERIFICATION.md)
  - Benchmarks Before/After: [BENCHMARKS_V6.md](v6/BENCHMARKS_V6.md)

## Live Acceptance Matrix (`SHELLGPT_LIVE_TESTS=1 npm run test:live`)

In the offline container sandbox (`networkAvailable: false`, read-only `~/.gemini/antigravity-cli`, unmounted `~/.codex`), external runtimes honestly report `BLOCKED` / `AUTH_REQUIRED` / `BROKEN_INSTALLATION` / `NOT_INSTALLED` rather than faking passes:

| Runtime / Suite | Container State | Verification Link |
| --- | --- | --- |
| Google Antigravity (`agy` `1.5.23`) | `AUTH_REQUIRED` (`BLOCKED` live / `FIXTURE_VERIFIED` protocol) | [ANTIGRAVITY_LIVE_VERIFICATION.md](v5/ANTIGRAVITY_LIVE_VERIFICATION.md) |
| OpenAI Codex (`codex`) | `BROKEN_INSTALLATION` (`BLOCKED` live / `FIXTURE_VERIFIED` app-server) | [CODEX_LIVE_VERIFICATION.md](v5/CODEX_LIVE_VERIFICATION.md) |
| Hermes Agent (`hermes`) | `NOT_INSTALLED` (`BLOCKED` live / `FIXTURE_VERIFIED` ACP) | [HERMES_LIVE_VERIFICATION.md](v5/HERMES_LIVE_VERIFICATION.md) |
| REA (`rea-agents`) | `NOT_INSTALLED` (`BLOCKED` live / `FIXTURE_VERIFIED` stdio MCP) | [REA_LIVE_VERIFICATION.md](v5/REA_LIVE_VERIFICATION.md) |
| Claude Code (Optional) | `BROKEN_INSTALLATION` / Disabled by default / `LICENSE_RESTRICTED` source excluded | [license-audit.md](upstream/license-audit.md) |
| Cloud Providers / Local Ollama | Unconfigured/offline in sandbox (`BLOCKED` live / `FIXTURE_VERIFIED` SSE) | `tests/integration/v5_providers_and_delegation.test.ts` |

## Cross-Links

- [Red Team V4 Report](security/RED_TEAM_REPORT.md) · [Red Team V5 Report](security/RED_TEAM_V5_REPORT.md) · [Red Team V6 Round 3 Report](security/RED_TEAM_V6_REPORT.md)
- [V6 Feature Matrix](FEATURE_MATRIX.md) · [V6 Checklist](v6/V6_CHECKLIST.md) · [V6 Release Notes](v6/RELEASE_NOTES.md) · [Upstream Parity Matrix](upstream/feature-parity-matrix.json)
