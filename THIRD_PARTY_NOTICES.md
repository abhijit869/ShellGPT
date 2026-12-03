# Third-Party Notices

ShellGPT is licensed under the MIT License ([LICENSE](LICENSE)).

## Bundled / Direct Runtime Dependencies (`package.json`)

| Package | Version | Source Registry |
| --- | --- | --- |
| `@clack/prompts` | `1.7.0` | npm |
| `@modelcontextprotocol/client` | `2.3.1` | npm |
| `@modelcontextprotocol/core` | `2.3.1` | npm |
| `@modelcontextprotocol/server` | `2.3.1` | npm |
| `ajv` | `8.20.0` | npm |
| `cross-spawn` | `7.0.6` | npm |
| `diff` | `9.0.0` | npm |
| `ignore` | `7.0.6` | npm |
| `jsonc-parser` | `3.3.1` | npm |
| `pino` | `10.4.0` | npm |
| `semver` | `7.8.5` | npm |
| `smol-toml` | `1.9.0` | npm |
| `ws` | `8.21.0` | npm |
| `write-file-atomic` | `7.0.0` | npm |
| `yaml` | `2.9.0` | npm |
| `zod` | `4.6.6` | npm |
| `@types/node` (dev) | `^26.6.6` | npm |
| `typescript` (dev) | `^7.0.2` | npm |

Exact resolved license identifiers and PURLs are generated reproducibly into [docs/release/sbom.cdx.json](docs/release/sbom.cdx.json).

## Pinned Upstream Research Snapshots (`docs/upstream/commits.lock.json`)

ShellGPT does **not** redistribute proprietary source or uninitialized third-party submodules from upstream snapshots. External agent runtimes execute only via user-supplied processes over documented CLI/ACP/MCP interfaces under their own licenses:

- `NousResearch/hermes-agent` (`c25002c03cbe66f4aabde39c1118e640c0847089`) — MIT (selective subcomponents Apache-2.0)
- `openai/codex` (`ec746e0366ab26dae37f3a24d46fc081238e4c05`) — Apache-2.0 (`codex-rs/vendor/bubblewrap` LGPL-2.0-or-later not bundled)
- `morluto/rea` (`504064c4b9af493dc23f8634ab8169c2953100a2`) — MIT (5 optional uninitialized third-party submodules not redistributed)
- `anthropics/claude-plugins-official` (`e599fbcef8b361848e833ec5e3f5de10f450dac7`) — Apache-2.0 root + per-plugin `LICENSE` / `NOTICE.md` files
- `anthropics/claude-code` (`c154b0f86e6c25a5881b5ead2ad883bc33051f6d`) — Proprietary (`LICENSE.md`), source excluded cleanly; only documented configuration/file-format compatibility is implemented independently in original TypeScript.
