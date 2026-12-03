import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import {
  ModelRouter,
  classifyPromptTaskType,
  type ModelCandidate,
} from '../../packages/router/src/index.ts';
import { PermissionEngine } from '../../packages/permissions/src/index.ts';
import { CodingToolkit, RepoIndex } from '../../packages/tools/src/index.ts';
import { MemoryManager } from '../../packages/memory/src/index.ts';
import { CanonicalContextEngine, ShellGPTOrchestrator } from '../../packages/core/src/index.ts';
import { runCli } from '../../apps/cli/src/index.ts';

function makeCandidate(overrides: Partial<ModelCandidate>): ModelCandidate {
  return {
    providerId: 'openai',
    model: 'gpt-4o',
    enabled: true,
    healthy: true,
    authenticated: true,
    authorized: true,
    revoked: false,
    expired: false,
    budgetExhausted: false,
    dataSharingAllowed: true,
    allowedDataClassifications: ['public', 'internal', 'confidential'],
    enforcesExecutionRestrictions: true,
    local: false,
    priority: 1,
    capabilities: ['chat', 'tools', 'streaming'],
    taskTypes: [],
    contextTokens: 128000,
    costPerMillion: 5,
    costMeasurement: 'configured',
    latencyMs: 300,
    latencyMeasurement: 'measured',
    healthScore: 100,
    ...overrides,
  };
}

