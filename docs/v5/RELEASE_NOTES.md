# ShellGPT V5 Release Notes

## Overview

ShellGPT V5 elevates the V4 foundation (`1.0.0`) with multi-dimensional runtime discovery & host-aware setup planning, Codex `app-server` JSON-RPC integration, Antigravity continuation & tool-event streaming, Hermes ACP MCP propagation, native Anthropic/Gemini/OpenAI Responses streaming + protocol plugins, persistent stdio MCP server operation, extended Claude & Hermes parity, production observability/benchmarks, and Red Team Round 2 security hardening.

## Key Capabilities Delivered in V5

1. **RuntimeCapabilityRegistry (`packages/agents/src/runtime-registry.ts`) & `shellgpt runtime <list|discover|doctor|check>`**:
   - Evaluates 13 capability dimensions across 11 readiness states (`NOT_INSTALLED`, `BROKEN_INSTALLATION`, `VERSION_UNSUPPORTED`, `AUTH_REQUIRED`, `NETWORK_BLOCKED`, `SANDBOX_UNSUPPORTED`, `CONFIG_REQUIRED`, `READY_UNVERIFIED`, `LIVE_VERIFIED`, `DEGRADED`, `DISABLED`).
   - Enforces proof-based readiness: binaries alone never earn `LIVE_VERIFIED` without recorded live verification evidence.
2. **Host-Aware Installation & Setup (`packages/agents/src/setup-manager.ts`, `shellgpt setup`, `apps/cli/src/setup-wizard.ts`)**:
   - Detects OS/architecture/container context, package managers, writable configuration roots, and broken host symlinks.
   - Requires explicit `--yes` confirmation even under `trusted-automation` (`SG-20`) and never auto-executes remote shell scripts.
3. **External Runtime & Protocol Upgrades**:
   - **Codex (`packages/adapters-codex/src/app-server.ts`)**: Full JSON-RPC 2.0 `app-server` stdio lifecycle (`initialize`, `initialized`, `thread/start`, `thread/resume`, `turn/start`, `turn/interrupt`, approval callbacks routed through `PermissionEngine`, unknown-notification resilience).
   - **Antigravity (`packages/adapters-antigravity/src/index.ts`)**: Real-time `tool_call`/`tool_result` streaming without duplicate emissions and safe `externalThreadId` tracking for continuation.
   - **Hermes (`packages/adapters-hermes/src/index.ts`)**: Propagates configured `mcpServers` into ACP `session/new` & `session/load`.
   - **REA (`packages/rea/src/index.ts`)**: Supports `REA_MCP_ARGS` override defaulting cleanly to `['--mcp']`.
4. **Universal Provider Gateway V5 & Mode D Privacy Enforcement**:
   - Native SSE streaming for Anthropic (`/v1/messages`), Gemini (`:streamGenerateContent?alt=sse`), and OpenAI Responses API (`/responses`), plus pluggable `ProtocolPluginHandler` registration (`packages/providers/src/multi-stream.ts`).
   - Dynamic config-to-gateway sync (`ConfigManager.onChange` -> `ProviderGateway.syncProfiles`), `shellgpt profile remove`, and `--expires` credential profile deadlines.
   - Strict Mode D privacy gates: `local-only` skips cloud APIs/agents completely, `privacy-first` prefers local runtimes first, and `dataSharingAllowed: false` clears cloud `supportingAgents`.
   - Fixed stdio `shellgpt mcp server` lifecycle to stay alive serving MCP requests until EOF/`SIGINT`/`SIGTERM`.
5. **Claude Compatibility, Hermes Features & Live TUI**:
   - Path-scoped `.claude/rules/*.md` (`paths:`/`globs:` frontmatter matching only when target files match), `.worktreeinclude` safe asset copying (blocking protected `.env`/symlinks), `.claude/output-styles/*.md` + built-in output styles, `.claude/agents/*.md` (`/agent run <custom>`), `.claude-plugin/marketplace.json` discovery, `/remember` persistent project memory, numbered `/resume`, syntax-highlighted code blocks, and live TUI `agent.event` streaming.
6. **Observability, Benchmarks, Cross-Platform CI & Red Team Round 2**:
   - Prefix-filtered `shellgpt logs [agent|mcp]` with disk JSONL hydration, redacted `shellgpt diagnostics export`, opt-in disabled-by-default OTLP HTTP exporter, and live `shellgpt benchmark [startup|routing|tools]` (`docs/v5/BENCHMARKS.md`).
   - Remediated 4 V5 security findings (`SG-17` through `SG-20`) covering Plugin & Hook TOCTOU protection, `proposeLearnedSkill` hardening, explicit installer consent, and diagnostics path safety (`docs/security/RED_TEAM_V5_REPORT.md`).
   - Added Linux/Windows/macOS GitHub Actions CI matrix, `bin/shellgpt.cmd`, `scripts/install.ps1`, CycloneDX SBOM, and SHA-256 release checksums.
