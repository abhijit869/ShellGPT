# ShellGPT V5 Baseline Verification

Recorded before starting ShellGPT V5 implementation on commit `9b43b4b` (`main`).

## 1. Environment Snapshot

- **OS**: Linux
- **Node.js**: `v24.22.2` (`npm 11.19.1`, `pnpm 10.30.1`)
- **Python**: `3.14.2` (`/usr/local/python/current/bin/python3`)
- **Git**: `2.56.0`
- **Available RE / System Tools**: `/usr/bin/objdump`, `/usr/bin/gdb`
- **External Agent Binaries**:
  - `agy`: installed at `/home/codespace/.local/bin/agy` (`1.5.23`), `~/.gemini/antigravity-cli` mounted read-only in sandbox, unauthenticated for live cloud execution
  - `codex`: symlink `/home/codespace/.local/bin/codex -> /home/codespace/.codex/packages/standalone/current/bin/codex` (target unmounted in sandbox)
  - `hermes` / `hermes-acp`: not installed in `PATH`
  - `claude`: not installed in `PATH` (optional adapter disabled by default)
  - `rea`: not installed in `PATH`
- **Provider Env Vars / Local LLM Endpoints**: none configured or listening (`127.0.0.1:11434`, `:1234`, `:8080`, `:8000` unreachable)

## 2. Baseline Command Results

| Command | Exit Code | Observed Result |
| --- | --- | --- |
| `npm run typecheck` | `0` | `tsc --noEmit` passed cleanly |
| `npm run build` | `0` | Verified 22 monorepo packages, 13 native skills, 15 worker roles, 105-line CLI help, `/workspaces/ShellGPT/bin/shellgpt` executable |
| `npm run test:all` (`npm run test`) | `0` | 61 passed, 0 failed across 10 suites (`unit`, `integration`, `e2e`, `security`, `compatibility`) |
| `npm run test:all` (`npm run test:python`) | `0` | 11 passed, 0 failed (`tests/test_gateway.py`, `tests/test_server.py`) |
| `git diff --check` | `0` | Clean working tree, no whitespace or conflict marker issues |
| `./bin/shellgpt doctor --json` | `0` | `activeRoute.mode: "SETUP_REQUIRED"`, `skillsCount: 13`, `sessionsCount: 1`, `mcpServers: [{"server": "rea", "healthy": true, "toolCount": 0, "detail": "Quarantined (untrusted)"}]` |
| `./bin/shellgpt upstream check` | `0` | 5 pinned repositories verified (`claude-code`, `hermes-agent`, `codex`, `rea`, `claude-plugins-official`), `missingSha: []` |
| `./bin/shellgpt compat validate` | `0` | `{"valid": true, "diagnostics": []}` |

## 3. Baseline Package & Doc Inventory

- **22 Workspace Packages**: `adapters-antigravity`, `adapters-claude`, `adapters-codex`, `adapters-hermes`, `agents`, `claude-compat`, `config`, `core`, `hermes-bridge`, `hooks`, `mcp`, `mcp-server`, `memory`, `permissions`, `plugins`, `providers`, `rea`, `router`, `sandbox`, `skills`, `telemetry`, `tools`
- **Reviewed Baseline Docs**: `docs/RELEASE_READINESS.md`, `docs/security/RED_TEAM_REPORT.md`, `docs/upstream/feature-parity-matrix.json`, `docs/upstream/commits.lock.json`, `docs/upstream/license-audit.md`, `docs/implementation-status.json`, `docs/FEATURE_MATRIX.md`, `docs/ARCHITECTURE.md`, `docs/TROUBLESHOOTING.md`, `README.md`.
- **Note on Existing User Changes & V5 Continuation Recovery**: The workspace already contained in-progress V5 implementation changes on top of commit `9b43b4b` (`22` modified tracked files and `12` untracked files/directories including `apps/cli/src/setup-wizard.ts`, `packages/agents/src/{runtime-registry,setup-manager,team-engine}.ts`, `packages/claude-compat/src/extensions.ts`, `packages/core/src/context-engine.ts`, `packages/hermes-bridge/src/features.ts`, `packages/providers/src/model-registry.ts`, `packages/sandbox/src/ambient.d.ts`, and `docs/v5/*`). During recovery verification, two test failures (`tests/integration/compatibility_gateway.test.ts:70` caused by stale model cache in `UniversalHttpProvider.healthCheck()`, and `tests/e2e/v4_acceptance.test.ts:24` caused by expanded `shellgpt route [...]` CLI help text) were diagnosed and fixed. After fixing both, all `61/61` TypeScript tests, `11/11` Python tests, `tsc --noEmit`, `npm run build`, and `git diff --check` passed cleanly.
