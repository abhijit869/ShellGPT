# ShellGPT V6 Red Team Round 3 Security Audit Report

**Audit Date**: 2026-12-03  
**Scope**: All new and modified ShellGPT V6 subsystems (`packages/skills`, `packages/core/src/live-verify.ts`, `packages/tools/src/repo-index.ts`, `packages/agents/src/setup-manager.ts`, `packages/agents/src/runtime-registry.ts`, `packages/router`, `packages/memory`, `packages/plugins`, `apps/cli/src/palette.ts`).  
**Baseline Preserved**: All V4 (`SG-01`..`SG-16` in [RED_TEAM_REPORT.md](./RED_TEAM_REPORT.md)) and V5 Round 2 (`SG-17`..`SG-20` in [RED_TEAM_V5_REPORT.md](./RED_TEAM_V5_REPORT.md)) regressions remain verified.

## Summary of V6 Round 3 Findings

Three genuine implementation vulnerabilities (`SG-21` through `SG-23`) were identified directly in source code during V6 review, remediated, and covered by automated regression tests in [redteam_v6.test.ts](../../tests/security/redteam_v6.test.ts):

| ID | Severity | Component | Defect Summary | Remediation & Verification |
| --- | --- | --- | --- | --- |
| `SG-21` | High | `packages/skills/src/index.ts` (`SkillManager`) | `readReviewMetadata()` trusted `pendingPath` and `reviewPath` deserialized directly from `.shellgpt/skills-pending/<name>/review.json` on disk, allowing a tampered repository manifest to redirect `reviewLearnedSkill()` / `editLearnedSkill()` file I/O to arbitrary paths; `.shellgpt` parent symlink checks were also incomplete. | Canonicalized `pendingPath` and `reviewPath` strictly back to `.shellgpt/skills-pending/<name>/` inside `readReviewMetadata()` and added symlink rejection on `.shellgpt` itself. Verified in `SG-21` test. |
| `SG-22` | High | `packages/core/src/live-verify.ts` (`runLiveAcceptance`) | `--export` wrote evidence reports using only pattern filtering on `.env`/keys plus `O_NOFOLLOW` without verifying `permissions.isPathWithinWorkspace()` or `permissions.isPathProtected()`, allowing `../..` relative traversal outside the workspace root or into `.git/hooks`. | Enforced `permissions.isPathWithinWorkspace(targetOut)` and `!permissions.isPathProtected(targetOut)` prior to directory creation and descriptor opening (`O_NOFOLLOW`, `0o600`). Verified in `SG-22` test. |
| `SG-23` | Medium-High | `packages/tools/src/repo-index.ts` (`RepoIndex`) | `RepoIndex.build()` created `.shellgpt` via `fs.mkdirSync()` and wrote a temporary index via `fs.writeFileSync()` without verifying `.shellgpt` itself was not a symlink or opening the temporary file with `O_NOFOLLOW \| O_EXCL`. | Added `lstatSync` symlink rejection on `.shellgpt`, enforced `permissions.isPathWithinWorkspace(this.indexPath)`, and switched temporary file creation to `O_WRONLY \| O_CREAT \| O_EXCL \| O_NOFOLLOW` (`0o600`) before atomic rename. Verified in `SG-23` test. |

## Additional V6 Security Controls Verified

- **`repairRuntime` & `verify live` Consent Gates**: Explicitly refuse execution without `--yes` and remain blocked in `read-only` permission mode regardless of upstream flags.
- **`FIXTURE_VERIFIED` Separation**: `RuntimeCapabilityRegistry` preserves `fixtureOnly: true` evidence separately from `LIVE_VERIFIED` so offline test harnesses can never misrepresent external runtime readiness.
- **Data Classification Boundaries**: `ModelRouter` rejects cloud models when `dataClassification === 'restricted'` or when a provider's `allowedDataClassifications` excludes the active workload class.
- **Session-Scoped Checkpoint Ownership**: `CodingToolkit.restoreTaskCheckpoint()` validates checkpoint ownership against `expectedSessionId` and enforces `PermissionEngine` approval gates.
