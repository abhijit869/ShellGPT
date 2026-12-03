# ShellGPT V4 to V5 Upgrade Guide

## Preserved Compatibility

- Existing `.shellgpt/` workspace files, SQLite `.shellgpt/shellgpt.db` databases, encrypted `secrets.enc`, and Python bridges (`server.py`, `gateway.py`, `start.sh`, `gateway-start.sh`, `claude-with.sh`) remain compatible with no destructive migrations.
- `configVersion` remains `2` with backward-compatible defaults (`observability.otlpEnabled: false`, flexible `general.outputStyle`, optional `routing.activeCredentialProfileId`).

## Key Workflow Additions & Behavioral Changes

1. **Runtime Discovery & Setup Commands**:
   ```bash
   shellgpt runtime list --json
   shellgpt runtime discover --json
   shellgpt runtime check codex --json
   shellgpt setup --dry-run
   ```
   - V5 no longer considers a runtime live solely because a binary or symlink exists. On authenticated hosts, run `SHELLGPT_LIVE_TESTS=1 npm run test:live` or inspect `.shellgpt/runtime-verifications.json`.
2. **External Software Setup Consent (`SG-20`)**:
   - `shellgpt setup <runtime>` now requires explicit `--yes` even when permission mode is set to `trusted-automation`.
3. **TOCTOU Verification for Plugins & Hooks (`SG-17`, `SG-18`)**:
   - If you edit a previously approved plugin directory (`plugin.json`, `mcp_config.json`, `hooks.json`, `skills/`) or `.shellgpt/hooks.json`, re-run approval (`/plugin approve <id>` / `/hooks trust <name>`) before execution; drifted files are quarantined automatically.
4. **Stdio MCP Server**:
   - `shellgpt mcp server` now remains open across persistent client connections until EOF or `SIGINT`/`SIGTERM` instead of exiting prematurely after handshake.
5. **Credential Profiles & Mode D Privacy**:
   - Use `shellgpt profile add <id> <provider> <secretRef> [priority] [budget] [--expires <iso>]` and `shellgpt profile remove <id>`.
   - `local-only` routing strategy now skips all cloud providers and cloud external agents; `privacy-first` attempts healthy local models before cloud endpoints.
6. **Observability & Benchmarks**:
   ```bash
   shellgpt logs agent
   shellgpt logs mcp
   shellgpt diagnostics export
   shellgpt benchmark --json
   ```
