# ShellGPT

**Production-grade, multi-agent, extensible AI coding CLI in TypeScript** combining Claude Code-style workflows, Google Antigravity (`agy` CLI & Python SDK sidecar), OpenAI Codex (`codex`), first-class REA (`rea-agents`) reverse-engineering MCP integration, and a Universal Provider Gateway.

---

## Architecture & Autonomous Multi-Agent Runtime (SAOE)

ShellGPT is governed by the central **ShellGPT Agent Orchestration Engine (`ShellGPTOrchestrator` / SAOE)**:
- **Multi-Dimensional Runtime Discovery & Setup**: `RuntimeCapabilityRegistry` (`shellgpt runtime list|discover|doctor|check`) evaluates 13 capability dimensions across 11 states (`NOT_INSTALLED` through `LIVE_VERIFIED`), paired with `SetupManager` (`shellgpt setup --dry-run`, `apps/cli/src/setup-wizard.ts`).
- **Central Control & Sandbox Kernel**: Uniform `AgentRuntime` lifecycle, `PermissionEngine` (`read-only`, `ask`, `workspace-write`, `trusted-automation`, `sandbox` with `O_NOFOLLOW` descriptor I/O and network policy), `@shellgpt/sandbox` (`buildScopedEnv` positive env allowlists, detached PGID tree termination, `bwrap`/`unshare`/`sandbox-exec`), and Red Team Round 2 TOCTOU hardening (`SG-17`..`SG-20`).
- **5 Execution Modes**:
  - **Mode A (Custom API / Universal Provider Gateway)**: 8-round tool loop (`NATIVE_TOOL_SCHEMAS`) across OpenAI (Chat + Responses API SSE), Anthropic (`/v1/messages` SSE), Gemini (`:streamGenerateContent?alt=sse`), pluggable `ProtocolPluginHandler`, and multi-key `CredentialProfile` budget/expiry failover.
  - **Mode B (Antigravity Primary Brain)**: Google Antigravity controller with live tool-event streaming, thread continuation, and delegation to Codex.
  - **Mode C (Codex Primary Brain)**: OpenAI Codex (`app-server` JSON-RPC 2.0 + `exec --json` fallback) with approval callbacks and delegation to Antigravity.
  - **Mode D (Local Model Recovery)**: Ollama, vLLM, LM Studio, or llama.cpp offline recovery with strict `local-only`, `privacy-first`, and `dataSharingAllowed: false` cloud-worker gates.
  - **Mode E (Hermes Agent ACP)**: Managed Hermes Agent integration over ACP stdio JSON-RPC with `mcpServers` propagation, builtin toolsets, and safe config/skill dry-run importer (`@shellgpt/hermes-bridge`).
- **Bidirectional Agent Delegation (`delegate_to_agent`) & ShellGPT MCP Server**:
  - Antigravity ↔ Codex ↔ Hermes via `DelegationSafetyGuard` (depth/budget ceilings), `tool_effects` SQLite idempotency ledger, git worktree patch integration, and `ShellGPTMcpServer` (`@shellgpt/mcp-server`).
- **First-Class REA & MCP Integration**: Native `@modelcontextprotocol/client` v2.3.1 (trust-gated workspace configs, `ask`-mode enforcement, tag-breakout sanitization) and dynamic `morluto/rea` integration.
- **Claude & Hermes Compatibility Engine**: `native`, `claude-compatible`, `hybrid`, and `migration` modes (`shellgpt compat scan|validate|diff`, `shellgpt import claude|hermes --dry-run`).
- **Real Verification Engine**: `runVerificationPipeline` validates git diffs, linting, compilation, and test execution before completing tasks.
- **Machine-Readable Implementation Status**: Tracked at [`docs/implementation-status.json`](docs/implementation-status.json).

---

## Quick Start (ShellGPT TypeScript CLI)

