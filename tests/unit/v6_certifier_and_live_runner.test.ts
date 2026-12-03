import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as http from 'node:http';
import {
  RuntimeCapabilityRegistry,
  SetupManager,
  type RuntimeDimensions,
} from '../../packages/agents/src/index.ts';
import { PermissionEngine } from '../../packages/permissions/src/index.ts';
import { ShellGPTOrchestrator, runLiveAcceptance } from '../../packages/core/src/index.ts';
import { runCli } from '../../apps/cli/src/index.ts';

function fullDims(overrides: Partial<RuntimeDimensions> = {}): RuntimeDimensions {
  return {
    binaryDiscovered: true,
    binaryExecutable: true,
    versionDetected: '2.0.0',
    versionSupported: true,
    protocolCompatible: true,
    configurationAvailable: true,
    authenticationConfirmed: true,
    sandboxCompatible: true,
    networkAvailable: true,
    sessionCreationVerified: false,
    liveInferenceVerified: false,
    streamingVerified: false,
    toolInvocationVerified: false,
    permissionEnforcementVerified: false,
    cancellationVerified: false,
    delegationVerified: false,
    sessionContinuationVerified: false,
    ...overrides,
  };
}

test('V6 RuntimeCapabilityRegistry separates FIXTURE_VERIFIED, UNSUPPORTED, and LIVE_VERIFIED with full metadata', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sgpt-v6-cert-'));
  try {
    const perms = new PermissionEngine(dir, 'workspace-write');
    const reg = new RuntimeCapabilityRegistry(dir, perms);
    const okInsp = {
      discovered: true,
      executable: true,
      symlinkPresent: false,
      brokenSymlink: false,
      binaryPath: '/usr/bin/mock',
    };

    assert.equal(
      reg.classifyState({ enabled: true, inspection: okInsp, dimensions: fullDims(), unsupported: true }),
      'UNSUPPORTED',
    );
    assert.equal(
      reg.classifyState({
        enabled: true,
        inspection: okInsp,
        dimensions: fullDims({ sessionCreationVerified: true, liveInferenceVerified: true }),
        fixtureOnlyEvidence: true,
      }),
      'FIXTURE_VERIFIED',
    );

    const fakeBin = path.join(dir, 'fake-cli');
    fs.writeFileSync(fakeBin, '#!/usr/bin/env node\nconsole.log("2.1.0");\n', { mode: 0o755 });
    reg.registerProbe({
      runtimeId: 'codex',
      displayName: 'Codex Test',
      enabled: true,
      binaryHint: fakeBin,
      requiresNetwork: false,
      probe: async () => ({
        installed: true,
        authenticated: true,
        version: '2.1.0',
        binaryPath: fakeBin,
        protocolCompatible: true,
        configurationAvailable: true,
        sandboxCompatible: true,
        availableModels: ['gpt-5'],
        capabilities: ['app-server'],
        diagnostic: 'Ready',
      }),
    });

    // Recording fixtureOnly evidence keeps state at FIXTURE_VERIFIED, never LIVE_VERIFIED
    reg.recordLiveVerification({
      runtimeId: 'codex',
      binaryPath: fakeBin,
      version: '2.1.0',
      verifiedAt: new Date().toISOString(),
      protocol: 'app-server',
      fixtureOnly: true,
      sessionCreationVerified: true,
      liveInferenceVerified: true,
      streamingVerified: true,
      toolInvocationVerified: true,
      permissionEnforcementVerified: true,
      cancellationVerified: true,
      delegationVerified: true,
      sessionContinuationVerified: true,
      supportedCapabilities: ['app-server'],
      actualTestResults: [{ check: 'fixture_smoke', status: 'PASS', detail: 'Mock server' }],
      remainingLimitations: ['Host binary not tested'],
      testEnvironment: { platform: process.platform, arch: process.arch, nodeVersion: process.version },
      detail: 'Fixture smoke passed',
    });

    const fixRec = await reg.checkRuntime('codex', { refresh: true, probeNetwork: false });
    assert.equal(fixRec?.state, 'FIXTURE_VERIFIED');
    assert.equal(fixRec?.dimensions.certificationLevel, 'FIXTURE_VERIFIED');

    // Genuine live verification evidence upgrades to LIVE_VERIFIED with all 12+ dimensions
    reg.recordLiveVerification({
      runtimeId: 'codex',
      binaryPath: fakeBin,
      version: '2.1.0',
      verifiedAt: new Date().toISOString(),
      protocol: 'app-server',
      fixtureOnly: false,
      sessionCreationVerified: true,
      liveInferenceVerified: true,
      streamingVerified: true,
      toolInvocationVerified: true,
      permissionEnforcementVerified: true,
      cancellationVerified: true,
      delegationVerified: true,
      sessionContinuationVerified: true,
      supportedCapabilities: ['app-server', 'streaming'],
      actualTestResults: [{ check: 'live_inference', status: 'PASS', detail: 'Real reply' }],
      remainingLimitations: [],
      testEnvironment: { platform: process.platform, arch: process.arch, nodeVersion: process.version },
      detail: 'Live verified',
    });

    const liveRec = await reg.checkRuntime('codex', { refresh: true, probeNetwork: false });
    assert.equal(liveRec?.state, 'LIVE_VERIFIED');
    assert.equal(liveRec?.dimensions.streamingVerified, true);
    assert.equal(liveRec?.dimensions.cancellationVerified, true);
    assert.equal(liveRec?.verificationEvidence?.protocol, 'app-server');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('V6 SetupManager.repairRuntime and CLI runtime repair enforce explicit --yes consent', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sgpt-v6-repair-'));
  try {
    const perms = new PermissionEngine(dir, 'workspace-write');
    const setup = new SetupManager(dir, perms);

    const dry = await setup.repairRuntime('hermes', {
      dryRun: true,
      probeNetwork: false,
      checkResult: {
        state: 'NOT_INSTALLED',
        diagnostic: 'hermes missing',
        remediation: ['Install hermes-agent'],
      },
    });
    assert.equal(dry.status, 'planned');
    assert.equal(dry.executed, false);

    const authPlan = await setup.repairRuntime('antigravity', {
      dryRun: false,
      approved: true,
      probeNetwork: false,
      checkResult: {
        state: 'AUTH_REQUIRED',
        diagnostic: 'Login needed',
        remediation: [],
      },
    });
    assert.equal(authPlan.requiresManualAuth, true);
    assert.equal(authPlan.executed, false);
    assert.equal(authPlan.status, 'blocked');

    const cliDry = await runCli(['runtime', 'repair', 'codex', '--dry-run', '--json'], { workspaceDir: dir });
    assert.equal(cliDry.exitCode, 0);
    const parsed = JSON.parse(cliDry.stdout) as { dryRun: boolean; status: string };
    assert.equal(parsed.dryRun, true);
    assert.equal(parsed.status, 'planned');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('V6 shellgpt verify live enforces pre-flight disclosure, --yes approval, redacted export, and honest BLOCKED continuation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sgpt-v6-live-runner-'));
  const server = http.createServer((req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'gpt-live-check' }] }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'cmpl_live_check',
        choices: [{ index: 0, message: { role: 'assistant', content: 'PONG' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 },
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as { port: number }).port;

  try {
    const cfgPath = path.join(dir, 'config.yaml');
    const orch = new ShellGPTOrchestrator(dir, cfgPath);
    orch.configManager.secrets.setSecret('LIVE_CHECK_KEY', 'sk-secret-value-never-leak-9999');
    orch.configManager.update((cfg) => {
      cfg.providers.openai = {
        ...cfg.providers.openai,
        enabled: true,
        baseUrl: `http://127.0.0.1:${port}/v1`,
        defaultModel: 'gpt-live-check',
        apiKeyEnv: 'LIVE_CHECK_KEY',
      };
    });

    // Without --yes -> approval_required cleanly
    const needsAuth = await runCli(
      ['verify', 'live', '--runtime', 'hermes', '--provider', 'openai', '--json'],
      { workspaceDir: dir, customConfigPath: cfgPath },
    );
    assert.equal(needsAuth.exitCode, 1);
    const parsedNeeds = JSON.parse(needsAuth.stdout) as { executed: boolean; status: string };
    assert.equal(parsedNeeds.executed, false);
    assert.equal(parsedNeeds.status, 'approval_required');

    // Dry-run -> pre_flight_only with full disclosure
    const dryRes = await runCli(
      ['verify', 'live', '--runtime', 'codex', '--dry-run', '--json'],
      { workspaceDir: dir, customConfigPath: cfgPath },
    );
    assert.equal(dryRes.exitCode, 0);
    const dryParsed = JSON.parse(dryRes.stdout) as { status: string; disclosure: { externalServices: string[] } };
    assert.equal(dryParsed.status, 'pre_flight_only');
    assert.ok(dryParsed.disclosure.externalServices.includes('runtime:codex'));

    // With --yes -> continues past BLOCKED hermes runtime, verifies local reachable provider, exports redacted report
    const evPath = path.join(dir, 'evidence.json');
    const execRes = await runLiveAcceptance(orch, {
      runtimes: ['hermes'],
      providers: ['openai'],
      approved: true,
      maxCostUsd: 0.5,
      exportPath: evPath,
    });
    assert.equal(execRes.executed, true);
    assert.equal(execRes.results.find((r) => r.target === 'hermes')?.status, 'BLOCKED');
    assert.equal(execRes.results.find((r) => r.target === 'openai')?.status, 'PASS');
    assert.equal(execRes.summary.passed, 1);
    assert.equal(execRes.summary.blocked, 1);
    assert.ok(fs.existsSync(evPath));
    const evRaw = fs.readFileSync(evPath, 'utf8');
    assert.equal(evRaw.includes('sk-secret-value-never-leak-9999'), false);

    await orch.shutdown();
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
