import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as http from 'node:http';
import { ShellGPTOrchestrator, runLiveAcceptance } from '../../packages/core/src/index.ts';
import { runCli } from '../../apps/cli/src/index.ts';

describe('V7 P1/P2 Host Activation Report & Live Verification Separation', () => {
  it('generates cross-platform host activation report with explicit remediation and blocker tracking', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-v7-host-'));
    try {
      const cliOut = await runCli(['setup', '--report', '--json'], { workspaceDir: dir });
      assert.equal(cliOut.exitCode, 0);
      const report = JSON.parse(cliOut.stdout) as {
        environment: { os: string; environmentKind: string };
        runtimes: Array<{
          runtimeId: string;
          state: string;
          readyForLive: boolean;
          requiresManualAuth: boolean;
          actions: string[];
        }>;
      };
      assert.ok(report.environment.os.length > 0);
      assert.ok(report.runtimes.some((r) => r.runtimeId === 'antigravity'));
      assert.ok(report.runtimes.some((r) => r.runtimeId === 'codex'));
      assert.ok(report.runtimes.some((r) => r.runtimeId === 'hermes'));
      assert.ok(report.runtimes.some((r) => r.runtimeId === 'rea'));
      const blocked = report.runtimes.filter((r) => !r.readyForLive && r.runtimeId !== 'claude');
      assert.ok(blocked.every((r) => r.actions.length >= 1 || r.requiresManualAuth));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('separates fixture verification, runtime readiness, and live inference in runLiveAcceptance', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-v7-live-sep-'));
    const srv = http.createServer((req, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'gpt-live-sep' }] }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: 'PONG' } }], usage: { prompt_tokens: 4, completion_tokens: 1 } }));
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    const port = (srv.address() as { port: number }).port;
    try {
      const orch = new ShellGPTOrchestrator(dir);
      orch.configManager.secrets.setSecret('SEP_KEY', 'sk-live-sep-test-secret');
      orch.configManager.update((cfg) => {
        cfg.providers.openai = {
          ...cfg.providers.openai,
          enabled: true,
          baseUrl: `http://127.0.0.1:${port}/v1`,
          defaultModel: 'gpt-live-sep',
          apiKeyEnv: 'SEP_KEY',
        };
      });
      const res = await runLiveAcceptance(orch, {
        runtimes: ['codex', 'hermes'],
        providers: ['openai'],
        approved: true,
      });
      const codexItem = res.results.find((r) => r.target === 'codex');
      assert.equal(codexItem?.status, 'BLOCKED');
      assert.equal(codexItem?.capabilityBreakdown?.runtimeReady, false);
      assert.equal(codexItem?.capabilityBreakdown?.liveInferenceVerified, false);
      const provItem = res.results.find((r) => r.target === 'openai');
      assert.equal(provItem?.status, 'PASS');
      assert.equal(res.summary.passed, 1);
      assert.equal(res.summary.blocked, 2);
      await orch.shutdown();
    } finally {
      srv.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
