# ShellGPT Installation, Cross-Platform Setup & Troubleshooting Guide

## 1. Installation & Cross-Platform Usage

ShellGPT V5 runs on **Node.js >= 22.0.0** (using built-in `node:sqlite` and native TypeScript type stripping) and **Python 3.10+** (for legacy bridges and optional sidecars).

### Linux / macOS / WSL

```bash
node -v
python3 --version

# Install dependencies and verify strict TypeScript + packages
npm install
npm run build

# Symlink `shellgpt` into ~/.local/bin (or add ./bin to PATH)
bash scripts/install.sh
./bin/shellgpt doctor
```

### Windows (PowerShell / Windows Terminal)

```powershell
node -v
npm install
npm run build

# Install %USERPROFILE%\.local\bin\shellgpt.cmd or use bin\shellgpt.cmd directly:
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
.\bin\shellgpt.cmd doctor
.\bin\shellgpt.cmd runtime list --json
```

### Accessibility & Terminal Colors

Set `NO_COLOR=1` in any shell to switch ShellGPT automatically to the `accessible` theme (no ANSI escape sequences). Inside the TUI, run `/theme accessible` or place custom theme JSON definitions under `~/.shellgpt/themes/<name>.json`.

---

## 2. Configuring Execution Modes (Modes A–E)

### Mode A — Custom API Controller & Multi-Key Credential Profiles

ShellGPT never assumes or fabricates a default endpoint for Asemprotic or cloud providers. Configure providers via environment variables, encrypted `SecretStore` (`shellgpt secret set`), or named multi-key credential profiles (`shellgpt profile`):

```bash
export ASEMPROTIC_BASE_URL="https://your-asemprotic-endpoint.example.com/v1"
export ASEMPROTIC_API_KEY="your-api-key"
export ASEMPROTIC_MODEL="your-model-id"
export ASEMPROTIC_API_FORMAT="openai" # openai | anthropic | gemini | custom

./bin/shellgpt provider test asemprotic
```

Register named credential profiles with per-profile priorities and spend limits:

```bash
./bin/shellgpt secret set OPENAI_WORK_KEY "sk-..."
./bin/shellgpt profile add openai-work openai OPENAI_WORK_KEY 10 25.00 --expires 2027-01-01T00:00:00Z
./bin/shellgpt profile use openai-work
./bin/shellgpt profile list
./bin/shellgpt profile remove openai-work
./bin/shellgpt route explain
./bin/shellgpt runtime list --json
./bin/shellgpt setup --dry-run
./bin/shellgpt logs agent
./bin/shellgpt diagnostics export
```

### Mode B — Google Antigravity Primary Brain

When no primary API key is set, ShellGPT selects authenticated Google Antigravity (`agy`) if available:

```bash
agy models
./bin/shellgpt brain antigravity
```

- **Sandbox behavior**: When `~/.gemini/antigravity-cli` is read-only inside an isolated container, `AntigravityAdapter` allocates a private temporary directory with `fs.mkdtempSync` instead of failing on writes, and reports `authenticated: false` (`BLOCKED`) in `shellgpt doctor` until executed in an authenticated host terminal.

### Mode C — OpenAI Codex Primary Brain

```bash
codex login
./bin/shellgpt brain codex
```

- **Container symlink detection**: If `~/.local/bin/codex` points to an unmounted host directory, `CodexAdapter` checks both `lstatSync` and `existsSync` and reports `installed: false` (`BLOCKED`) with the unresolved symlink target in `shellgpt doctor`.

### Mode D — Local Model Recovery

Start Ollama (`http://127.0.0.1:11434`), LM Studio (`http://127.0.0.1:1234/v1`), llama.cpp (`http://127.0.0.1:8080/v1`), or vLLM (`http://127.0.0.1:8000/v1`):

```bash
export OLLAMA_HOST="http://127.0.0.1:11434"
./bin/shellgpt brain local
```

### Mode E — Hermes Agent ACP Integration & Compatibility Import

Connect Hermes Agent over stdio JSON-RPC ACP (`hermes acp`, configurable via `HERMES_BIN`) or safely import `~/.hermes/` settings/skills/instructions without copying `.env` secrets:

```bash
./bin/shellgpt hermes
./bin/shellgpt import hermes --dry-run
./bin/shellgpt brain hermes
```

---

## 3. Claude Compatibility & Native Configuration

ShellGPT reads native workspace/global configurations from `.shellgpt/` and `~/.shellgpt/`, plus optional `providers.yaml` and `routing.yaml`. Use the compatibility engine without altering upstream Claude files:

```bash
./bin/shellgpt compat scan
./bin/shellgpt compat validate
./bin/shellgpt compat diff
./bin/shellgpt import claude --dry-run --project
./bin/shellgpt config explain model
```

`shellgpt init` initializes `.shellgpt/config.yaml`, `instructions.md`, and the project extension directories (`rules/`, `agents/`, `commands/`, `skills/`, `workflows/`, `hooks/`, `plugins/`).

---

## 4. REA Reverse-Engineering MCP Troubleshooting

```bash
./bin/shellgpt rea status
./bin/shellgpt rea doctor
./bin/shellgpt rea engines
./bin/shellgpt rea tools
./bin/shellgpt rea analyze
```

- **Honest discovery**: Tool and engine availability is discovered dynamically at runtime. If `rea` is not installed in `PATH`, `shellgpt rea status` and `shellgpt doctor` report `installed: false` rather than fabricating tool counts.
- **Native engines**: Optional host binaries (`ghidra`, `rizin`, `objdump`, `gdb`, `apktool`/`adb`) are probed individually via `shellgpt rea engines`.

---

## 5. Known Limitations

- **External runtimes**: Live cloud inference (`agy`, `codex`, `claude`, `hermes`, `rea`) depends on host binaries and account authentication; sandbox containers with unmounted/read-only credential directories report `BLOCKED` or `SETUP_REQUIRED`.
- **Database backends**: Default persistence uses built-in SQLite (`node:sqlite`); external PostgreSQL/Redis adapters only define the `ExternalStorageAdapter` interface (`Partially implemented`).
- **Antigravity Python SDK**: [sidecar.py](file:///workspaces/ShellGPT/services/antigravity-sidecar/sidecar.py) detects when `google.antigravity` is not installed in Python and transparently routes through `agy` CLI instead.
- **Third-party submodules**: Five uninitialized submodules in the upstream `morluto/rea` snapshot (`third_party/binwalk`, `ghidra-nativeaot`, `jadx-headless-mcp`, `unblob`, `wakaru`) await recursive license inspection before external redistribution.
