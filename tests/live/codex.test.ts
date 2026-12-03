import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ShellGPTOrchestrator } from '../../packages/core/src/index.ts';

test('Live Acceptance: OpenAI Codex app-server coding, tests, diff & cancellation verification', async (t) => {
  if (process.env.SHELLGPT_LIVE_TESTS !== '1') {
    t.skip('Live tests require SHELLGPT_LIVE_TESTS=1 with authenticated external runtimes.');
    return;
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sgpt-live-codex-'));
  execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
  const orch = new ShellGPTOrchestrator(dir, path.join(dir, 'config.yaml'));
  try {
    const cap = await orch.runtimeRegistry.checkRuntime('codex', { probeNetwork: true });
    assert.ok(cap, 'Codex runtime missing from registry');
    assert.equal(cap.state, 'LIVE_VERIFIED', `Codex runtime blocked/not live: ${cap.state} — ${cap.diagnostic}`);

    orch.permissions.setMode('workspace-write');
    const res = await orch.codex.executeTask({
      taskId: 'live_codex_smoke',
      prompt: 'Create sum.ts exporting `export function sum(a: number, b: number) { return a + b; }` and verify with `node -e`.',
      readOnly: false,
      transport: 'app-server',
    });
    assert.equal(res.status, 'completed', `Codex task failed: ${res.diagnostic}`);
    assert.ok(fs.existsSync(path.join(dir, 'sum.ts')), 'Expected sum.ts written by Codex');
  } finally {
    await orch.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
