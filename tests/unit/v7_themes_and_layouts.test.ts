import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import {
  THEME_CATALOG,
  DEFAULT_THEME_ID,
  DEFAULT_LAYOUT_MODE,
  detectColorCapability,
  compileThemePalette,
  listAvailableThemes,
  renderThemePreview,
  themeToCssVariables,
} from '../../packages/ui-theme/src/index.ts';
import { ShellGPTOrchestrator } from '../../packages/core/src/index.ts';
import { ShellGPTTerminalUI } from '../../apps/cli/src/tui.ts';

describe('V7 P3/P4 Eight Terminal Templates, Color Detection & Dynamic Layouts', () => {
  it('defines all 8 V7 terminal templates with Ultimate Fusion + Balanced defaults and detects color modes', () => {
    const ids = Object.keys(THEME_CATALOG);
    assert.equal(ids.length, 8);
    assert.equal(DEFAULT_THEME_ID, 'ultimate-fusion');
    assert.equal(DEFAULT_LAYOUT_MODE, 'balanced');
    for (const expected of [
      'claude-hermes-hybrid',
      'cyberpunk-intelligence',
      'minimal-professional',
      'autonomous-agent-command-center',
      'universal-provider-model-studio',
      'hacker-matrix',
      'enterprise-developer',
      'ultimate-fusion',
    ]) {
      assert.ok(expected in THEME_CATALOG, `Missing theme ${expected}`);
    }

    assert.equal(detectColorCapability({ NO_COLOR: '1', COLORTERM: 'truecolor' }), 'no-color');
    assert.equal(detectColorCapability({ TERM: 'dumb' }), 'monochrome');
    assert.equal(detectColorCapability({ COLORTERM: 'truecolor', TERM: 'xterm-256color' }), 'truecolor');
    assert.equal(detectColorCapability({ TERM: 'xterm-256color' }), 'ansi256');
    assert.equal(detectColorCapability({ TERM: 'xterm' }), 'ansi16');

    const tc = compileThemePalette(THEME_CATALOG['ultimate-fusion'], 'truecolor');
    assert.ok(tc.accent.includes('\x1b[38;2;'));
    assert.ok(tc.tokens.agents.codex.includes('\x1b[38;2;'));
    const nc = compileThemePalette(THEME_CATALOG['ultimate-fusion'], 'no-color');
    assert.equal(nc.accent, '');
    assert.equal(nc.tokens.diff.added, '');

    const css = themeToCssVariables(THEME_CATALOG['cyberpunk-intelligence']);
    assert.equal(css['--sgpt-accent'], '#f43f5e');
    assert.ok(renderThemePreview(THEME_CATALOG['hacker-matrix'], 'ansi256').includes('Hacker Matrix'));
    assert.equal(listAvailableThemes().length, 8);
  });

  it('supports /theme list|preview|use|import|export, /layout minimal|balanced|dashboard, /logo on|off & persistence', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-v7-themes-'));
    const homeFake = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-v7-home-'));
    const prevHome = process.env.HOME;
    process.env.HOME = homeFake;
    try {
      const orch = new ShellGPTOrchestrator(dir);
      const tui = new ShellGPTTerminalUI(orch);

      // Defaults: Ultimate Fusion + Balanced + ASCII logo enabled
      assert.equal(orch.configManager.get().general.theme, 'ultimate-fusion');
      assert.equal(tui.getLayoutMode(), 'balanced');
      assert.equal(tui.isLogoEnabled(), true);
      const defaultFrame = await tui.renderDashboardFrame();
      assert.ok(defaultFrame.includes('Ultimate Fusion'));
      assert.ok(defaultFrame.includes('balanced'));

      // /theme list & preview
      const listRes = await tui.handleSlashCommand('/theme list');
      assert.ok(listRes.output.includes('hacker-matrix'));
      const prevRes = await tui.handleSlashCommand('/theme preview cyberpunk-intelligence');
      assert.ok(prevRes.output.includes('Cyberpunk Intelligence'));

      // /theme use & persistence across restart
      const useRes = await tui.handleSlashCommand('/theme use hacker-matrix');
      assert.ok(useRes.output.includes('Hacker Matrix'));
      assert.equal(orch.configManager.get().general.theme, 'hacker-matrix');

      // /layout instant switching preserves conversation history
      const sess = orch.getActiveSession();
      orch.memory.addMessage({ sessionId: sess.id, role: 'user', content: 'Keep conversation intact' });
      const dashRes = await tui.handleSlashCommand('/layout dashboard');
      assert.ok(dashRes.output.includes('[AGENT, DAG & VERIFICATION PANEL]'));
      assert.equal(orch.configManager.get().general.layout, 'dashboard');
      const minRes = await tui.handleSlashCommand('/layout minimal');
      assert.ok(!minRes.output.includes('[AGENT, DAG & VERIFICATION PANEL]'));
      assert.equal(orch.memory.getMessages(sess.id).length, 1);

      // /logo on|off
      await tui.handleSlashCommand('/logo off');
      assert.equal(tui.isLogoEnabled(), false);
      const noLogoBal = await tui.handleSlashCommand('/layout balanced');
      assert.equal(noLogoBal.output.includes('/ ___|| |__'), false);
      await tui.handleSlashCommand('/logo on');
      assert.equal(tui.isLogoEnabled(), true);

      // /theme export -> edit -> /theme import
      const expRes = await tui.handleSlashCommand('/theme export enterprise-developer custom-ent.json');
      assert.ok(expRes.output.includes('custom-ent.json'));
      const exported = JSON.parse(fs.readFileSync(path.join(dir, 'custom-ent.json'), 'utf8'));
      exported.id = 'custom-v7-emerald';
      exported.displayName = 'Custom V7 Emerald';
      fs.writeFileSync(path.join(dir, 'custom-v7-emerald.json'), JSON.stringify(exported, null, 2));

      const impRes = await tui.handleSlashCommand('/theme import custom-v7-emerald.json');
      assert.ok(impRes.output.includes('Custom V7 Emerald'));
      await orch.shutdown();

      // Restart preserves custom imported theme + layout + logo setting
      const orch2 = new ShellGPTOrchestrator(dir);
      const tui2 = new ShellGPTTerminalUI(orch2);
      assert.equal(tui2.getTheme().name, 'custom-v7-emerald');
      assert.equal(tui2.getLayoutMode(), 'balanced');
      assert.equal(tui2.isLogoEnabled(), true);
      await orch2.shutdown();
    } finally {
      process.env.HOME = prevHome;
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(homeFake, { recursive: true, force: true });
    }
  });
});
