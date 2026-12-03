# ShellGPT V7 Red Team Round 4 Security Audit Report

**Audit Date**: 2026-12-03

**Scope**: ShellGPT V7 subsystems (`packages/ui-theme`, `packages/event-protocol`, `packages/local-service`, `packages/client-sdk`, `apps/desktop`, `apps/vscode`, `apps/web`, `apps/cli/src/tui.ts`).

**Baseline Preserved**: All V4 (`SG-01`..`SG-16`), V5 Round 2 (`SG-17`..`SG-20`), and V6 Round 3 (`SG-21`..`SG-23`) regressions remain intact.

## Summary of V7 Round 4 Findings

Three genuine security defects (`SG-24` through `SG-26`) were identified in the new local service, desktop bridge, and web/IDE boundaries, remediated cleanly, and covered by regression tests in [redteam_v7.test.ts](../../tests/security/redteam_v7.test.ts):

| ID | Severity | Component | Defect Summary | Remediation & Verification |
| --- | --- | --- | --- | --- |
| `SG-24` | High | `packages/local-service/src/index.ts` (`ShellGPTLocalService`) | `GET /api/v1/tasks?sessionId=...` and `POST /api/v1/tasks/:id/cancel` operated directly on SQLite task/session identifiers without verifying ownership within `orchestrator.workspaceDir`; `/api/v1/team/reprioritize` and `/team/modify` did not enforce `read-only` permission restrictions; `validateHostAndOrigin()` allowed arbitrary port numbers on loopback `Host` headers. | Enforced `memory.getSession(sid, true)` / workspace task ownership before listing or cancelling tasks (`404` otherwise), denied `/team/reprioritize` and `/team/modify` in `read-only` mode (`403`), and pinned `Host` validation strictly to `actualPort` on loopback interfaces. Verified in `SG-24` test. |
| `SG-25` | High | `apps/desktop/src/ipc-bridge.ts` (`DesktopIpcBridge`, `sanitizeMarkdownToSafeHtml`, `validateExternalLinkNavigation`) | `workspace.select` blocked `/` without rejecting sensitive OS/credential directories (`/etc`, `/.ssh`, `/.aws`, etc.); `validateExternalLinkNavigation` allowed cloud metadata endpoints (`169.254.169.254`, `metadata.google.internal`); quote characters (`"`, `'`) remained unescaped inside `sanitizeMarkdownToSafeHtml`. | Rejected sensitive system/credential paths in `workspace.select`, blocked cloud metadata IPs/hostnames in `validateExternalLinkNavigation`, and escaped HTML quotes before rendering safe HTTP(S)-only links/code spans alongside allowlisted IPC command validation. Verified in `SG-25` test. |
| `SG-26` | Medium-High | `packages/local-service/src/index.ts`, `apps/vscode/src/index.ts` | Loopback web dashboard routes (`/`, `/app.js`) lacked explicit `Referrer-Policy: no-referrer` and `Cache-Control: no-store` headers; rate-limit bursting and VS Code Workspace Trust boundaries across multiple commands needed regression hardening. | Added `Referrer-Policy: no-referrer` and `Cache-Control: no-store` to Web Dashboard assets cleanly alongside strict CSP (`script-src 'self'`), verified sliding-window HTTP `429` throttling, and confirmed untrusted VS Code workspaces refuse chat, selection, diff review, and agent commands (`UNTRUSTED_WORKSPACE`). Verified in `SG-26` test. |

## Additional V7 Isolation Controls Verified

- **Non-Loopback Bind Refusal**: `ShellGPTLocalService` throws immediately if configured with `0.0.0.0` or any non-loopback host.
- **Session Concurrency & Idempotency**: Conflicting concurrent prompts return `409 SESSION_BUSY`, stale `expectedRevision` returns `409 REVISION_MISMATCH`, and matching `idempotencyKey` requests deduplicate without re-executing tasks.
- **Event Replay Discrimination**: `EventStreamBuffer.replayAfter()` marks replayed frames with `replay: true` so reconnecting clients never confuse historical logs with live execution.
- **Standalone Tarball Cleanliness**: Checked cleanly in `tests/e2e/v6_clean_install.test.ts` (zero secrets, SQLite DBs, or test files included).
