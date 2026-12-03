# Google Antigravity Live Activation & Verification

## 1. Environment & Binary Inspection

- **Command**: `./bin/shellgpt runtime check antigravity --json`
- **Binary Discovered**: `/home/codespace/.local/bin/agy`
- **Version Detected**: `1.5.23` (`agy --version` exited `0`)
- **CLI Subcommands Verified**: `agy --help`, `agy acp --help` (`--login`, `--app-data-dir`, `--sandbox`), `agy mcp --help`, `agy usage --help`
- **Python SDK Sidecar Probe**: `services/antigravity-sidecar/sidecar.py` responds cleanly over stdio JSON-RPC (`method: "status"`), reporting `sdk_available: false` (`google.antigravity` package absent in Python 3.14).

## 2. Granular Readiness Classification

- **State**: `AUTH_REQUIRED`
- **Dimensions**:
  - `binaryDiscovered`: `true`
  - `binaryExecutable`: `true`
  - `versionDetected`: `"1.5.23"`
  - `versionSupported`: `true`
  - `protocolCompatible`: `true` (`stream-json`, `acp`)
  - `configurationAvailable`: `true`
  - `authenticationConfirmed`: `false`
  - `sandboxCompatible`: `false` (`~/.gemini/antigravity-cli` mounted read-only; `AntigravityAdapter` allocates private `mkdtempSync` home without copying host credentials)
  - `networkAvailable`: `false` (outbound network disabled in sandbox)
  - `sessionCreationVerified`: `false`
  - `liveInferenceVerified`: `false`
  - `toolInvocationVerified`: `false`
  - `delegationVerified`: `false`

## 3. Live Execution Status

- **Live Cloud Inference & Workspace Coding Task**: **BLOCKED**
  - Running `agy models` against default `~/.gemini/antigravity-cli` failed with `open /home/codespace/.gemini/antigravity-cli/installation_id: read-only file system`.
  - Under ShellGPT's isolated home policy (`mkdtempSync` or writable `ANTIGRAVITY_HOME`), no authenticated Google Antigravity session exists and outbound network access is unavailable in the container sandbox.
  - Per security rules, host credentials were not copied and sandboxing was not disabled.
- **Adapter Protocol & Fixture Verification**: **PASS** (verified via `tests/unit/saoe_and_contracts.test.ts`, `tests/e2e/cli_scenarios.test.ts`, `tests/integration/module_to_module.test.ts`, `tests/security/redteam_suite.test.ts`).

## 4. Required Host Activation Workflow

1. Run in an authenticated host terminal (or set a writable `ANTIGRAVITY_HOME`):
   ```bash
   agy acp --login
   agy models
   ```
2. Verify readiness and record live verification via:
   ```bash
   ./bin/shellgpt runtime check antigravity --json
   SHELLGPT_LIVE_TESTS=1 node --no-warnings --test tests/live/antigravity.test.ts
   ```
