# ShellGPT V6 Clean Standalone Tarball Installation Verification

ShellGPT V6 validates standalone packaging outside the `/workspaces/ShellGPT` monorepo tree:

1. **Package Hygiene ([`.npmignore`](../../.npmignore))**: Excludes development artifacts, local SQLite databases (`*.db*`), `.shellgpt/`, `.agents/`, `tests/`, `.github/`, `.env*`, encrypted credential stores (`secrets.enc`, `.local-key`), `.venv/`, `__pycache__/`, and oversized inventory dumps while keeping runtime assets (`bin/`, `apps/`, `packages/`, `skills/`, `server.py`, `gateway.py`, docs locks).
2. **Standalone TypeScript Bootstrapper ([`bin/bootstrap.mjs`](../../bin/bootstrap.mjs))**: Node 24's built-in type-stripping disallows `.ts` execution inside `/node_modules/` (`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`). `bin/bootstrap.mjs` registers lightweight `node:module` hooks (`registerHooks`) mapping `@shellgpt/*` workspace specifiers and stripping TypeScript types cleanly inside the packaged distribution root so `npm install -g shellgpt-<ver>.tgz` or local tarball installs work directly.
3. **Automated E2E Pack & Extract Test ([`v6_clean_install.test.ts`](../../tests/e2e/v6_clean_install.test.ts))**:
   - Packs a real npm tarball via `npm pack` with isolated cache (`npm_config_cache`).
   - Verifies archive contents via `tar -tzf` (`bin/bootstrap.mjs`, `bin/shellgpt`, `apps/cli/src/index.ts`, `packages/core/src/index.ts` present; `tests/`, `.shellgpt/`, `.agents/`, `*.db` absent).
   - Extracts into an isolated temporary `/tmp` prefix under `node_modules/@shellgpt/cli` without monorepo symlinks and invokes `--version`, `--help`, `doctor --json`, `setup --dry-run --json`, and `runtime list --json` cleanly.
