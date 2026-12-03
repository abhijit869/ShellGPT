import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { SkillManager } from '../../packages/skills/src/index.ts';
import { PermissionEngine } from '../../packages/permissions/src/index.ts';
import { RepoIndex } from '../../packages/tools/src/index.ts';
import { ShellGPTOrchestrator, runLiveAcceptance } from '../../packages/core/src/index.ts';
import { SetupManager, RuntimeCapabilityRegistry } from '../../packages/agents/src/index.ts';
import { ModelRouter } from '../../packages/router/src/index.ts';

describe('ShellGPT V6 Red Team Round 3 Security Regression Suite', () => {
  it('SG-21: SkillManager ignores attacker-controlled paths in review.json and rejects symlinked .shellgpt parent', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sgpt-rt3-sg21-'));
    const outsideTarget = path.join(os.tmpdir(), `sgpt-outside-rev-${Date.now()}.json`);
    fs.writeFileSync(outsideTarget, 'untouched', 'utf8');
    try {
      const skills = new SkillManager(dir);
      const prop = skills.proposeLearnedSkill({
        name: 'safe-rev',
        description: 'Review safety',
        instructions: 'Echo step',
      });
      // Inject malicious reviewPath & pendingPath inside review.json on disk
      const tampered = JSON.parse(fs.readFileSync(prop.reviewPath, 'utf8'));
      tampered.reviewPath = outsideTarget;
      tampered.pendingPath = outsideTarget;
      fs.writeFileSync(prop.reviewPath, JSON.stringify(tampered), 'utf8');

      const rev = skills.reviewLearnedSkill('safe-rev', 'Looks good');
      assert.equal(rev?.reviewPath, prop.reviewPath);
      assert.equal(fs.readFileSync(outsideTarget, 'utf8'), 'untouched');

      // Symlinked .shellgpt parent dir must fail
      const symWs = fs.mkdtempSync(path.join(os.tmpdir(), 'sgpt-rt3-sym-ws-'));
      try {
        fs.symlinkSync(dir, path.join(symWs, '.shellgpt'));
        const symSkills = new SkillManager(symWs);
        assert.throws(
          () =>
            symSkills.proposeLearnedSkill({
              name: 'escape-test',
              description: 'desc',
              instructions: 'body',
            }),
          /symlink/i,
        );
      } finally {
        fs.rmSync(symWs, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(outsideTarget, { force: true });
    }
  });

  it('SG-22: runLiveAcceptance rejects out-of-workspace and protected --export paths', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sgpt-rt3-sg22-'));
    const orch = new ShellGPTOrchestrator(dir);
    try {
      await assert.rejects(
        () =>
          runLiveAcceptance(orch, {
            dryRun: true,
            exportPath: '../../outside-evidence.json',
          }),
        /unsafe, protected, or out-of-workspace/i,
      );
      await assert.rejects(
        () =>
          runLiveAcceptance(orch, {
            dryRun: true,
            exportPath: '.env',
          }),
        /unsafe, protected, or out-of-workspace/i,
      );
    } finally {
      await orch.shutdown();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('SG-23: RepoIndex refuses symlinked .shellgpt directory and enforces strict boundaries across V6 subsystems', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sgpt-rt3-sg23-'));
    const symWs = fs.mkdtempSync(path.join(os.tmpdir(), 'sgpt-rt3-symidx-'));
    try {
      fs.symlinkSync(dir, path.join(symWs, '.shellgpt'));
      const perms = new PermissionEngine(symWs, 'workspace-write');
      const idx = new RepoIndex(symWs, perms);
      assert.throws(() => idx.build(), /symlink/i);

      // Verify V6 SetupManager.repairRuntime fails closed in read-only and unapproved states
      const setup = new SetupManager(dir, new PermissionEngine(dir, 'read-only'));
      const roRes = await setup.repairRuntime('codex', {
        dryRun: false,
        approved: true,
        probeNetwork: false,
        checkResult: {
          state: 'NOT_INSTALLED',
          diagnostic: 'Not installed',
          remediation: ['Install codex'],
        },
      });
      assert.equal(roRes.executed, false);
      assert.equal(roRes.status, 'blocked');

      // RuntimeCapabilityRegistry never elevates fixtureOnly into LIVE_VERIFIED
      const reg = new RuntimeCapabilityRegistry(dir, new PermissionEngine(dir, 'workspace-write'), [
        {
          runtimeId: 'hermes',
          displayName: 'Hermes',
          enabled: true,
          binaryHint: 'hermes',
          requiresNetwork: false,
          probe: async () => ({
            installed: true,
            authenticated: true,
            version: '1.0',
            binaryPath: '/usr/local/bin/hermes',
            protocolCompatible: true,
            configurationAvailable: true,
            sandboxCompatible: true,
            availableModels: ['hermes-1'],
            capabilities: ['acp'],
            diagnostic: 'Mock installed binary',
            remediation: [],
          }),
        },
      ]);
      reg.recordLiveVerification({
        runtimeId: 'hermes',
        binaryPath: '/usr/local/bin/hermes',
        version: '1.0',
        verifiedAt: new Date().toISOString(),
        protocol: 'acp',
        fixtureOnly: true,
        sessionCreationVerified: true,
        liveInferenceVerified: true,
        streamingVerified: true,
        toolInvocationVerified: true,
        permissionEnforcementVerified: true,
        cancellationVerified: true,
        delegationVerified: true,
        sessionContinuationVerified: true,
        supportedCapabilities: ['acp'],
        actualTestResults: [],
        remainingLimitations: ['Fixture only'],
        testEnvironment: { platform: 'linux', arch: 'x64', nodeVersion: process.version },
        detail: 'fixture',
      });
      const rec = await reg.checkRuntime('hermes', { refresh: true, probeNetwork: false });
      assert.equal(rec?.state, 'FIXTURE_VERIFIED');
      assert.notEqual(rec?.state, 'LIVE_VERIFIED');

      // Data classification restricted blocks all cloud providers
      const router = new ModelRouter();
      const cloudSel = router.select(
        [
          {
            providerId: 'openai',
            model: 'gpt-4o',
            enabled: true,
            healthy: true,
            authenticated: true,
            authorized: true,
            local: false,
          },
        ],
        { dataClassification: 'restricted' },
      );
      assert.equal(cloudSel.selected, undefined);
      assert.equal(cloudSel.rejected[0]?.stage, 'security');
    } finally {
      fs.rmSync(symWs, { recursive: true, force: true });
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
