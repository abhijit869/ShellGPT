import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as http from 'node:http';
import { ShellGPTOrchestrator } from '../../packages/core/src/index.ts';
import { runCli } from '../../apps/cli/src/index.ts';
import {
  ShellGPTTerminalUI,
  renderTerminalMarkdown,
  THEMES,
} from '../../apps/cli/src/tui.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('V5 Compat: .worktreeinclude copies safe assets while blocking secrets & symlinks', async () => {
  const dir = makeTempDir('sgpt-v5-wt-');
  const outsideFile = path.join(os.tmpdir(), `sgpt-outside-${Date.now()}.txt`);
  fs.writeFileSync(outsideFile, 'outside-secret', 'utf8');

  try {
    fs.mkdirSync(path.join(dir, 'fixtures'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'fixtures', 'sample.json'), '{"ok":true}', 'utf8');
    fs.writeFileSync(path.join(dir, '.env.example'), 'API_KEY=example', 'utf8');
    fs.writeFileSync(path.join(dir, '.env'), 'API_KEY=real-secret', 'utf8');
    fs.symlinkSync(outsideFile, path.join(dir, 'fixtures', 'leak-link.txt'));
    fs.writeFileSync(
      path.join(dir, '.worktreeinclude'),
      ['fixtures/sample.json', '.env.example', '.env', 'fixtures/leak-link.txt'].join('\n'),
      'utf8',
    );

    const orch = new ShellGPTOrchestrator(dir, path.join(dir, 'config.yaml'));
    const wt = await orch.toolkit.createIsolatedWorktree('task_wt_1');
    assert.ok(fs.existsSync(path.join(wt.worktreeDir, 'fixtures', 'sample.json')));
    assert.ok(fs.existsSync(path.join(wt.worktreeDir, '.env.example')));
    assert.equal(fs.existsSync(path.join(wt.worktreeDir, '.env')), false);
    assert.equal(fs.existsSync(path.join(wt.worktreeDir, 'fixtures', 'leak-link.txt')), false);
    await orch.shutdown();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outsideFile, { force: true });
  }
});

