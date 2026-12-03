import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ShellGPTOrchestrator } from '../../packages/core/src/index.ts';

test('Live Acceptance: Hermes Agent ACP live initialization & prompt execution', async (t) => {
  if (process.env.SHELLGPT_LIVE_TESTS !== '1') {
    t.skip('Live tests require SHELLGPT_LIVE_TESTS=1 with authenticated external runtimes.');
    return;
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sgpt-live-hermes-'));
  const orch = new ShellGPTOrchestrator(dir, path.join(dir, 'config.yaml'));
  try {
    const cap = await orch.runtimeRegistry.checkRuntime('hermes', { probeNetwork: true });
    assert.ok(cap, 'Hermes runtime missing from registry');
    assert.equal(cap.state, 'LIVE_VERIFIED', `Hermes runtime blocked/not live: ${cap.state} — ${cap.diagnostic}`);

    const res = await orch.hermes.executeTask({
      taskId: 'live_hermes_smoke',
      sessionId: orch.getActiveSession().id,
      prompt: 'Reply concisely confirming ACP session health without modifying workspace files.',
      readOnly: true,
    });
    assert.equal(res.status, 'completed', `Hermes ACP task failed: ${res.diagnostic}`);
    assert.ok(res.responseText.trim().length > 0);
  } finally {
    await orch.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