```bash
# 1. Verify installation and all runtimes (Antigravity, Codex, REA MCP, Providers, SQLite, Skills)
./bin/shellgpt version
./bin/shellgpt doctor

# 2. Launch interactive Terminal UI
./bin/shellgpt

# 3. Runtime Discovery, Setup, Repair, Indexing & Team Orchestration
./bin/shellgpt runtime list --json
./bin/shellgpt runtime check antigravity --json
./bin/shellgpt runtime repair antigravity --dry-run
./bin/shellgpt setup --dry-run
./bin/shellgpt setup --report
./bin/shellgpt verify live --dry-run
./bin/shellgpt index build
./bin/shellgpt team auto "Implement feature and verify tests"
./bin/shellgpt service status --json
./bin/shellgpt palette --json

# 4. Select Primary Brain, Explain Routing, or Inspect Agents
./bin/shellgpt brain status
./bin/shellgpt route explain
./bin/shellgpt brain antigravity
./bin/shellgpt brain codex
./bin/shellgpt brain hermes

# 5. Credential Profiles, Compatibility, Observability & Benchmarks
./bin/shellgpt profile add work openai OPENAI_API_KEY 10 25 --expires 2027-01-01T00:00:00Z
./bin/shellgpt profile list
./bin/shellgpt logs agent
./bin/shellgpt diagnostics export
./bin/shellgpt benchmark --json
./bin/shellgpt compat validate
./bin/shellgpt compat diff
./bin/shellgpt import claude --dry-run --project
./bin/shellgpt import hermes --dry-run
./bin/shellgpt upstream check
./bin/shellgpt security

# 5. Run REA reverse-engineering diagnostics & analysis via MCP (when rea is installed)
./bin/shellgpt rea status
./bin/shellgpt rea engines
./bin/shellgpt rea analyze

# 5. Session Management
./bin/shellgpt session new "Auth Module Refactor"
./bin/shellgpt session list
./bin/shellgpt session search "Auth"

# 6. Headless execution with structured JSON lifecycle output
./bin/shellgpt exec "Inspect the repository architecture" --json

# 7. Run full automated verification (TypeScript Unit/Integration/E2E + Python Gateway Tests)
npm run build
npm run test:all
```

### Interactive Terminal Commands (TUI Slash Commands)

| Command | Action |
| --- | --- |
| `/brain <mode>` | Switch brain (`auto`, `antigravity`, `codex`, `hermes`, `api`, `local`, `status`, `fallback`, `reset`) |
| `/route <subcmd>` | Route inspection, strategy (`adaptive`, `max-quality`), SQLite `history`, `stats`, and `reset-learning` |
| `/team <subcmd>` | Autonomous team workflows (`solo`, `pair`, `full`, `review`, `redteam`, `auto`, `pause`, `resume`, `cancel`) |
| `/index <subcmd>` | Incremental local repository indexing (`build`, `status`, `search <q>`, `refresh`, `clear`) |
| `/palette [query]` | Fuzzy-search 14 categories of ShellGPT commands (`/display compact\|expanded` toggles view) |
| `/theme <subcmd>` | List, preview, switch, import, or export 8 templates (`ultimate-fusion` default) |
| `/layout <mode>` | Switch `minimal`, `balanced` (default), or `dashboard` layout preserving conversation (`/logo on\|off`) |
| `/profile <subcmd>` | Manage named credential profiles, budgets, and revocation (`list`, `add`, `use`, `budget`, `revoke`) |
| `/agent <mode>` | Switch or inspect agents (`antigravity`, `codex`, `hermes`, `auto`, `status`, `route`) |
| `/compat` / `/import` | Run Claude/Hermes compatibility diagnostics and dry-run imports |
| `/plugin` / `/hooks` | Inspect, approve, enable/disable, or SHA-pin plugins & lifecycle hooks |
| `/rea <subcmd>` | REA integration (`status`, `engines`, `analyze`, `report`) |
| `/diff` / `/review` | Show workspace git diff or automated static code/security review |
| `/session <subcmd>` | Session management (`list`, `new <title>`, `rename <id> <title>`, `search <query>`) |
| `/permissions <mode>` | Switch permissions (`read-only`, `ask`, `workspace-write`, `trusted-automation`, `sandbox`) |
| `/verify` / `/security` | Run verification pipeline or inspect sandbox/security posture |
| `/doctor` | Run diagnostic self-check on all runtimes, MCP, and providers |
| `/help` | List all available slash commands and themes (`NO_COLOR` supported) |

