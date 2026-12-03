import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ShellGPTOrchestrator } from '../../packages/core/src/index.ts';

test('Live Acceptance: Google Antigravity real runtime verification & temporary workspace coding', async (t) => {
  if (process.env.SHELLGPT_LIVE_TESTS !== '1') {
    t.skip('Live tests require SHELLGPT_LIVE_TESTS=1 with authenticated external runtimes.');
    return;
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sgpt-live-agy-'));
  const orch = new ShellGPTOrchestrator(dir, path.join(dir, 'config.yaml'));
  try {
    const cap = await orch.runtimeRegistry.checkRuntime('antigravity', { probeNetwork: true });
    assert.ok(cap, 'Antigravity runtime missing from registry');
    assert.equal(cap.state, 'LIVE_VERIFIED', `Antigravity runtime blocked/not live: ${cap.state} — ${cap.diagnostic}`);

    orch.permissions.setMode('workspace-write');
    const res = await orch.antigravity.executeTask({
      taskId: 'live_agy_smoke',
      prompt: 'Create a file named hello.ts exporting `export const greeting = "hello antigravity";` and explain briefly.',
      readOnly: false,
    });
    assert.equal(res.status, 'completed', `Antigravity task failed: ${res.diagnostic}`);
    assert.ok(res.responseText.trim().length > 0);
    assert.ok(fs.existsSync(path.join(dir, 'hello.ts')), 'Expected hello.ts created in live workspace');
  } finally {
    await orch.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
