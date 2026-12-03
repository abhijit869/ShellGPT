import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ShellGPTOrchestrator } from '../../packages/core/src/index.ts';

test('Live Acceptance: REA MCP server discovery & tool catalog verification', async (t) => {
  if (process.env.SHELLGPT_LIVE_TESTS !== '1') {
    t.skip('Live tests require SHELLGPT_LIVE_TESTS=1 with installed REA (rea-agents) binary.');
    return;
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sgpt-live-rea-'));
  const orch = new ShellGPTOrchestrator(dir, path.join(dir, 'config.yaml'));
  try {
    const cap = await orch.runtimeRegistry.checkRuntime('rea');
    assert.ok(cap && cap.dimensions.binaryDiscovered, `REA not installed: ${cap?.diagnostic ?? 'missing'}`);
    const doctor = await orch.rea.runDoctor();
    assert.equal(doctor.mcpHealthy, true, `REA MCP doctor failed: ${doctor.diagnostic}`);
    assert.ok(doctor.observedTools > 0, 'Expected real REA MCP tools discovered');
  } finally {
    await orch.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