### Documentation

- **[V7 Release Notes](docs/v7/RELEASE_NOTES.md)** & **[V7 Benchmarks](docs/v7/BENCHMARKS_V7.md)** — 8 terminal templates (`@shellgpt/ui-theme`), local IPC/HTTP+SSE service (`@shellgpt/local-service`), shared client SDK (`@shellgpt/client-sdk`), and optional Desktop / VS Code / loopback Web Dashboard.
- **[Red Team Round 4 Report](docs/security/RED_TEAM_V7_REPORT.md)** (`SG-01`..`SG-26`) — Complete V4 through V7 security audits and regression suites.
- **[V6 Release Notes](docs/v6/RELEASE_NOTES.md)**, **[V6 Benchmarks](docs/v6/BENCHMARKS_V6.md)**, & **[Clean Install Verification](docs/v6/CLEAN_INSTALL_VERIFICATION.md)** — V6 architecture additions, lazy startup optimizations, and standalone packaging.
- **[Red Team Reports](docs/security/RED_TEAM_V6_REPORT.md)** (`SG-01`..`SG-23`) — Complete V4, V5 Round 2, and V6 Round 3 security findings and regression tests.
- **[V5 Release Notes](docs/v5/RELEASE_NOTES.md)** & **[Upgrade Guide](docs/v5/UPGRADE_GUIDE.md)** — V5 architecture additions and live verification reports (`ANTIGRAVITY`, `CODEX`, `HERMES`, `REA`, `BENCHMARKS`).
- **[Third-Party Notices](THIRD_PARTY_NOTICES.md)** & **[Release Manifest](docs/release/sbom.cdx.json)** — CycloneDX SBOM and SHA-256 checksums.
- **[Implementation Status (Machine-Readable)](docs/implementation-status.json)** — Detailed inventory of modules, subsystems, and runtime environment detection.
- **[Architecture Guide](docs/ARCHITECTURE.md)** — Control layer, 5 execution modes (Modes A–E), 7-tier routing engine, canonical task delegation envelope, and instruction precedence bridge.
- **[Feature Implementation Matrix](docs/FEATURE_MATRIX.md)** — Verified status of every subsystem (`Tested`, `Requires configuration`, `Blocked`).
- **[Installation, Cross-Platform Setup & Troubleshooting](docs/TROUBLESHOOTING.md)** — Configuring Asemprotic, OpenAI/Anthropic/Gemini/Hermes/Local backends, multi-key profiles, sandbox diagnostics, and known limitations.
- **[Release Readiness](docs/RELEASE_READINESS.md)** — Environment verification gates, release blockers, and `RED_TEAM_REPORT.md` links.

---

## Use Codex or Antigravity as Claude Code's model (Preserved Python Gateway)

The provider gateway keeps **Claude Code as the client** and sends model requests
to your logged-in Codex CLI, Antigravity CLI, or the Anthropic API.
It runs separately from the original text bridge described below.

Start the gateway in one terminal:

```bash
bash gateway-start.sh
```

Then choose a backend in another terminal:

```bash
bash claude-with.sh codex
bash claude-with.sh antigravity
bash claude-with.sh anthropic
```

The launchers load the private `.env` configuration and preserve your working
directory for Claude Code. They do not edit your global Claude or Codex settings.
The gateway listens on `127.0.0.1:8001` and requires the generated
`SHELLGPT_API_KEY`. On a new checkout, copy `.env.example` to `.env` and replace
the example bridge key with a random secret.

| Backend | Default model | Authentication |
| --- | --- | --- |
| `codex` | `gpt-6-astra` | Existing `codex login` |
| `antigravity` | `gemini-3.8-flash-low` | Existing `agy` account |
| `anthropic` | `claude-sonnet-5-5` | `ANTHROPIC_API_KEY` in gateway environment / `.env` |