describe('V6 Adaptive Router, Data Boundaries, RepoIndex & Context Engine', () => {
  it('classifies all 10 task specializations and enforces data-classification boundaries', () => {
    assert.equal(classifyPromptTaskType('Design the system architecture diagram'), 'architecture');
    assert.equal(classifyPromptTaskType('Plan milestones for release'), 'planning');
    assert.equal(classifyPromptTaskType('Debug this crash stack trace'), 'debugging');
    assert.equal(classifyPromptTaskType('Write unit test coverage specs'), 'testing');
    assert.equal(classifyPromptTaskType('Audit and review the PR security diff'), 'review');
    assert.equal(classifyPromptTaskType('Update README documentation guide'), 'documentation');
    assert.equal(classifyPromptTaskType('Summarize this design doc tl;dr'), 'summarization');
    assert.equal(classifyPromptTaskType('Classify and triage issue labels'), 'classification');
    assert.equal(classifyPromptTaskType('Implement the billing parser patch'), 'coding');
    assert.equal(classifyPromptTaskType('Hello there'), 'chat');

    const router = new ModelRouter();
    const cloudRestrictedDisallowed = makeCandidate({
      providerId: 'cloud-public',
      model: 'm1',
      local: false,
      allowedDataClassifications: ['public'],
    });
    const localModel = makeCandidate({
      providerId: 'ollama',
      model: 'qwen2.5-coder',
      local: true,
      allowedDataClassifications: ['public', 'internal', 'confidential', 'restricted'],
    });

    const confRes = router.select([cloudRestrictedDisallowed, localModel], {
      dataClassification: 'confidential',
      strategy: 'priority',
    });
    assert.equal(confRes.selected?.providerId, 'ollama');
    assert.equal(confRes.rejected[0]?.stage, 'security');

    const restRes = router.select(
      [makeCandidate({ providerId: 'openai', model: 'm2', local: false }), localModel],
      { dataClassification: 'restricted' },
    );
    assert.equal(restRes.selected?.providerId, 'ollama');
  });

  it('requires minimum samples before adaptive steering, supports max-quality, and persists outcomes in SQLite', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-v6-router-'));
    try {
      const router = new ModelRouter();
      const candA = makeCandidate({
        providerId: 'p1',
        model: 'model-a',
        priority: 1,
        capabilities: ['chat', 'tools'],
        costPerMillion: 1,
      });
      const candB = makeCandidate({
        providerId: 'p2',
        model: 'model-b',
        priority: 5,
        capabilities: ['chat', 'tools', 'reasoning', 'structured-output'],
        contextTokens: 200000,
        costPerMillion: 25,
      });

      // max-quality prefers richer capabilities + context despite higher cost
      const mq = router.select([candA, candB], { strategy: 'max-quality' });
      assert.equal(mq.selected?.model, 'model-b');

      // Below minAdaptiveSamples (3), adaptive falls back to priority without noise steering
      router.recordOutcome({
        providerId: 'p1',
        model: 'model-a',
        taskType: 'debugging',
        success: false,
        verified: false,
        latencyMs: 500,
      });
      router.recordOutcome({
        providerId: 'p2',
        model: 'model-b',
        taskType: 'debugging',
        success: true,
        verified: true,
        latencyMs: 250,
      });
      const preThreshold = router.select([candA, candB], {
        strategy: 'adaptive',
        taskType: 'debugging',
      });
      assert.equal(preThreshold.selected?.model, 'model-a');

      // Reaching threshold >= 3 verified outcomes flips adaptive choice to model-b
      for (let i = 0; i < 3; i++) {
        router.recordOutcome({
          providerId: 'p1',
          model: 'model-a',
          taskType: 'debugging',
          success: false,
          verified: false,
          latencyMs: 800,
        });
        router.recordOutcome({
          providerId: 'p2',
          model: 'model-b',
          taskType: 'debugging',
          success: true,
          verified: true,
          latencyMs: 200,
        });
      }
      const postThreshold = router.select([candA, candB], {
        strategy: 'adaptive',
        taskType: 'debugging',
      });
      assert.equal(postThreshold.selected?.model, 'model-b');

      // SQLite persistence across orchestrator restarts
      const orch1 = new ShellGPTOrchestrator(dir);
      orch1.recordVerifiedRoutingOutcome({
        providerId: 'p2',
        model: 'model-b',
        taskType: 'coding',
        strategy: 'adaptive',
        success: true,
        verified: true,
        verificationSource: 'unit-test',
        latencyMs: 140,
      });
      await orch1.shutdown();

      const orch2 = new ShellGPTOrchestrator(dir);
      const stats = orch2.memory.getRoutingStats();
      assert.equal(stats.length, 1);
      assert.equal(stats[0].verifiedCount, 1);
      assert.ok(orch2.providers.getRoutingStats().some((s) => s.providerId === 'p2' && s.verifiedCount === 1));

      const resetRes = orch2.resetRoutingLearning();
      assert.equal(resetRes.removedRows, 1);
      assert.equal(orch2.memory.getRoutingStats().length, 0);
      await orch2.shutdown();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('builds incremental RepoIndex excluding secrets/symlinks and integrates into CanonicalContextEngine', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-v6-index-'));
    try {
      fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'src', 'billing.ts'),
        `import { z } from 'zod';\nexport class InvoiceCalculator {\n  calculateTax(amount: number) { return amount * 0.1; }\n}\n`,
      );
      fs.writeFileSync(
        path.join(dir, 'src', 'helper.ts'),
        `export function formatCurrency(n: number) { return '$' + n.toFixed(2); }\n`,
      );
      fs.writeFileSync(path.join(dir, '.env'), 'SECRET_TOKEN=super-secret-value\n');
      fs.writeFileSync(path.join(dir, 'private.key'), '-----BEGIN PRIVATE KEY-----\n');
      fs.symlinkSync('/etc/passwd', path.join(dir, 'src', 'passwd-link.ts'));

      const permissions = new PermissionEngine(dir, 'workspace-write');
      const memory = new MemoryManager(dir);
      const toolkit = new CodingToolkit(dir, permissions, memory);
      const index = new RepoIndex(dir, permissions);

      const firstBuild = index.build();
      assert.equal(firstBuild.fileCount, 2);
      assert.equal(firstBuild.indexedCount, 2);
      assert.ok(!JSON.stringify(index.load()).includes('super-secret-value'));
      assert.ok(!JSON.stringify(index.load()).includes('.env'));
      assert.ok(!JSON.stringify(index.load()).includes('private.key'));
      assert.ok(!JSON.stringify(index.load()).includes('passwd-link'));

      // Unchanged rebuild reuses files incrementally
      const reuseBuild = index.build();
      assert.equal(reuseBuild.reusedCount, 2);
      assert.equal(reuseBuild.indexedCount, 0);

      // Update one file & delete one
      fs.writeFileSync(
        path.join(dir, 'src', 'billing.ts'),
        `import { z } from 'zod';\nexport class InvoiceCalculator {\n  reconcileLedger() { return true; }\n}\n`,
      );
      fs.unlinkSync(path.join(dir, 'src', 'helper.ts'));
      const deltaBuild = index.build();
      assert.equal(deltaBuild.fileCount, 1);
      assert.equal(deltaBuild.indexedCount, 1);
      assert.equal(deltaBuild.removedCount, 1);

      const hits = index.search('reconcileLedger InvoiceCalculator');
      assert.equal(hits[0]?.path, 'src/billing.ts');
      assert.ok(hits[0]?.matchedSymbols.includes('InvoiceCalculator'));

      const sess = memory.createSession({ title: 'Index test' });
      const ctxEngine = new CanonicalContextEngine({
        workspaceDir: dir,
        memory,
        permissions,
        toolkit,
        repoIndex: index,
      });
      const env = ctxEngine.buildEnvelope({
        sessionId: sess.id,
        objective: 'Check InvoiceCalculator reconcileLedger method',
        maxContextTokens: 400,
      });
      assert.ok(env.repoIndexHits.some((h) => h.path === 'src/billing.ts'));
      assert.equal(env.permissionRestrictions.mode, 'workspace-write');
      const msgs = ctxEngine.toConversationHistory(sess.id, env);
      assert.ok(msgs[0].content.includes('Permission & Security Constraints'));

      // Verify CLI commands for index work end-to-end
      const statusBefore = await runCli(['index', 'status', '--json'], { workspaceDir: dir });
      assert.equal(statusBefore.exitCode, 0);
      assert.equal(JSON.parse(statusBefore.stdout).fileCount, 1);

      const searchOut = await runCli(['index', 'search', 'InvoiceCalculator', '--json'], {
        workspaceDir: dir,
      });
      assert.equal(searchOut.exitCode, 0);
      assert.equal(JSON.parse(searchOut.stdout)[0].path, 'src/billing.ts');

      const clearOut = await runCli(['index', 'clear', '--json'], { workspaceDir: dir });
      assert.equal(clearOut.exitCode, 0);
      assert.equal(JSON.parse(clearOut.stdout).cleared, true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
