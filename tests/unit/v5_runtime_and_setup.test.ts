import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  RuntimeCapabilityRegistry,
  SetupManager,
  type RuntimeDimensions,
} from '@shellgpt/agents';
import { PermissionEngine } from '@shellgpt/permissions';
import { ShellGPTOrchestrator } from '@shellgpt/core';
import { applyWizardConfiguration } from '../../apps/cli/src/setup-wizard.ts';
import { runCli } from '../../apps/cli/src/index.ts';

function baseDims(overrides: Partial<RuntimeDimensions> = {}): RuntimeDimensions {
  return {
    binaryDiscovered: true,
    binaryExecutable: true,
    versionDetected: '1.5.23',
    versionSupported: true,
    protocolCompatible: true,
    configurationAvailable: true,
    authenticationConfirmed: true,
    sandboxCompatible: true,
    networkAvailable: true,
    sessionCreationVerified: false,
    liveInferenceVerified: false,
    toolInvocationVerified: false,
    delegationVerified: false,
    ...overrides,
  };
}

describe('V5 RuntimeCapabilityRegistry & SetupManager', () => {
  it('classifies all 11 granular readiness states accurately and never marks binary-only runtimes LIVE_VERIFIED', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-rt-reg-'));
    try {
      const perms = new PermissionEngine(tmpDir, 'workspace-write');
      const reg = new RuntimeCapabilityRegistry(tmpDir, perms);

      const okInsp = {
        discovered: true,
        executable: true,
        symlinkPresent: false,
        brokenSymlink: false,
        binaryPath: '/usr/bin/fake',
      };

      assert.equal(reg.classifyState({ enabled: false, inspection: okInsp, dimensions: baseDims() }), 'DISABLED');
      assert.equal(
        reg.classifyState({
          enabled: true,
          inspection: { ...okInsp, brokenSymlink: true, executable: false },
          dimensions: baseDims({ binaryExecutable: false }),
        }),
        'BROKEN_INSTALLATION',
      );
      assert.equal(
        reg.classifyState({
          enabled: true,
          inspection: { discovered: false, executable: false, symlinkPresent: false, brokenSymlink: false },
          dimensions: baseDims({ binaryDiscovered: false, binaryExecutable: false }),
        }),
        'NOT_INSTALLED',
      );
      assert.equal(
        reg.classifyState({ enabled: true, inspection: okInsp, dimensions: baseDims({ binaryExecutable: false }) }),
        'BROKEN_INSTALLATION',
      );
      assert.equal(
        reg.classifyState({ enabled: true, inspection: okInsp, dimensions: baseDims({ versionSupported: false }) }),
        'VERSION_UNSUPPORTED',
      );
      assert.equal(
        reg.classifyState({ enabled: true, inspection: okInsp, dimensions: baseDims({ protocolCompatible: false }) }),
        'DEGRADED',
      );
      assert.equal(
        reg.classifyState({ enabled: true, inspection: okInsp, dimensions: baseDims({ configurationAvailable: false }) }),
        'CONFIG_REQUIRED',
      );
      assert.equal(
        reg.classifyState({ enabled: true, inspection: okInsp, dimensions: baseDims({ authenticationConfirmed: false }) }),
        'AUTH_REQUIRED',
      );
      assert.equal(
        reg.classifyState({ enabled: true, inspection: okInsp, dimensions: baseDims({ sandboxCompatible: false }) }),
        'SANDBOX_UNSUPPORTED',
      );
      assert.equal(
        reg.classifyState({ enabled: true, inspection: okInsp, dimensions: baseDims({ networkAvailable: false }) }),
        'NETWORK_BLOCKED',
      );
      assert.equal(
        reg.classifyState({ enabled: true, inspection: okInsp, dimensions: baseDims(), degraded: true }),
        'DEGRADED',
      );
      assert.equal(
        reg.classifyState({ enabled: true, inspection: okInsp, dimensions: baseDims() }),
        'READY_UNVERIFIED',
      );
      assert.equal(
        reg.classifyState({
          enabled: true,
          inspection: okInsp,
          dimensions: baseDims({ sessionCreationVerified: true, liveInferenceVerified: true }),
        }),
        'LIVE_VERIFIED',
      );

      // Register probe against a real executable Node script and verify READY_UNVERIFIED -> LIVE_VERIFIED only after evidence
      const fakeBin = path.join(tmpDir, 'fake-agent');
      fs.writeFileSync(fakeBin, '#!/usr/bin/env node\nconsole.log("2.0.0");\n', { mode: 0o755 });
      reg.registerProbe({
        runtimeId: 'hermes',
        displayName: 'Hermes Test',
        enabled: true,
        binaryHint: fakeBin,
        minVersion: '1.0.0',
        requiresNetwork: false,
        probe: async () => ({
          installed: true,
          authenticated: true,
          version: '2.0.0',
          binaryPath: fakeBin,
          protocolCompatible: true,
          configurationAvailable: true,
          sandboxCompatible: true,
          availableModels: ['hermes-test'],
          capabilities: ['acp'],
          diagnostic: 'Ready',
        }),
      });

      const beforeRec = await reg.checkRuntime('hermes', { refresh: true, probeNetwork: false });
      assert.equal(beforeRec?.state, 'READY_UNVERIFIED');

      reg.recordLiveVerification({
        runtimeId: 'hermes',
        binaryPath: fakeBin,
        version: '2.0.0',
        verifiedAt: new Date().toISOString(),
        sessionId: 'sess_1',
        sessionCreationVerified: true,
        liveInferenceVerified: true,
        toolInvocationVerified: true,
        delegationVerified: false,
        detail: 'Live test passed',
      });
      const afterRec = await reg.checkRuntime('hermes', { refresh: true, probeNetwork: false });
      assert.equal(afterRec?.state, 'LIVE_VERIFIED');
      assert.equal(afterRec?.dimensions.toolInvocationVerified, true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('SetupManager generates dry-run plans, refuses execution without approval, and wizard saves safe config', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-setup-test-'));
    try {
      const perms = new PermissionEngine(tmpDir, 'ask');
      const mgr = new SetupManager(tmpDir, perms);

      const env = await mgr.detectEnvironment({ probeNetwork: false });
      assert.ok(['linux', 'macos', 'windows', 'other'].includes(env.os));
      assert.equal(env.dependencies.node22Plus, true);
      assert.equal(env.writableDirs.workspace, true);

      const dryPlan = await mgr.executeSetup('codex', { dryRun: true, probeNetwork: false });
      assert.equal(dryPlan.status, 'planned');
      assert.equal(dryPlan.executed, false);
      assert.ok(dryPlan.plan.hostSideInstructions.length >= 2);
      assert.ok(dryPlan.plan.officialSourceUrl.includes('openai.com'));

      // In read-only permission mode, setup blocks installation
      perms.setMode('read-only');
      const blocked = await mgr.executeSetup('codex', { dryRun: false, approved: true, probeNetwork: false });
      assert.equal(blocked.status, 'blocked');
      assert.equal(blocked.executed, false);

      // Interactive wizard configuration persistence without exposing secret in config.yaml
      const orch = new ShellGPTOrchestrator(tmpDir);
      applyWizardConfiguration(orch, {
        defaultWorkspace: tmpDir,
        preferredBrain: 'custom',
        providerId: 'asemprotic',
        providerBaseUrl: 'https://asem.example.com/v1',
        providerFormat: 'openai',
        providerModel: 'asem-model-1',
        secretEnvName: 'ASEMPROTIC_API_KEY',
        secretValue: 'asem-secret-test-999',
        enableAutomaticFallback: true,
        allowBillableFallback: false,
        enableMcpDiscovery: true,
        enableReaMcp: false,
        permissionMode: 'workspace-write',
        theme: 'accessible',
        enableHermes: false,
        enableClaude: false,
      });
      const cfgRaw = fs.readFileSync(path.join(tmpDir, '.shellgpt', 'config.yaml'), 'utf8');
      assert.ok(!cfgRaw.includes('asem-secret-test-999'));
      assert.equal(orch.configManager.secrets.getSecret('ASEMPROTIC_API_KEY'), 'asem-secret-test-999');
      assert.equal(orch.configManager.get().general.theme, 'accessible');
      await orch.shutdown();

      // CLI runtime check & setup --dry-run JSON
      const rtCheck = await runCli(['runtime', 'check', 'antigravity', '--json'], { workspaceDir: tmpDir });
      assert.equal(rtCheck.exitCode, 0);
      const parsedRt = JSON.parse(rtCheck.stdout);
      assert.equal(parsedRt.runtimeId, 'antigravity');
      assert.ok('binaryDiscovered' in parsedRt.dimensions);

      const setupDry = await runCli(['setup', 'rea', '--dry-run', '--json'], { workspaceDir: tmpDir });
      assert.equal(setupDry.exitCode, 0);
      const parsedSetup = JSON.parse(setupDry.stdout);
      assert.equal(parsedSetup.dryRun, true);
      assert.equal(parsedSetup.target, 'rea');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
