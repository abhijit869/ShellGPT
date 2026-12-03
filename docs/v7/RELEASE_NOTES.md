# ShellGPT V7 Release Notes — Unified Developer Experience & Production Certification

ShellGPT V7 unifies the terminal experience, authenticated local control-plane service, shared client SDK, and optional Desktop / VS Code / loopback Web Dashboard interfaces around the single authoritative `ShellGPTOrchestrator` engine:

## Highlights

- **Host Activation & Live Readiness Separation**: Added `SetupManager.generateHostActivationReport()` (`shellgpt setup --report [--json]`) covering OS/WSL/container prerequisites and manual host auth instructions across Windows, WSL, Linux, and macOS, plus granular breakdown in [live-verify.ts](../../packages/core/src/live-verify.ts) separating `fixtureVerified`, `runtimeReady`, `liveInferenceVerified`, `liveToolVerified`, and `liveDelegationVerified`.
- **8 Premium Terminal Templates & Centralized Design Tokens (`@shellgpt/ui-theme`)**: Implemented all 8 templates (`ultimate-fusion` **default**, `claude-hermes-hybrid`, `cyberpunk-intelligence`, `minimal-professional`, `autonomous-agent-command-center`, `universal-provider-model-studio`, `hacker-matrix`, `enterprise-developer`), TrueColor/ANSI-256/ANSI-16/NO_COLOR/monochrome detection, dynamic layouts (`minimal`, `balanced` **default**, `dashboard`), optional ASCII branding (`logoEnabled`), and `/theme list|preview|use|import|export`, `/layout`, `/logo`, `/display`.
- **Canonical Streaming Event Protocol (`@shellgpt/event-protocol`)**: Versioned `v1` protocol supporting all 21 lifecycle, message, agent, task, tool, permission, provider, runtime, verification, cancellation, and error events with monotonic sequence numbers (`seq`), secret redaction, and `replay: true` cursor recovery.
- **Secure Local Service & Shared Client SDK (`@shellgpt/local-service`, `@shellgpt/client-sdk`)**: Authenticated loopback HTTP+SSE (`127.0.0.1` only) and `0o600` Unix IPC socket service with timing-safe Bearer auth, `Host`/`Origin` validation, rate limiting, `revision` + active-task locks (`409` concurrency guard), `idempotencyKey` deduplication, cross-client `permission.required`/`permission.resolved` flow, and CLI `shellgpt service start|status|token`.
- **Optional Unified Clients (`apps/desktop`, `apps/vscode`, `apps/web`)**:
  - **Desktop (`@shellgpt/desktop`)**: 3-pane collapsible ShellGPT interface backed by Tauri 2 CSP config, strict allowlisted `DesktopIpcBridge`, XSS-hardened Markdown sanitization, cloud-metadata/scheme-filtered external link confirmation, and workspace selection approval.
  - **VS Code (`shellgpt-vscode`)**: Extension manifest and Workspace Trust-enforced controller supporting all 11 editor/chat/diff/diagnostics/agent/session commands without uploading the entire workspace.
  - **Local Web Dashboard (`@shellgpt/web`)**: Loopback-only (`127.0.0.1`) SPA with `script-src 'self'` CSP, dynamic user Bearer auth, session/Brain/Task DAG/Model Studio/MCP/Usage views.
- **Red Team Round 4 (`SG-24`..`SG-26`)**: Verified workspace task ownership, `read-only` DAG protections, desktop IPC/workspace/XSS hardening, and web CSP/Referrer headers (`docs/security/RED_TEAM_V7_REPORT.md`).

## Host Live Runtime Blocker Note

In this offline container sandbox (`AUTH_REQUIRED` for `antigravity`, `BROKEN_INSTALLATION` symlink for `codex`, `NOT_INSTALLED` for `hermes`/`rea`, offline cloud/local models, `claude` disabled), live unmocked external runs honestly report blocked (`SHELLGPT_LIVE_TESTS=1 npm run test:live`). Execute `shellgpt verify live --yes` on an authenticated host workstation for full live external certification.
