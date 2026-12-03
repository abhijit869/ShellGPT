# ShellGPT V7 Release Readiness

**STATUS: READY FOR PACKAGING & HOST UNIFIED DEPLOYMENT — `BLOCKED` FOR LIVE HOST CLOUD / REA RUNTIME EXECUTION IN OFFLINE SANDBOX.**

ShellGPT V7 delivers unified developer experience across the CLI, 8 terminal templates (`ultimate-fusion` + `balanced` defaults) with dynamic layout & color-capability detection (`@shellgpt/ui-theme`), the versioned streaming event protocol (`@shellgpt/event-protocol`), authenticated loopback/Unix IPC local service (`@shellgpt/local-service`), shared client SDK (`@shellgpt/client-sdk`), optional Desktop application (`apps/desktop`), VS Code extension (`apps/vscode`), loopback Web Dashboard (`apps/web`), host activation reporting (`shellgpt setup --report`), and Red Team Round 4 (`SG-24`..`SG-26`). Live unmocked external CLI/API runs remain dependent on host credentials and executables (`shellgpt verify live --yes` / `SHELLGPT_LIVE_TESTS=1 npm run test:live`).

## Automated Verification Summary (V7 Release Gate)

- **Workspace Packages & Assets**: `26` library packages (`@shellgpt/ui-theme`, `@shellgpt/event-protocol`, `@shellgpt/local-service`, `@shellgpt/client-sdk` + 22 preserved V6 packages) + `4` apps (`cli`, `desktop`, `vscode`, `web`), `13` native skills, `15` configurable worker roles.
- **TypeScript & Build**: `npm run typecheck` (`tsc --noEmit`) & `npm run build` (`scripts/build.ts`).
- **Automated Test Suite (`npm run test:all`)**:
  - **V7 Tests**: `v7_host_activation_and_verify.test.ts`, `v7_themes_and_layouts.test.ts`, `v7_service_and_sdk.test.ts`, `v7_clients_and_ux.test.ts`, `redteam_v7.test.ts` (`SG-24`..`SG-26`).
  - **Preserved V4/V5/V6 Suites**: All TypeScript suites (`tests/unit`, `tests/integration`, `tests/e2e`, `tests/security` `SG-01`..`SG-23`, `tests/compatibility`) plus `npm run test:python` (`11` Python tests).
- **Packaging & Provenance**:
  - CycloneDX SBOM: [sbom.cdx.json](release/sbom.cdx.json)
  - SHA-256 Digest Manifest: [checksums.sha256](release/checksums.sha256)
  - V7 Benchmarks: [BENCHMARKS_V7.md](v7/BENCHMARKS_V7.md)

## Live Acceptance Matrix (`SHELLGPT_LIVE_TESTS=1 npm run test:live`)

In the offline container sandbox, external runtimes honestly report `BLOCKED`:
- **Antigravity (`agy` `1.5.23`)**: `AUTH_REQUIRED` (`~/.gemini/antigravity-cli` read-only/unauthenticated in container)
- **OpenAI Codex (`codex`)**: `BROKEN_INSTALLATION` (symlink target unmounted in container)
- **Hermes (`hermes`) & REA (`rea-agents`)**: `NOT_INSTALLED`
- **Cloud / Ollama Endpoints**: Unavailable in offline sandbox
- **Claude Code (Optional)**: `DISABLED` by default

## Cross-Links

- [Red Team V4](security/RED_TEAM_REPORT.md) · [Red Team V5](security/RED_TEAM_V5_REPORT.md) · [Red Team V6](security/RED_TEAM_V6_REPORT.md) · [Red Team V7](security/RED_TEAM_V7_REPORT.md)
- [V7 Release Notes](v7/RELEASE_NOTES.md) · [V7 Feature Matrix](FEATURE_MATRIX.md) · [Upstream Parity Matrix](upstream/feature-parity-matrix.json)
