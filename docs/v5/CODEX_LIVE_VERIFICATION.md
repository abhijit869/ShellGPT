# OpenAI Codex Live Activation & Verification

## 1. Environment & Binary Inspection

- **Command**: `./bin/shellgpt runtime check codex --json`
- **Binary Path**: `/home/codespace/.local/bin/codex`
- **Symlink Target**: `/home/codespace/.codex/packages/standalone/current/bin/codex`
- **Target Mounted in Sandbox**: `false` (`brokenSymlink: true`)
- **OPENAI_API_KEY Configured**: `false`

## 2. Granular Readiness Classification

- **State**: `BROKEN_INSTALLATION`
- **Dimensions**:
  - `binaryDiscovered`: `true`
  - `binaryExecutable`: `false`
  - `versionDetected`: `null`
  - `versionSupported`: `true`
  - `protocolCompatible`: `false`
  - `configurationAvailable`: `false`
  - `authenticationConfirmed`: `false`
  - `sandboxCompatible`: `false`
  - `networkAvailable`: `false`
  - `sessionCreationVerified`: `false`
  - `liveInferenceVerified`: `false`
  - `toolInvocationVerified`: `false`
  - `delegationVerified`: `false`

## 3. Live Execution Status

- **Live Codex Execution & Disposable Workspace Coding Task**: **BLOCKED**
  - `/home/codespace/.local/bin/codex` points to `/home/codespace/.codex/packages/standalone/current/bin/codex`, which is unmounted inside the current container sandbox, and `OPENAI_API_KEY` is not configured.
  - Host binaries and credentials were not bypassed or copied into the container.
- **Adapter Protocol & Fixture Verification**: **PASS** (verified `codex exec --json` parsing, `smol-toml` config reading, `app-server` probing, thread history, read-only enforcement, PGID cancellation, and filesystem snapshot verification against local executable harnesses in `tests/unit/saoe_and_contracts.test.ts`, `tests/e2e/cli_scenarios.test.ts`, `tests/integration/module_to_module.test.ts`).

## 4. Required Host Activation Workflow

1. Run in a host terminal where Codex is mounted, or install inside a writable environment:
   ```bash
   npm install -g @openai/codex
   codex login
   ```
   (Or set `OPENAI_API_KEY` via `./bin/shellgpt secret set OPENAI_API_KEY ...` when using API-key auth with a mounted `codex` binary.)
2. Verify readiness and run live acceptance verification:
   ```bash
   ./bin/shellgpt runtime check codex --json
   SHELLGPT_LIVE_TESTS=1 node --no-warnings --test tests/live/codex.test.ts
   ```