test('V5 Compat: path-scoped .claude/rules, output styles, custom agents, marketplace, /remember & TUI helpers', async () => {
  const dir = makeTempDir('sgpt-v5-compat-');
  const capturedSystemPrompts: string[] = [];

  const mockLlm = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (req.url?.endsWith('/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'gpt-compat-v5' }] }));
        return;
      }
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages?: Array<{ role: string; content: string }>;
      };
      const sys = (parsed.messages || [])
        .filter((m) => m.role === 'system')
        .map((m) => m.content)
        .join('\n');
      capturedSystemPrompts.push(sys);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'chatcmpl_compat_1',
          choices: [{ index: 0, message: { role: 'assistant', content: 'Custom agent executed cleanly.' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
        }),
      );
    });
  });

  await new Promise<void>((resolve) => mockLlm.listen(0, '127.0.0.1', () => resolve()));
  const port = (mockLlm.address() as { port: number }).port;

  try {
    fs.mkdirSync(path.join(dir, '.claude', 'rules'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.claude', 'agents'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.claude', 'output-styles'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.claude-plugin'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });

    fs.writeFileSync(path.join(dir, 'src', 'app.ts'), 'export const x = 1;\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'docs', 'guide.md'), '# Guide\n', 'utf8');

    fs.writeFileSync(
      path.join(dir, '.claude', 'rules', 'ts-strict.md'),
      ['---', 'paths:', '  - "src/**/*.ts"', '---', 'Always keep TypeScript strict in src files.'].join('\n'),
      'utf8',
    );
    fs.writeFileSync(
      path.join(dir, '.claude', 'agents', 'reviewer.md'),
      ['---', 'name: reviewer', 'description: Careful TS reviewer', '---', 'SENTINEL_REVIEW_AGENT_INSTRUCTIONS'].join('\n'),
      'utf8',
    );
    fs.writeFileSync(
      path.join(dir, '.claude', 'output-styles', 'terse-sec.md'),
      ['---', 'description: Security-first terse style', '---', 'SENTINEL_STYLE_SECURITY_TERSE'].join('\n'),
      'utf8',
    );
    fs.writeFileSync(
      path.join(dir, '.claude-plugin', 'marketplace.json'),
      JSON.stringify({
        name: 'local-mkt',
        plugins: [
          { name: 'rea-pro', version: '1.2.0', category: 'security', description: 'REA marketplace plugin' },
        ],
      }),
      'utf8',
    );

    const cfgPath = path.join(dir, 'config.yaml');
    const orch = new ShellGPTOrchestrator(dir, cfgPath);
    orch.configManager.update((cfg) => {
      cfg.compatibility.mode = 'claude-compatible';
      cfg.routing.preferCustomApiWhenHealthy = true;
      cfg.routing.activeProviderId = 'openai';
      cfg.providers.openai = {
        ...cfg.providers.openai,
        enabled: true,
        baseUrl: `http://127.0.0.1:${port}`,
        defaultModel: 'gpt-compat-v5',
        streaming: false,
        billable: false,
        apiKeyEnv: 'COMPAT_OAI_KEY',
      };
    });
    orch.configManager.secrets.setSecret('COMPAT_OAI_KEY', 'sk-test-compat');

    // Path-scoped rule matching
    const matchedPolicy = orch.instructions.resolvePolicy(undefined, ['src/app.ts']);
    assert.ok(matchedPolicy.canonicalText.includes('Always keep TypeScript strict in src files.'));
    const unmatchedPolicy = orch.instructions.resolvePolicy(undefined, ['docs/guide.md']);
    assert.equal(unmatchedPolicy.canonicalText.includes('Always keep TypeScript strict in src files.'), false);

    const tui = new ShellGPTTerminalUI(orch);

    // /remember and /memory
    const remRes = await tui.handleSlashCommand('/remember test-cmd Always run npm run typecheck after edits');
    assert.ok(remRes.output.includes('Remembered project memory "test-cmd"'));
    const memListRes = await tui.handleSlashCommand('/memory list');
    assert.ok(memListRes.output.includes('Always run npm run typecheck after edits'));

    // /output-style switch
    const styleRes = await tui.handleSlashCommand('/output-style use terse-sec');
    assert.ok(styleRes.output.includes('terse-sec'));

    // /plugins marketplace
    const mktRes = await tui.handleSlashCommand('/plugins marketplace');
    assert.ok(mktRes.output.includes('rea-pro'));
    const cliMkt = await runCli([
      'plugins',
      'marketplace',
      '--json',
      '--workspace',
      dir,
      '--config',
      cfgPath,
    ]);
    assert.equal(cliMkt.exitCode, 0);
    const cliMktParsed = JSON.parse(cliMkt.stdout) as Array<{ name: string }>;
    assert.equal(cliMktParsed[0]?.name, 'rea-pro');

    // /agent run reviewer
    const customRunRes = await tui.handleSlashCommand('/agent run reviewer Review @docs/guide.md safely');
    assert.ok(customRunRes.output.includes('Custom Agent: reviewer'));
    assert.ok(capturedSystemPrompts[0]?.includes('SENTINEL_REVIEW_AGENT_INSTRUCTIONS'));
    assert.ok(capturedSystemPrompts[0]?.includes('SENTINEL_STYLE_SECURITY_TERSE'));
    assert.ok(capturedSystemPrompts[0]?.includes('Always run npm run typecheck after edits'));

    // /resume numbered list and numeric resume
    orch.memory.createSession({ title: 'Second Session', primaryAgent: 'codex' });
    const resumeList = await tui.handleSlashCommand('/resume');
    assert.ok(resumeList.output.includes('[1]'));
    assert.ok(resumeList.output.includes('[2]'));
    const resumeNum = await tui.handleSlashCommand('/resume 1');
    assert.ok(resumeNum.output.includes('Resumed session'));

    // /memory delete
    const delMem = await tui.handleSlashCommand('/memory delete test-cmd');
    assert.ok(delMem.output.includes('Deleted project memory "test-cmd"'));

    // renderTerminalMarkdown syntax highlighting
    const mdOut = renderTerminalMarkdown('```ts\nconst ok = true; // comment\n```', THEMES.dark);
    assert.ok(mdOut.includes(THEMES.dark.accent));
    assert.ok(mdOut.includes('// comment'));

    await orch.shutdown();
  } finally {
    mockLlm.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
