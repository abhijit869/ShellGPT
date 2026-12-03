import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ShellGPTOrchestrator } from '../../packages/core/src/index.ts';

test('Live Acceptance: Cross-runtime bidirectional delegation verification', async (t) => {
  if (process.env.SHELLGPT_LIVE_TESTS !== '1') {
    t.skip('Live tests require SHELLGPT_LIVE_TESTS=1 with at least two live runtimes.');
    return;
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sgpt-live-del-'));
  const orch = new ShellGPTOrchestrator(dir, path.join(dir, 'config.yaml'));
  try {
    const report = await orch.runtimeRegistry.discover({ refresh: true, probeNetwork: true });
    const ready = Object.entries(report.runtimes)
      .filter(([id, r]) => (id === 'antigravity' || id === 'codex' || id === 'hermes') && r.state === 'LIVE_VERIFIED')
      .map(([id]) => id);
    assert.ok(ready.length >= 2, `Need >=2 LIVE_VERIFIED external runtimes for live delegation; found [${ready.join(', ')}]`);

    const env = orch.instructions.createDelegationEnvelope({
      parentSessionId: orch.getActiveSession().id,
      requestedBy: ready[0],
      assignedTo: ready[1] as 'antigravity' | 'codex' | 'hermes',
      role: 'Code Reviewer',
      objective: 'Summarize files present in the workspace in read-only mode.',
      scope: '.',
      allowedPaths: ['.'],
      permissions: 'read-only',
      readOnly: true,
      depth: 1,
    });
    const out = await orch.executeDelegatedEnvelope(env);
    assert.equal(out.status, 'completed', `Live cross-runtime delegation failed: ${out.error || out.summary}`);
  } finally {
    await orch.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
