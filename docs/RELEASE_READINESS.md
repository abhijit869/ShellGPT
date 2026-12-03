# ShellGPT V4 release readiness

**BLOCKED FOR LIVE CLOUD / REA HOST DEPLOYMENT.** Codebase V4 hardening, architectural consolidation, Hermes/Claude compatibility, sandboxing, and automated test verification are complete; live external runtime acceptance requires host authentication and an installed `rea` executable. The package version remains `1.0.0`.

## Verified locally in this environment

| Command or check | Result |
| --- | --- |
| Upstream snapshot lock & inventories | Verified 5 pinned repositories across 54,508 tracked blobs in [commits.lock.json](upstream/commits.lock.json) (`shellgpt upstream status`, `shellgpt upstream check`). |
| Red Team Remediation (`SG-01` .. `SG-16`) | All 16 audit findings resolved in code and verified across 11 red-team categories in `tests/security/redteam_suite.test.ts` and `tests/security/native-boundaries.test.ts`. |
| `npm run typecheck` | Passed (`tsc --noEmit` with strict TypeScript & `erasableSyntaxOnly: true` across 22 workspace packages). |
| `npm run build` | Passed (`scripts/build.ts` verifies `tsc --noEmit`, 22 packages, 13 native skills, 15 worker roles, and `bin/shellgpt`). |
| `npm run test` | 61 passed, 0 failed across 10 suites (unit, integration, E2E, security `tests/security/redteam_suite.test.ts`, and compatibility `tests/compatibility/claude_compat_v4.test.ts`). |
| `npm run test:python` | 11 passed, 0 failed (`tests/test_gateway.py`, `tests/test_server.py`). |
| `git diff --check` | Passed with no whitespace or conflict marker issues. |

## Environment-gated external dependencies (remain `BLOCKED` until provisioned/authenticated on host)

- **Live Google Antigravity (`agy` 1.5.23)**: Reports `READY` when `~/.gemini/antigravity-cli` is authenticated; `BLOCKED` inside unauthenticated/read-only container sandboxes.
- **Live OpenAI Codex (`codex-cli 0.173.0`)**: Installed at `/home/codespace/.local/bin/codex`, awaiting authentication (`codex login`) or host mount inside isolated containers.
- **Live Hermes Agent CLI (`hermes`)**: Managed ACP stdio adapter (`@shellgpt/adapters-hermes`) and dry-run importer (`@shellgpt/hermes-bridge`) pass against fixtures; `hermes` executable is absent in PATH.
- **Optional Claude Code (`claude`)**: Disabled by default; optional adapter is not installed.
- **Live REA (`rea`)**: Boundary checks and stdio MCP fixture pass; `rea` binary is absent in PATH.
- **Third-Party Submodule Audits**: Uninitialized gitlinks in `rea` (`5` submodules) await recursive license review prior to external redistribution.

[Security findings](security/RED_TEAM_REPORT.md) · [Acceptance matrix](upstream/feature-parity-matrix.json) · [License and provenance review](upstream/license-audit.md)
