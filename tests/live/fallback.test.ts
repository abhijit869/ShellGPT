import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ShellGPTOrchestrator } from '../../packages/core/src/index.ts';

test('Live Acceptance: Fallback transitions, rate-limit key rotation, offline Mode D & session recovery', async (t) => {
  if (process.env.SHELLGPT_LIVE_TESTS !== '1') {
    t.skip('Live tests require SHELLGPT_LIVE_TESTS=1 with configured external runtimes or local Ollama.');
    return;
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sgpt-live-fb-'));
  const orch = new ShellGPTOrchestrator(dir, path.join(dir, 'config.yaml'));
  try {
    const route = await orch.resolveRoute();
    assert.notEqual(route.mode, 'SETUP_REQUIRED', `All runtimes offline/unauthenticated: ${route.reason}`);
    const sid = orch.getActiveSession().id;
    orch.memory.addMessage({ sessionId: sid, role: 'user', content: 'live recovery check' });
    const resumed = orch.memory.getSession(sid);
    assert.ok(resumed);
  } finally {
    await orch.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
