import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { execFileSync } from 'node:child_process';
import { ShellGPTOrchestrator } from '../../packages/core/src/index.ts';
import { ShellGPTTerminalUI, renderTerminalMarkdown, THEMES } from '../../apps/cli/src/tui.ts';
import { PALETTE_CATEGORIES, CommandPaletteRegistry } from '../../apps/cli/src/palette.ts';
import { runCli } from '../../apps/cli/src/index.ts';

describe('V6 TUI UX, 14-Category Palette, Completions, NO_COLOR & Narrow Terminal', () => {
  it('exposes all 14 palette categories with fuzzy search and handles display/history/diff/keybindings', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-v6-ux-'));
    try {
      fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'src', 'app.ts'), 'export const value = 1;\n', 'utf8');
      execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
      fs.writeFileSync(path.join(dir, 'src', 'app.ts'), 'export const value = 2;\n', 'utf8');

      // Verify all 14 categories
      const palette = new CommandPaletteRegistry();
      assert.equal(palette.getCategories().length, 14);
      for (const cat of PALETTE_CATEGORIES) {
        assert.ok(palette.list(cat).length >= 1, `Expected commands in category ${cat}`);
      }
      const fuzzyHits = palette.search('adpt'); // fuzzy subsequence for adaptive / route
      assert.ok(fuzzyHits.length > 0 || palette.search('route').length > 0);
      const repoHits = palette.search('index');
      assert.equal(repoHits[0]?.command, '/index');

      const orch = new ShellGPTOrchestrator(dir);
      const tui = new ShellGPTTerminalUI(orch);

      // @file and /slash completion
      const [fileMatches] = tui.getCompletions('Check @src/ap');
      assert.ok(fileMatches.some((m) => m.includes('@src/app.ts')));
      const [slashMatches] = tui.getCompletions('/pal');
      assert.ok(slashMatches.includes('/palette'));

      // /palette slash command
      const palOut = await tui.handleSlashCommand('/palette Teams');
      assert.ok(palOut.output.includes('/team'));

      // Display modes + collapsible tool outputs + keybindings
      assert.equal(tui.getDisplayMode(), 'expanded');
      const toggled = tui.dispatchTerminalKey('ctrl+t');
      assert.equal(toggled.action, 'toggle_display_mode');
      assert.equal(tui.getDisplayMode(), 'compact');
      const compactFrame = await tui.renderDashboardFrame();
      assert.ok(compactFrame.includes('SHELLGPT (compact)'));

      const longOutput = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n');
      const collapsed = tui.formatToolOutputPreview('read_file', longOutput);
      assert.ok(collapsed.includes('collapsed'));
      await tui.handleSlashCommand('/expand');
      const expandedTool = tui.formatToolOutputPreview('read_file', longOutput);
      assert.ok(expandedTool.includes('line 20'));

      // Inline diff highlighting + NO_COLOR support
      const diffRes = await tui.handleSlashCommand('/diff');
      assert.ok(diffRes.output.includes('-export const value = 1;'));
      assert.ok(diffRes.output.includes('+export const value = 2;'));
      const colorDiff = renderTerminalMarkdown(diffRes.output, THEMES.dark);
      assert.ok(colorDiff.includes('\x1b['));

      const prevNoColor = process.env.NO_COLOR;
      process.env.NO_COLOR = '1';
      try {
        const plainDiff = renderTerminalMarkdown(diffRes.output, THEMES.dark);
        assert.equal(plainDiff.includes('\x1b['), false);
      } finally {
        if (prevNoColor === undefined) delete process.env.NO_COLOR;
        else process.env.NO_COLOR = prevNoColor;
      }

      // Narrow 50-column terminal width formatting
      const prevCols = process.stdout.columns;
      Object.defineProperty(process.stdout, 'columns', { value: 50, configurable: true });
      try {
        const narrowFrame = await tui.renderDashboardFrame();
        assert.ok(!narrowFrame.includes('─'.repeat(70)));
      } finally {
        Object.defineProperty(process.stdout, 'columns', { value: prevCols, configurable: true });
      }

      // Searchable prompt history & session resume
      const sess = orch.getActiveSession();
      orch.memory.addMessage({
        sessionId: sess.id,
        role: 'user',
        content: 'Investigate billing invoice discrepancy in ledger',
      });
      const histSearch = await tui.handleSlashCommand('/history search ledger');
      assert.ok(histSearch.output.includes('ledger'));

      const newSess = await tui.handleSlashCommand('/session new Followup');
      assert.ok(newSess.output.includes('Followup'));
      const resumeRes = await tui.handleSlashCommand(`/session resume ${sess.id}`);
      assert.ok(resumeRes.output.includes(sess.id));

      // Brain switch and CLI palette / headless flags
      const brainSwitch = await tui.handleSlashCommand('/brain auto');
      assert.ok(brainSwitch.handled);
      const cliPalette = await runCli(['palette', 'index', '--json'], { workspaceDir: dir });
      assert.equal(cliPalette.exitCode, 0);
      assert.equal(JSON.parse(cliPalette.stdout).categories.length, 14);

      const cliHelp = await runCli(['--help'], { workspaceDir: dir });
      assert.equal(cliHelp.exitCode, 0);
      assert.ok(cliHelp.stdout.includes('shellgpt palette'));

      await orch.shutdown();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
