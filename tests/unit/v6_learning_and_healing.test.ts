import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { SkillManager } from '../../packages/skills/src/index.ts';
import { PluginManager } from '../../packages/plugins/src/index.ts';
import { PermissionEngine } from '../../packages/permissions/src/index.ts';
import { MemoryManager } from '../../packages/memory/src/index.ts';
import { CodingToolkit } from '../../packages/tools/src/index.ts';
import { ShellGPTOrchestrator } from '../../packages/core/src/index.ts';

describe('V6 Self-Learning Review Lifecycle, Skill Args, Plugin Deps, Selective Patch & Self-Healing', () => {
  it('supports PROPOSED->REVIEWED->APPROVED->ENABLED lifecycle, reject/edit/disable/delete, and $ARGUMENTS', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-v6-skills-'));
    try {
      const skills = new SkillManager(dir);

      const prop = skills.proposeLearnedSkill({
        name: 'release-check',
        description: 'Run release readiness check on $1',
        instructions: 'Inspect target $1 with args $ARGUMENTS and verify build.',
        sourceTask: 'verify-build-workflow',
        applicableTools: ['run_command', 'read_file'],
        requiredPermissions: ['read-only'],
        evidenceSummary: 'Passed tsc + test suite cleanly.',
      });
      assert.equal(prop.status, 'PROPOSED');
      assert.ok(fs.existsSync(prop.reviewPath));
      assert.equal(skills.listPendingLearnedSkills()[0]?.status, 'PROPOSED');

      const edited = skills.editLearnedSkill('release-check', {
        instructions: 'Run lint and tests on $1 ($ARGUMENTS) before deploy.',
      });
      assert.equal(edited?.status, 'PROPOSED');

      const reviewed = skills.reviewLearnedSkill('release-check', 'Verified safe');
      assert.equal(reviewed?.status, 'REVIEWED');

      const enabled = skills.approveLearnedSkill('release-check');
      assert.ok(enabled);
      assert.equal(skills.listPendingLearnedSkills().length, 0);

      const loaded = skills.loadSkillContent('release-check', 'packages/core --strict');
      assert.ok(loaded?.renderedContent.includes('packages/core'));
      assert.ok(loaded?.renderedContent.includes('packages/core --strict'));

      assert.equal(skills.disableLearnedSkill('release-check'), true);
      assert.equal(skills.activateSkill('release-check'), undefined);
      assert.equal(skills.deleteLearnedSkill('release-check'), true);

      // Bundled skills cannot be deleted
      skills.discoverAll();
      assert.throws(() => skills.deleteLearnedSkill('code-review'), /bundled/i);

      // Reject path
      skills.proposeLearnedSkill({
        name: 'temp-reject',
        description: 'Reject me',
        instructions: 'Unused workflow',
      });
      assert.equal(skills.rejectLearnedSkill('temp-reject', 'No longer needed'), true);
      assert.equal(skills.listPendingLearnedSkills().length, 0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('validates plugin dependencies in PluginManager and supports selective multi-hunk patching & checkpoint ownership', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-v6-heal-'));
    try {
      // Plugin dependency check
      const pluginDir = path.join(dir, '.shellgpt', 'plugins', 'needs-dep');
      fs.mkdirSync(pluginDir, { recursive: true });
      fs.writeFileSync(
        path.join(pluginDir, 'plugin.json'),
        JSON.stringify({
          name: 'needs-dep',
          version: '1.0.0',
          dependencies: { 'missing-core-plugin': '^1.0.0' },
        }),
      );
      const pm = new PluginManager(dir);
      pm.discoverPlugins();
      const val = pm.validatePlugin('needs-dep');
      assert.equal(val.valid, false);
      assert.ok(val.issues.some((i) => i.includes('missing-core-plugin')));

      // Selective multi-hunk patch & task checkpoint ownership
      const perms = new PermissionEngine(dir, 'workspace-write');
      const memory = new MemoryManager(dir);
      const toolkit = new CodingToolkit(dir, perms, memory);
      const sessA = memory.createSession({ title: 'Session A' });
      const sessB = memory.createSession({ title: 'Session B' });

      const samplePath = path.join(dir, 'sample.txt');
      fs.writeFileSync(
        samplePath,
        [
          'line 1',
          'line 2',
          'line 3',
          'line 4',
          'line 5',
          'line 6',
          'line 7',
          'line 8',
          'line 9',
          'line 10',
        ].join('\n') + '\n',
      );
      const cp = toolkit.createTaskScopedCheckpoint(sessA.id, 'task-99', 'Before patch', ['sample.txt']);
      assert.ok(cp.label.includes('[task:task-99]'));

      const patch = [
        '--- a/sample.txt',
        '+++ b/sample.txt',
        '@@ -1,3 +1,3 @@',
        ' line 1',
        '-line 2',
        '+line TWO',
        ' line 3',
        '@@ -8,3 +8,3 @@',
        ' line 8',
        '-line 9',
        '+line NINE',
        ' line 10',
      ].join('\n') + '\n';

      // Apply ONLY hunk index 1 (line 9 -> line NINE), keeping hunk index 0 unchanged
      const patched = await toolkit.applySelectivePatch('sample.txt', patch, [1], {
        sessionId: sessA.id,
      });
      assert.equal(patched.applied, true);
      assert.equal(patched.selectedHunks, 1);
      const afterText = fs.readFileSync(samplePath, 'utf8');
      assert.ok(afterText.includes('line 2'));
      assert.ok(afterText.includes('line NINE'));

      // Ownership mismatch blocks cross-session restore
      await assert.rejects(
        () => toolkit.restoreTaskCheckpoint(cp.id, { expectedSessionId: sessB.id }),
        /does not belong to session/i,
      );
      await toolkit.restoreTaskCheckpoint(cp.id, { expectedSessionId: sessA.id });
      assert.ok(fs.readFileSync(samplePath, 'utf8').includes('line 9'));

      // Permission-gated self-healing workflow
      const orch = new ShellGPTOrchestrator(dir);
      orch.permissions.setMode('read-only');
      const blockedHeal = await orch.planAndExecuteSelfHealing({
        errorOutput: "Cannot find module 'missing-dep'",
        proposedCommands: ['npm install missing-dep'],
        repairHandler: async () => ({ actionTaken: 'should not run' }),
        verifyCommand: async () => ({ passed: true, evidence: 'ok' }),
      });
      assert.equal(blockedHeal.approvalGranted, false);
      assert.equal(blockedHeal.attemptsUsed, 0);

      orch.permissions.setMode('ask');
      orch.permissions.setApprovalCallback(async () => ({ approved: true }));
      const allowedHeal = await orch.planAndExecuteSelfHealing({
        errorOutput: 'TS2304: Cannot find name Foo',
        proposedCommands: ['npm run typecheck'],
        repairHandler: async () => ({ actionTaken: 'Defined interface Foo' }),
        verifyCommand: async () => ({ passed: true, evidence: 'tsc --noEmit exited 0' }),
      });
      assert.equal(allowedHeal.approvalGranted, true);
      assert.equal(allowedHeal.fixedAndVerified, true);
      assert.ok(allowedHeal.repairPlan && allowedHeal.repairPlan.length >= 2);
      await orch.shutdown();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
