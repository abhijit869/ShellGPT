# REA (rea-agents) Reverse Engineering MCP Verification

## 1. Environment & Binary Discovery

- **Command**: `./bin/shellgpt runtime check rea --json`, `./bin/shellgpt rea doctor`
- **Executable Probed**: `rea` / `rea-agents` (`REA_MCP_ARGS` override defaults to `['--mcp']`)
- **Detected Binary**: Not installed in PATH inside the current container sandbox.
- **Granular State**: `NOT_INSTALLED` (`BLOCKED` for live `rea` binary execution in container).
- **Detected Analysis Support Engines in Container**:
  - `/usr/bin/objdump` — Present
  - `/usr/bin/gdb` — Present
  - `/usr/local/python/current/bin/python3` (`3.14.2`) — Present
  - `ghidra`, `rizin`, `apktool`, `adb` — Missing (`NOT_INSTALLED`)

## 2. Protocol & Security Verification

- **Stdio MCP Protocol & Boundary Verification (`packages/rea/src/index.ts`)**: **FIXTURE_VERIFIED**
  - Verified stdio MCP tool discovery (`rea tools` / `runDoctor`), `O_NOFOLLOW` + `realpath` target containment boundaries, authorization checks prior to reverse-engineering runs, and untrusted output sanitization in `tests/unit/saoe_and_contracts.test.ts` and `tests/security/redteam_suite.test.ts`.
- **Submodule Provenance Audit**: Documented in [docs/v5/REA_SUBMODULE_AUDIT.md](REA_SUBMODULE_AUDIT.md) — 5 upstream gitlinks in `morluto/rea` are never automatically cloned/bundled by ShellGPT.

## 3. Host-Side Live Verification Steps

```bash
./bin/shellgpt setup rea --dry-run
./bin/shellgpt runtime check rea --json
./bin/shellgpt rea doctor
SHELLGPT_LIVE_TESTS=1 node --no-warnings --test tests/live/rea.test.ts
```
