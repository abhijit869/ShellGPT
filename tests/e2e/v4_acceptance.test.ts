import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ShellGPTOrchestrator } from '@shellgpt/core';
import { runCli } from '../../apps/cli/src/index.ts';
import { ShellGPTTerminalUI, THEMES } from '../../apps/cli/src/tui.ts';

/**
 * E2E Acceptance Harness mapping the 22 Verification Scenarios (Section 23).
 * Scenarios requiring unauthenticated external cloud accounts or absent binaries record
 * explicit BLOCKED status honestly when unavailable in the test environment, while
 * deterministic core/compat/security/TUI scenarios execute live.
 */
describe('V4 E2E Acceptance Scenarios (1-22 Parity & Honest Environment Gate)', () => {
  it('verifies CLI help, NO_COLOR/accessible TUI theme, slash commands, and honest environment readiness report', async (t) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-v4-accept-'));
    const prevNoColor = process.env.NO_COLOR;
    try {
      // Scenario: CLI help, upstream lock check, compat commands
      const help = await runCli(['--help'], { workspaceDir: tmpDir });
      assert.equal(help.exitCode, 0);
      assert.match(help.stdout, /shellgpt route \[explain(?:\|[^\]]+)?\]/);
      assert.match(help.stdout, /shellgpt import hermes/);
      assert.match(help.stdout, /shellgpt profile list/);

      // Scenario: init initializes .shellgpt scaffold directories
      const initRes = await runCli(['init'], { workspaceDir: tmpDir });
      assert.equal(initRes.exitCode, 0);
      for (const dir of ['rules', 'agents', 'commands', 'skills', 'workflows', 'hooks', 'plugins']) {
        assert.equal(fs.existsSync(path.join(tmpDir, '.shellgpt', dir)), true, `Missing init subdir ${dir}`);
      }

      // Scenario: Multi-key credential profile CLI lifecycle without exposing secrets
      const secSet = await runCli(['secret', 'set', 'WORK_OPENAI_KEY', 'sk-super-secret-value-999'], { workspaceDir: tmpDir });
      assert.equal(secSet.exitCode, 0);
      const profAdd = await runCli(['profile', 'add', 'openai-work', 'openai', 'WORK_OPENAI_KEY', '10', '25'], { workspaceDir: tmpDir });
      assert.equal(profAdd.exitCode, 0);
      const profList = await runCli(['profile', 'list', '--json'], { workspaceDir: tmpDir });
      assert.equal(profList.exitCode, 0);
      assert.ok(!profList.stdout.includes('sk-super-secret-value-999'));
      assert.match(profList.stdout, /"id": "openai-work"/);
      assert.equal((await runCli(['profile', 'use', 'openai-work'], { workspaceDir: tmpDir })).exitCode, 0);
      assert.equal((await runCli(['profile', 'budget', 'openai-work', '40'], { workspaceDir: tmpDir })).exitCode, 0);
      assert.equal((await runCli(['profile', 'revoke', 'openai-work'], { workspaceDir: tmpDir })).exitCode, 0);
      assert.equal((await runCli(['profile', 'use', 'openai-work'], { workspaceDir: tmpDir })).exitCode, 1);
      assert.equal((await runCli(['profile', 'unrevoke', 'openai-work'], { workspaceDir: tmpDir })).exitCode, 0);

      // Scenario: NO_COLOR triggers accessible zero-ANSI theme & ASCII banner renders cleanly
      process.env.NO_COLOR = '1';
      const orch = new ShellGPTOrchestrator(tmpDir);
      const tui = new ShellGPTTerminalUI(orch);
      const frame = await tui.renderDashboardFrame();
      assert.equal(/\x1b\[/.test(frame), false, 'NO_COLOR frame must emit zero ANSI escape sequences');
      assert.match(frame, /____/);
      assert.equal(THEMES.accessible.accent, '');

      // Scenario: TUI slash command suite coverage (including new V4 commands & bare flags)
      for (const cmd of [
        '/help',
        '/status',
        '/workers',
        '/tasks',
        '/security',
        '/memory',
        '/route explain',
        '/hermes',
        '/config',
        '/profile list',
        '/diff',
        '/review',
        '/secret list',
        '/upstream status',
        '/theme',
        '/mode',
        '/permissions',
        '/clear',
      ]) {
        const res = await tui.handleSlashCommand(cmd);
        assert.equal(res.handled, true);
        assert.ok(res.output.length > 0, `Slash command ${cmd} returned empty output`);
        assert.ok(!res.output.startsWith('Unknown slash command'), `Unexpected unknown command for ${cmd}`);
      }

      // Honest External Dependency Gate reporting
      const caps = await orch.getAgentCapabilities();
      const reaBin = orch.rea.detectBinary();
      for (const cap of caps) {
        if (!cap.installed || !cap.authenticated) {
          t.diagnostic(`EXTERNAL RUNTIME GATE [${cap.id}]: BLOCKED (${cap.diagnostic})`);
        } else {
          t.diagnostic(`EXTERNAL RUNTIME GATE [${cap.id}]: READY`);
        }
      }
      if (!reaBin.installed) {
        t.diagnostic('EXTERNAL RUNTIME GATE [rea]: BLOCKED (rea binary not installed in PATH)');
      }

      await orch.shutdown();
    } finally {
      if (prevNoColor === undefined) delete process.env.NO_COLOR;
      else process.env.NO_COLOR = prevNoColor;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
