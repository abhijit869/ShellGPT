# ShellGPT Feature Implementation Matrix

Statuses reflect honest repository and environment verification:
**Tested / Implemented / Requires configuration / Blocked by missing external runtime**

| Category | Feature | Status | Verification & Notes |
| --- | --- | --- | --- |
| **Core CLI & TUI** | Executable `shellgpt` CLI (`bin/shellgpt`, `apps/cli`) with symlink resolution | **Tested** | Verified via unit, compatibility, security, and E2E suites |
| **Core CLI & TUI** | Interactive TUI (`dark`, `light`, `custom`, `accessible`/`NO_COLOR`), multiline input, `@file` refs, `SIGINT` cancel | **Tested** | Verified dashboard, `NO_COLOR`, and slash suite in `tests/e2e/v4_acceptance.test.ts` |
| **Core CLI & TUI** | Full Slash Commands (`/brain`, `/route`, `/delegate`, `/workers`, `/tasks`, `/hermes`, `/compat`, `/import`, `/security`, `/verify`, `/plugin`, `/hooks`, `/budget`, `/undo`) | **Tested** | Verified in `tests/e2e/v4_acceptance.test.ts` and `tests/e2e/cli_scenarios.test.ts` |
| **Execution Modes** | MODE A — Custom API Controller (8-round tool loop + `NATIVE_TOOL_SCHEMAS`) | **Tested** | Verified against OpenAI/Gemini/Anthropic local fixtures in `tests/integration/v4_subsystems.test.ts` |
| **Execution Modes** | MODE B — Antigravity Primary Brain (`agy` CLI adapter + private temp home + PGID cancel) | **Blocked by missing external runtime** (live cloud) / **Tested** (harness) | Local `agy` unauthenticated in read-only sandbox; protocol & failover verified with fake CLI harness |
| **Execution Modes** | MODE C — Codex Primary Brain (`codex exec --json` + threads + symlink inspection) | **Blocked by missing external runtime** (live cloud) / **Tested** (harness) | Host `codex` symlink unmounted in container; symlink detection & harness turns verified |
| **Execution Modes** | MODE D — Local Model Recovery (Ollama, LM Studio, llama.cpp, vLLM) | **Tested** | Verified against local Ollama fixture with abort-safe circuit breaker |
| **Execution Modes** | MODE E — Hermes Agent ACP (`packages/adapters-hermes` + `packages/hermes-bridge`) | **Tested** (fixture) / **Requires configuration** (live CLI) | ACP JSON-RPC stdio permission gating & dry-run importer verified |
| **Routing & Gateway** | V4 Policy Router (`priority`, `capability`, `task-type`, `latency`, `cost`, `context-length`, `health`, `manual`) + `/route explain` | **Tested** | Hard gates (`revoked`, `budgetExhausted`, `dataSharingAllowed`) verified in `tests/integration/v4_subsystems.test.ts` |
| **Routing & Gateway** | Multi-Key `CredentialProfile` Failover & 18+ Provider Catalog (`ProviderGateway`) | **Tested** | Exhausted/revoked profile failover, Gemini header auth, Anthropic `tool_use` verified |
| **Orchestration** | Bidirectional Delegation, 15 Worker Roles, `tool_effects` Idempotency Ledger, Worktree Patch Integration | **Tested** | Verified in `tests/security/redteam_suite.test.ts`, `tests/unit/orchestration.test.ts`, `tests/e2e/cli_scenarios.test.ts` |
| **MCP & REA** | Native MCP Client (`@modelcontextprotocol/client`) & `ShellGPTMcpServer` (`delegate_to_agent`) | **Tested** | Ask-mode gating, trust approval, timeouts, and permission-bounded MCP delegation verified |
| **MCP & REA** | First-Class REA Integration (`morluto/rea`) | **Blocked by missing external runtime** (binary) / **Tested** (protocol fixture) | Target boundary guard, sanitization, and stdio MCP fixture verified when `rea` is absent |
| **Compatibility** | Claude Code Compatibility (`native`, `claude-compatible`, `hybrid`, `migration`, `compat diff`) | **Tested** | Verified in `tests/unit/claude_compat.test.ts` and `tests/compatibility/claude_compat_v4.test.ts` |
| **Compatibility** | Hermes Compatibility Bridge (`shellgpt import hermes [--dry-run]`) | **Tested** | Strips `.env` & API keys, quarantines `mcp_servers`, imports safe `config.yaml`/skills/`SOUL.md` |
| **Coding Tools** | `read`, `write`, `edit`, `multiEdit`, `deleteFile`, `notebookEdit`, `patch`, `globFiles`, `grepContent`, `listDirectory`, `webFetch`, `todoWrite`, `lspSymbols`, `runVerificationPipeline` | **Tested** | `O_NOFOLLOW` descriptor I/O, network policy enforcement, and strict verification verified |
| **Security Kernel** | 5 Permission Modes, `@shellgpt/sandbox`, Hook SHA-256 Trust Pinning, Plugin Quarantine, SecretStore & Redaction | **Tested** | All 11 security categories verified in `tests/security/redteam_suite.test.ts` |
| **Memory & Sessions** | SQLite Persistent Storage (`sessions`, `task_records`, `tool_effects`, `active_runs`, checkpoints, purge) | **Tested** | Cross-workspace session isolation & safe checkpoint restoration verified |
| **Legacy Bridges** | Preserved Python Claude Code Text Bridge (`server.py`) & Provider Gateway (`gateway.py`) | **Tested** | All 11 Python unit tests pass via `npm run test:python` |
