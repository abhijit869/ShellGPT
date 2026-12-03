# ShellGPT Architecture Guide

## High-Level Architecture

```
ShellGPT CLI / Terminal UI (apps/cli)
  │
  ├── Input & Command Parser (CLI subcommands + Interactive Slash Commands)
  ├── Session & Context Manager (packages/memory — SQLite DatabaseSync + Context Compaction)
  ├── ShellGPT Central Orchestrator (packages/core — 17-step State Machine + Self-Healing + Tool Effects Ledger)
  │     ├── Intelligent 7-Tier Router (packages/router — Multi-Key Credential Profiles + /route explain)
  │     ├── Antigravity, Codex & Hermes Instruction Bridge (packages/agents)
  │     └── Parallel DAG Task Scheduler & Worktree Patch Integration
  ├── Agent & Provider Adapters
  │     ├── Google Antigravity Adapter (packages/adapters-antigravity + services/antigravity-sidecar)
  │     ├── OpenAI Codex Adapter (packages/adapters-codex)
  │     ├── Hermes Agent ACP Adapter & Safe Importer (packages/adapters-hermes + packages/hermes-bridge)
  │     ├── Optional Claude Code Adapter (packages/adapters-claude + gateway.py + server.py)
  │     └── Universal Provider Gateway (packages/providers — 18+ providers, Gemini/Anthropic/Azure/OpenAI/Local)
  ├── MCP Client, Server & REA Integration
  │     ├── Native MCP Client (packages/mcp — @modelcontextprotocol/client stdio / Streamable HTTP / SSE)
  │     ├── ShellGPT MCP Server (packages/mcp-server — permission-bounded delegate_to_agent)
  │     └── REA Reverse Engineering (packages/rea — morluto/rea dynamic MCP integration)
  ├── Compatibility & Extensibility Engine
  │     ├── Claude Compatibility Engine (packages/claude-compat — native, compatible, hybrid, migration)
  │     ├── Skills System (packages/skills — 13 native skills + dynamic ecosystem discovery)
  │     ├── Lifecycle Hook Engine (packages/hooks — SHA-256 digest trust + PermissionEngine gating)
  │     └── Plugin Quarantine Registry (packages/plugins — DISCOVERED->INSPECTED->VALIDATED->APPROVED->ENABLED)
  ├── Security & Sandbox Kernel
  │     ├── Permission & Policy Engine (packages/permissions — 5 modes, O_NOFOLLOW, network policy, secret redaction)
  │     └── Subprocess Sandbox (packages/sandbox — buildScopedEnv allowlists, PGID kill, network proxy/unshare isolation)
  └── Coding & Git Toolkit (packages/tools — MultiEdit, DeleteFile, NotebookEdit, WebFetch, Todo, worktree patches)
```

## Five Execution Modes

1. **MODE A — Custom API Controller (`MODE_A_CUSTOM_API`)**:
   - Triggered when an authorized API provider (Asemprotic, OpenAI, Anthropic, Gemini, Azure OpenAI, OpenRouter, DeepSeek, etc.) is configured and healthy.
   - Runs an 8-round tool-calling loop with `NATIVE_TOOL_SCHEMAS`, trusted hooks, `tool_effects` idempotency tracking, and subagent delegation.
2. **MODE B — Antigravity Primary Brain (`MODE_B_ANTIGRAVITY_PRIMARY`)**:
   - Triggered when selected explicitly or when no primary API is configured and authenticated `agy` is ready.
   - Delegates implementation, debugging, refactoring, and testing subtasks to Codex via canonical task envelopes.
3. **MODE C — Codex Primary Brain (`MODE_C_CODEX_PRIMARY`)**:
   - Triggered via `/agent codex` or fallback policy when authenticated `codex` is ready.
   - Delegates architecture/planning/analysis subtasks to Antigravity.
4. **MODE D — Local Model Recovery (`MODE_D_LOCAL_RECOVERY`)**:
   - Triggered when local Ollama, LM Studio, llama.cpp, or vLLM endpoints are online, with explicit reduced-capability warnings.
5. **MODE E — Hermes Agent ACP (`MODE_E_HERMES_PRIMARY`)**:
   - Triggered when authenticated Hermes ACP runtime (`hermes acp`) is selected or configured as fallback, routing permission prompts through `PermissionEngine`.

## Instruction Precedence & Canonical Task Envelope

The `InstructionBridge` enforces explicit precedence without blindly concatenating conflicting rules:
1. Per-task instruction overrides (Precedence 1 — Highest)
2. `.shellgpt/instructions.md` (Precedence 2)
3. `AGENTS.md` and `.agents/rules/*.md` (Precedence 3)
4. `CLAUDE.md` and `.claude/instructions.md` (Precedence 4)
5. `GEMINI.md` (Precedence 5)
6. ShellGPT global settings (Precedence 6 — Lowest)

Every delegated task uses the canonical envelope:
`task_id, parent_id, parent_session_id, requested_by, assigned_to, role, objective, scope, instructions, context_refs, allowed_paths, protected_paths, available_tools, expected_outputs, permissions, deadline, validation_commands, cancellation_token`.
