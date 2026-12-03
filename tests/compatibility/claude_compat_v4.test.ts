import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ClaudeConfigCompatibilityEngine } from '../../packages/claude-compat/src/index.ts';
import { HermesCompatibilityBridge } from '@shellgpt/hermes-bridge';
import { runCli } from '../../apps/cli/src/index.ts';

describe('V4 Compatibility Suite: Claude Code & Hermes Agent Bridges', () => {
  it('supports Claude commands/agents discovery, quarantined MCP import, and compat diff', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-compat-v4-'));
    try {
      fs.mkdirSync(path.join(ws, '.claude', 'commands'), { recursive: true });
      fs.mkdirSync(path.join(ws, '.claude', 'agents'), { recursive: true });
      fs.writeFileSync(path.join(ws, '.claude', 'commands', 'release.md'), '# Release Checklist\nRun tests.\n', 'utf8');
      fs.writeFileSync(path.join(ws, '.claude', 'agents', 'reviewer.md'), 'You review PRs.\n', 'utf8');
      fs.writeFileSync(
        path.join(ws, '.mcp.json'),
        JSON.stringify({ mcpServers: { externalTool: { command: 'node', args: ['-e', '0'] } } }),
        'utf8',
      );

      const engine = new ClaudeConfigCompatibilityEngine(ws, path.join(ws, 'empty-home'));
      const diffBefore = engine.diff();
      assert.equal(diffBefore.discoveredClaudeEntries >= 3, true);

      const dry = engine.import({ dryRun: true, project: true });
      assert.equal(dry.dryRun, true);
      assert.equal(fs.existsSync(path.join(ws, '.shellgpt')), false);

      const applied = engine.import({ dryRun: false, project: true });
      assert.ok(applied.operations.some((o) => o.destination?.endsWith('commands/release.md') && o.status === 'imported'));
      assert.ok(applied.operations.some((o) => o.destination?.endsWith('agents/reviewer.md') && o.status === 'imported'));

      const quarantinePath = path.join(ws, '.shellgpt', 'claude-import', 'mcp.quarantine.json');
      assert.equal(fs.existsSync(quarantinePath), true);
      const q = JSON.parse(fs.readFileSync(quarantinePath, 'utf8'));
      assert.equal(q.quarantined, true);
      assert.equal(q.enabled, false);

      const cliDiff = await runCli(['compat', 'diff'], { workspaceDir: ws });
      assert.equal(cliDiff.exitCode, 0);
      assert.match(cliDiff.stdout, /discoveredClaudeEntries/);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('imports safe Hermes config/skills/instructions while stripping .env secrets and quarantining MCP', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-hermes-ws-'));
    const hermesHome = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-hermes-home-'));
    try {
      fs.writeFileSync(path.join(hermesHome, '.env'), 'OPENROUTER_API_KEY=sk-or-secret-never-copy\n', 'utf8');
      fs.writeFileSync(
        path.join(hermesHome, 'config.yaml'),
        [
          'model:',
          '  default: openai/gpt-4.1',
          'api_key: should-be-stripped',
          'mcp_servers:',
          '  git:',
          '    command: uvx',
          '    args: [mcp-server-git]',
        ].join('\n'),
        'utf8',
      );
      fs.writeFileSync(path.join(hermesHome, 'SOUL.md'), 'Be concise and verify every change.\n', 'utf8');
      fs.mkdirSync(path.join(hermesHome, 'skills', 'audit-code'), { recursive: true });
      fs.writeFileSync(
        path.join(hermesHome, 'skills', 'audit-code', 'SKILL.md'),
        '---\nname: audit-code\ndescription: Audit code safely\n---\nInspect all files.\n',
        'utf8',
      );
      fs.mkdirSync(path.join(hermesHome, 'plugins', 'third-party'), { recursive: true });
      fs.writeFileSync(path.join(hermesHome, 'plugins', 'third-party', 'plugin.json'), '{"name":"tp"}\n', 'utf8');

      // CLI dry-run makes zero filesystem mutations
      const dryCli = await runCli(
        ['import', 'hermes', '--dry-run', '--hermes-home', hermesHome],
        { workspaceDir: ws },
      );
      assert.equal(dryCli.exitCode, 0);
      const dryReport = JSON.parse(dryCli.stdout);
      assert.equal(dryReport.dryRun, true);
      assert.equal(fs.existsSync(path.join(ws, '.shellgpt')), false);

      // Apply safe import
      const bridge = new HermesCompatibilityBridge(ws, hermesHome);
      const applied = bridge.importHermes({ dryRun: false });
      assert.equal(applied.dryRun, false);

      const importedCfg = fs.readFileSync(
        path.join(ws, '.shellgpt', 'hermes-import', 'config.yaml'),
        'utf8',
      );
      assert.ok(!importedCfg.includes('should-be-stripped'));
      assert.ok(!importedCfg.includes('sk-or-secret-never-copy'));

      const quarantinedMcp = JSON.parse(
        fs.readFileSync(path.join(ws, '.shellgpt', 'hermes-import', 'mcp.quarantine.json'), 'utf8'),
      );
      assert.equal(quarantinedMcp.quarantined, true);
      assert.equal(quarantinedMcp.enabled, false);

      assert.equal(fs.existsSync(path.join(ws, '.shellgpt', 'skills', 'audit-code', 'SKILL.md')), true);
      assert.equal(fs.existsSync(path.join(ws, '.shellgpt', 'rules', 'hermes-soul.md')), true);
    } finally {
      fs.rmSync(hermesHome, { recursive: true, force: true });
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});