Override `CODEX_MODEL`, `ANTIGRAVITY_MODEL`, or `ANTHROPIC_MODEL` in `.env`.
Use `agy models` to find account-accessible Antigravity models. You can also
choose a model for one invocation:

```bash
bash claude-with.sh codex/gpt-6-astra -p 'Reply with exactly OK.'
bash claude-with.sh antigravity/gemini-4-neon-high -p 'Reply with exactly OK.'
bash claude-with.sh antigravity/claude-sonnet-5-5-low -p 'Reply with exactly OK.'
```

Claude Code may print an `unrecognized_model` diagnostic for gateway aliases;
the aliases are resolved by this gateway. Anthropic access through Antigravity
uses Antigravity's account entitlements; the direct `anthropic` route requires
an Anthropic API key. A Claude subscription login alone does not authenticate
that direct API route.

### Gateway behavior and limits

Codex and Antigravity return structured text and tool requests. The gateway
converts these to Anthropic `tool_use` blocks, and **Claude Code executes the
tools under its own permission settings**. Tool results and conversation history
are included in the next backend prompt. Provider CLI processes run in temporary
directories; Codex uses read-only sandbox mode and Antigravity requests strict
tool permissions. No permission-bypass flags are used. Keep this gateway local
and use it with trusted clients: CLI accounts still belong to the host user.

Each model turn starts a new provider CLI run. This adds latency and prompt
overhead. SSE sends keepalive pings while waiting, then sends buffered text/tool
events. Tool schemas and history are encoded in a prompt, so this is an
experimental adapter rather than native cross-provider tool calling. `max_tokens`
is a best-effort instruction for CLI backends, not an enforced token cap.
Thinking controls, prompt caching, sampling controls, and provider-specific beta
features are not mapped to CLI backends; the launcher disables several Claude
features that require native support. Images and server-defined tools are
rejected. Exact token counting is unavailable for CLI backends. Usage measures
the nested CLI run, and Claude Code's displayed cost estimates are not reliable
for gateway aliases.

The Anthropic route forwards request bodies (with model alias resolution),
Anthropic headers, tool definitions, streaming, and error responses to the
official API. It does not use the nested Claude CLI and cannot recurse into
this gateway. Keep the API key on the gateway process.

References: [Claude Code gateway compatibility](https://code.claude.com/docs/en/llm-gateway-protocol)
and [Antigravity headless output](https://antigravity.google/docs/cli/headless/).
Anthropic [does not officially support routing Claude Code to non-Claude models](https://code.claude.com/docs/en/llm-gateway).

### Verified in this workspace

On 2026-11-22, real Claude Code requests returned `OK` through Codex
(`gpt-6-astra`), Antigravity (`gemini-3.8-flash-low`), and Antigravity's
`claude-sonnet-5-5-low`. Codex and Antigravity/Gemini also completed a two-turn
Read-tool test: Claude Code read a generated test file and the backend returned
its contents. The 11 automated tests passed. Direct Anthropic forwarding remains
untested against the upstream because no `ANTHROPIC_API_KEY` is configured;
its missing-key error path is tested.

## Original mode: expose Claude Code as a text API

Expose Claude Code as a local Anthropic Messages and OpenAI Chat Completions compatible **text API**. Requires Python 3.10+ and the Claude Code CLI; no Python dependencies.

## Start

```bash
claude auth login
claude auth status
python3 server.py
```

For saved configuration, copy `.env.example` to `.env`, set a random
`SHELLGPT_API_KEY`, and run `bash start.sh`. The launcher exports `.env`
before starting the server. Treat `.env` as trusted shell configuration;
it is excluded from git. Authenticate through `claude auth login` or set
one of the upstream credentials shown in `.env.example`.

Claude Code can also use `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` from the server environment. The bridge uses the installed CLI's authentication. Do not set the server's `ANTHROPIC_BASE_URL` to this bridge (that would cause a loop).

## Verify

```bash
npm run test:all
python3 -m unittest discover -s tests -v
./bin/shellgpt doctor
```
