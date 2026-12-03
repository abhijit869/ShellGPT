# Hermes Agent Live Activation & Verification

## 1. Environment & Binary Discovery

- **Command**: `./bin/shellgpt runtime check hermes --json`
- **Executable Probed**: `hermes` / `hermes-acp` (overridable via `HERMES_BIN`)
- **Detected Binary**: None installed in PATH in the current container sandbox.
- **Granular State**: `NOT_INSTALLED` (`BLOCKED` for live external execution in container).

## 2. Protocol & Compatibility Verification

- **ACP Stdio Adapter (`packages/adapters-hermes/src/index.ts`)**: **FIXTURE_VERIFIED**
  - Verified against realistic local ACP JSON-RPC stdio server mocks in `tests/unit/v5_adapters_protocol.test.ts` and `tests/integration/v4_subsystems.test.ts`:
    - `initialize`
    - `session/new` & `session/load` with `mcpServers` propagation (passing configured stdio/http MCP servers cleanly)
    - `session/prompt` streaming updates
    - `session/request_permission` routed strictly through central `PermissionEngine`
    - `session/cancel`
- **Hermes Compatibility Bridge (`packages/hermes-bridge/src/index.ts`, `src/features.ts`)**: **UNIT_VERIFIED**
  - Dry-run & safe import of `~/.hermes/` excluding `.env` & plaintext secrets, quarantining `mcp_servers`, builtin toolsets, cron schedules (disabled by default until approved), and messaging gateway metadata (disabled by default).

## 3. Host-Side Live Verification Steps

On a host with official Hermes Agent installed and authenticated (`HERMES_BIN` optional if in `PATH`):

```bash
./bin/shellgpt setup hermes --dry-run
hermes --version
./bin/shellgpt runtime check hermes --json
SHELLGPT_LIVE_TESTS=1 node --no-warnings --test tests/live/hermes.test.ts
```
