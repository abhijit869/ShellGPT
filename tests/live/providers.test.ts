import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ShellGPTOrchestrator } from '../../packages/core/src/index.ts';

test('Live Acceptance: Configured cloud/local provider gateway verification', async (t) => {
  if (process.env.SHELLGPT_LIVE_TESTS !== '1') {
    t.skip('Live tests require SHELLGPT_LIVE_TESTS=1 with configured provider keys or local endpoints.');
    return;
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sgpt-live-prov-'));
  const orch = new ShellGPTOrchestrator(dir, path.join(dir, 'config.yaml'));
  try {
    const catalog = await orch.providers.registry.listModels({ refresh: true });
    assert.ok(catalog.length > 0, 'No configured cloud or local LLM models reachable in live environment.');

    const hit = await orch.providers.findHealthyCustomProvider(orch.configManager.get().routing.providerPriority)
      || await orch.providers.findHealthyLocalProvider();
    assert.ok(hit, 'No healthy custom or local provider available for live inference test.');

    const res = await hit.provider.generate({
      model: hit.model,
      messages: [{ role: 'user', content: 'Respond with one word: pong' }],
      maxTokens: 32,
    });
    assert.ok(res.text.trim().length > 0);
  } finally {
    await orch.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
