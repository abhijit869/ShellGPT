# Upstream License Audit & Source-Provenance Registry

Audit date: `2026-12-03T08:40:03Z`  
Snapshot manifest: [commits.lock.json](commits.lock.json)

## 1. Upstream Repository License Summary

| Repository | Pinned Commit | Tracked Files | Root License | Submodule / Sub-component Qualifications | ShellGPT Integration Rule |
|---|---|---|---|---|---|
| `anthropics/claude-code` | `c154b0f86e6c25a5881b5ead2ad883bc33051f6d` | 3,442 | Proprietary (`LICENSE.md`: © Anthropic PBC, Commercial Terms of Service) | None | **Exclude all proprietary source/mods.** Use only publicly documented CLI/settings/hooks/plugins/directory interfaces for original ShellGPT TypeScript implementation. No binary extraction or redistribution. |
| `NousResearch/hermes-agent` | `c25002c03cbe66f4aabde39c1118e640c0847089` | 29,308 | MIT (`LICENSE`: Copyright (c) 2025 Nous Research) | Mixed sub-components: `plugins/security-guidance/NOTICE` & `LICENSE` are **Apache-2.0** (Anthropic plugin origin); `optional-skills/creative/*/LICENSE*` carry per-skill notices; `apps/desktop/src/plugins/hermes-bots/LICENSE` has its own notice. | **Protocol boundary & MIT-only selective design reference.** Integrate via ACP stdio boundary (`hermes acp` / `acp_adapter/entry.py`) or independent TypeScript implementation. Any future direct MIT code adaptation must retain full copyright & permission notices and exclude non-MIT subdirectories unless cleared. |
| `openai/codex` | `ec746e0366ab26dae37f3a24d46fc081238e4c05` | 10,695 | Apache-2.0 (`LICENSE`, `NOTICE`: Copyright 2025 OpenAI; Ratatui MIT attribution) | `codex-rs/vendor/bubblewrap/` includes `COPYING` / `LICENSE` (LGPL-2.0-or-later). | **Supported CLI / App-Server protocol boundary only.** Invokes user-installed `codex` (`codex exec --json`, `codex app-server`) without copying Rust source or vendored bubblewrap binaries. |
| `morluto/rea` | `504064c4b9af493dc23f8634ab8169c2953100a2` | 10,122 | MIT (`LICENSE`: Copyright (c) 2026 morluto) | 5 uninitialized gitlink submodules (`third_party/binwalk`, `ghidra-nativeaot`, `jadx-headless-mcp`, `unblob`, `wakaru`); `THIRD_PARTY_NOTICES.md` & `licenses/` document optional engines (GPL-2.0/3.0, LGPL-2.0, Apache-2.0, BSD-3, commercial IDA/Hopper/JEB bridges). | **Supported MCP & CLI boundary only.** Discovers and calls user-installed `rea` / `rea-agents` over stdio MCP (`rea mcp`) with workspace target authorization and untrusted output sanitization. Does not bundle or redistribute third-party RE engines. |
| `anthropics/claude-plugins-official` | `e599fbcef8b361848e833ec5e3f5de10f450dac7` | 941 | Apache-2.0 (`LICENSE`) | Individual plugins under `plugins/*` and `external_plugins/*` each include their own `LICENSE` / `NOTICE.md` files (39 plugin license files detected). | **Reference schema & quarantined catalog.** Never auto-enable or auto-execute downloaded plugins, hooks, or MCP servers; enforce `DISCOVERED -> INSPECTED -> VALIDATED -> APPROVED -> ENABLED` quarantine with per-plugin license & integrity audit. |

## 2. ShellGPT Distribution License Compatibility

ShellGPT is licensed under the **MIT License** (`LICENSE`).
- All ShellGPT TypeScript packages (`apps/*`, `packages/*`) and Python sidecars/bridges (`server.py`, `gateway.py`, `services/antigravity-sidecar/sidecar.py`) are original code authored for ShellGPT.
- No proprietary `claude-code` code, mods, binaries, or UI assets are copied or redistributed.
- External CLIs and MCP servers (`agy`, `codex`, `claude`, `hermes`, `rea`) execute as separate user-supplied subprocesses over documented CLI/ACP/MCP boundaries under their own respective licenses.

## 3. Source-Provenance Registry

| ShellGPT Artifact / Module | Origin / Authoring Method | Upstream License Obligation | Verification Status |
|---|---|---|---|
| `apps/*`, `packages/*` | Original TypeScript implementation authored for ShellGPT (using documented schemas & protocols) | MIT (ShellGPT) | Verified (zero vendored upstream code) |
| `services/antigravity-sidecar/sidecar.py` | Original Python stdio JSON-RPC bridge for optional `google.antigravity` SDK | MIT (ShellGPT) | Verified |
| `server.py`, `gateway.py` | Original Python Anthropic-compatible local bridge scripts | MIT (ShellGPT) | Verified via `npm run test:python` |
| `docs/upstream/*-inventory.json` | Generated programmatically via Git tree enumeration & SHA-256 hashing of isolated research clones | Metadata only | Verified against 54,508 tracked entries |
| Runtime npm dependencies (`package-lock.json`) | Standard npm packages (`zod`, `yaml`, `diff`, `ignore`, `ajv`, `pino`, `semver`, `ws`, `@clack/prompts`, `@modelcontextprotocol/*`, `cross-spawn`, `jsonc-parser`, `smol-toml`, `write-file-atomic`) | Permissive OSS (MIT / Apache-2.0 / ISC / BSD) | Locked in `package-lock.json` |
