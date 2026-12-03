# REA & Submodule License Audit (V5)

- **Pinned Upstream Snapshot**: `morluto/rea` commit `504064c4b9af493dc23f8634ab8169c2953100a2` (`MIT`, `docs/upstream/rea-inventory.json`)
- **ShellGPT Integration Boundary**: `packages/rea/src/index.ts` communicates strictly over user-supplied `rea --mcp` stdio JSON-RPC through `McpManager`. Zero REA source files, binaries, or submodule code are bundled or redistributed inside ShellGPT.

## 1. Five Upstream REA Git Submodules (Uninitialized in Pinned Snapshot)

| Submodule Path | Pinned Gitlink Commit | Upstream Inventory Status | Distribution Status in ShellGPT |
| --- | --- | --- | --- |
| `third_party/binwalk` | `4fdab3d464d97b68e0af9088df3f9e2e1545b21c` | Uninitialized gitlink (`gitlink-only` in `commits.lock.json`) | Not bundled / not redistributed (`MCP_BOUNDARY_ONLY`) |
| `third_party/ghidra-nativeaot` | `effeb734fc570c32650f88b159608979dc7b423e` | Uninitialized gitlink (`gitlink-only`) | Not bundled / not redistributed (`MCP_BOUNDARY_ONLY`) |
| `third_party/jadx-headless-mcp` | `2b2a560e8035169f75e3c4f1695e773f9c0eebd0` | Uninitialized gitlink (`gitlink-only`) | Not bundled / not redistributed (`MCP_BOUNDARY_ONLY`) |
| `third_party/unblob` | `1fcc7a0a584a70a96c31f5a276c20944d199a089` | Uninitialized gitlink (`gitlink-only`) | Not bundled / not redistributed (`MCP_BOUNDARY_ONLY`) |
| `third_party/wakaru` | `8219bf5016a063d7fb215101a8c45d5959ec733f` | Uninitialized gitlink (`gitlink-only`) | Not bundled / not redistributed (`MCP_BOUNDARY_ONLY`) |

## 2. Optional Third-Party Engine License Files Cataloged in `morluto/rea`

Observed in `docs/upstream/rea-inventory.json`:
- `THIRD_PARTY_NOTICES.md`
- `licenses/GPL-3.0.txt`, `licenses/LGPL-2.0.txt`, `licenses/Apache-2.0.txt`, `licenses/GCC-Runtime-Library-Exception-3.1.txt`
- Engine notices: `licenses/ghidra-12.2-{LICENSE,NOTICE,DISCLAIMER}.txt`, `licenses/frida-17.23.2-COPYING.txt`, `licenses/pefile-2024.8.26-LICENSE.txt`, `third_party/pwndbg/LICENSE.md`, `third_party/evmole/LICENSE`.

## 3. Compliance Determination

1. **ShellGPT MIT Package Redistribution**: Clear — ShellGPT contains zero code from `morluto/rea` or any of the 5 submodules.
2. **If Bundling `rea` Externally**: Recursive license review of the 5 uninitialized gitlinks (`binwalk`, `ghidra-nativeaot`, `jadx-headless-mcp`, `unblob`, `wakaru`) remains **BLOCKED** until checked out in an online environment and cleared against GPL-3.0/LGPL-2.0/Apache-2.0 compatibility requirements.
3. **Authorized Target Policy**: `ReaIntegration` enforces `authorizeTarget()` / `isTargetAuthorized()` (`realpathSync` + symlink rejection) so third-party binaries or unapproved directories cannot be analyzed without explicit user authorization.
