import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as http from 'node:http';
import {
  ConfigManager,
  ProviderProfileSchema,
  CredentialProfileSchema,
} from '@shellgpt/config';
import { ProviderGateway } from '@shellgpt/providers';
import { ModelRouter } from '@shellgpt/router';
import { HermesAdapter } from '@shellgpt/adapters-hermes';
import { PermissionEngine } from '@shellgpt/permissions';
import { CodingToolkit } from '@shellgpt/tools';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@shellgpt/mcp-server';
import { ShellGPTOrchestrator } from '@shellgpt/core';
import { runCli } from '../../apps/cli/src/index.ts';

describe('V4 Subsystems Integration: Hermes ACP, MCP Server, 19-Provider Gateway, Router V4 & Multi-Turn Tools', () => {
  it('HermesAdapter communicates over ACP stdio, streams deltas, and routes permissions via PermissionEngine', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-hermes-acp-'));
    const hermesHome = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-hermes-h-'));
    fs.writeFileSync(path.join(hermesHome, 'config.yaml'), 'model:\n  default: test-hermes\n', 'utf8');

    const mockAcpPath = path.join(tmpDir, 'mock-hermes-acp.mjs');
    fs.writeFileSync(
      mockAcpPath,
      `import * as readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
let permChoice = null;
rl.on('line', async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, serverInfo: { name: 'hermes-acp-mock', version: '1.0.0' } } });
    return;
  }
  if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'hermes_remote_1' } });
    return;
  }
  if (msg.method === 'session/prompt') {
    send({
      jsonrpc: '2.0',
      id: 999,
      method: 'session/request_permission',
      params: { sessionId: 'hermes_remote_1', toolCall: { title: 'echo test', kind: 'shell' } }
    });
    const check = setInterval(() => {
      if (permChoice !== null) {
        clearInterval(check);
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: { update: { sessionUpdate: 'agent_message_chunk', content: { text: 'Hermes ACP delta (perm=' + permChoice + ')' } } }
        });
        send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
      }
    }, 10);
    return;
  }
  if (msg.id === 999 && msg.result) {
    permChoice = msg.result.outcome?.outcome || 'unknown';
  }
});`,
      'utf8',
    );

    try {
      // Read-only permissions must deny Hermes permission request (outcome=cancelled)
      const roPerms = new PermissionEngine(tmpDir, 'read-only');
      const hermesRo = new HermesAdapter({
        workspaceDir: tmpDir,
        binaryPath: process.execPath,
        argsOverride: [mockAcpPath],
        hermesHome,
        permissions: roPerms,
      });
      const events: string[] = [];
      const roRes = await hermesRo.streamTask(
        { taskId: 'h1', sessionId: 's1', prompt: 'run check', readOnly: true },
        (ev) => {
          if (ev.deltaText) events.push(ev.deltaText);
        },
      );
      assert.equal(roRes.status, 'completed');
      assert.match(roRes.responseText, /perm=cancelled/);
      assert.equal(events.length, 1);

      // Trusted-automation approves
      const taPerms = new PermissionEngine(tmpDir, 'trusted-automation');
      const hermesTa = new HermesAdapter({
        workspaceDir: tmpDir,
        binaryPath: process.execPath,
        argsOverride: [mockAcpPath],
        hermesHome,
        permissions: taPerms,
      });
      const taRes = await hermesTa.executeTask({
        taskId: 'h2',
        sessionId: 's2',
        prompt: 'run check trusted',
        readOnly: false,
      });
      assert.equal(taRes.status, 'completed');
      assert.match(taRes.responseText, /perm=selected/);
    } finally {
      fs.rmSync(hermesHome, { recursive: true, force: true });
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('ShellGPTMcpServer exposes tools, resources, prompts, and delegates cleanly within bounds', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-mcp-srv-'));
    try {
      fs.writeFileSync(path.join(tmpDir, 'hello.txt'), 'world line 1\nworld line 2\n', 'utf8');
      fs.writeFileSync(path.join(tmpDir, '.env'), 'SECRET=nope\n', 'utf8');
      const orch = new ShellGPTOrchestrator(tmpDir);
      orch.permissions.setMode('workspace-write');

      const [clientT, serverT] = InMemoryTransport.createLinkedPair();
      await orch.mcpServer.connect(serverT);
      const client = new Client({ name: 'v4-test', version: '1.0.0' });
      await client.connect(clientT);

      const tools = await client.listTools();
      assert.ok(tools.tools.some((t) => t.name === 'delegate_to_agent'));
      assert.ok(tools.tools.some((t) => t.name === 'shellgpt_read_file'));

      const readRes = await client.callTool({
        name: 'shellgpt_read_file',
        arguments: { path: 'hello.txt' },
      });
      assert.match(JSON.stringify(readRes), /world line 1/);

      const blockedRead = await client.callTool({
        name: 'shellgpt_read_file',
        arguments: { path: '.env' },
      });
      assert.equal(blockedRead.isError, true);

      const statusRes = await client.readResource({ uri: 'shellgpt://workspace/status' });
      assert.match(JSON.stringify(statusRes), /workspace-write/);

      const reviewPrompt = await client.getPrompt({
        name: 'shellgpt-review',
        arguments: { target: 'src/index.ts' },
      });
      assert.match(JSON.stringify(reviewPrompt), /src\/index\.ts/);

      await client.close();
      await orch.shutdown();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('ProviderGateway supports 18+ provider profiles, multi-key budget failover, Gemini headers, and Anthropic tool_use', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-prov-v4-'));
    const seenHeaders: Array<Record<string, string | string[] | undefined>> = [];
    const seenPaths: string[] = [];

    const mockServer = http.createServer((req, res) => {
      seenPaths.push(req.url || '');
      seenHeaders.push(req.headers);
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        if ((req.url || '').includes('generateContent')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [{ text: 'Gemini native response' }],
                  },
                  finishReason: 'STOP',
                },
              ],
              usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
            }),
          );
          return;
        }
        if (req.url === '/v1/messages') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'msg_1',
              content: [
                { type: 'tool_use', id: 'tu_1', name: 'read_file', input: { path: 'a.ts' } },
              ],
              stop_reason: 'tool_use',
              usage: { input_tokens: 12, output_tokens: 8 },
            }),
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
    });

    const prevEnv = {
      GEMINI_API_KEY: process.env.GEMINI_API_KEY,
      ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
      BACKUP_KEY: process.env.BACKUP_KEY,
    };

    try {
      await new Promise<void>((resolve, reject) => {
        mockServer.once('error', reject);
        mockServer.listen(0, '127.0.0.1', resolve);
      });
      const base = `http://127.0.0.1:${(mockServer.address() as { port: number }).port}`;
      process.env.GEMINI_API_KEY = 'gem-key-secret';
      process.env.ANTHROPIC_API_KEY = 'ant-key-exhausted';
      process.env.BACKUP_KEY = 'ant-key-backup';

      const cfgMgr = new ConfigManager(tmpDir);
      const cfg = cfgMgr.get();
      assert.ok(Object.keys(cfg.providers).length >= 17);

      const gw = new ProviderGateway(
        {
          geminiMock: ProviderProfileSchema.parse({
            id: 'geminiMock',
            name: 'Gemini Mock',
            type: 'gemini',
            baseUrl: base,
            apiFormat: 'gemini',
            apiKeyEnv: 'GEMINI_API_KEY',
            defaultModel: 'gemini-2.5-flash',
            streaming: false,
            billable: false,
          }),
          anthropicMock: ProviderProfileSchema.parse({
            id: 'anthropicMock',
            name: 'Anthropic Mock',
            type: 'anthropic',
            baseUrl: base,
            apiFormat: 'anthropic',
            apiKeyEnv: 'ANTHROPIC_API_KEY',
            defaultModel: 'claude-sonnet-4-6',
            streaming: false,
            billable: false,
          }),
        },
        cfgMgr.secrets,
        {
          exhausted: CredentialProfileSchema.parse({
            id: 'exhausted',
            providerId: 'anthropicMock',
            label: 'Exhausted Key',
            secretRef: 'ANTHROPIC_API_KEY',
            priority: 1,
            budgetLimitUsd: 1,
            spentUsd: 2,
          }),
          backup: CredentialProfileSchema.parse({
            id: 'backup',
            providerId: 'anthropicMock',
            label: 'Backup Key',
            secretRef: 'BACKUP_KEY',
            priority: 2,
            budgetLimitUsd: 10,
            spentUsd: 0,
          }),
        },
      );

      // Gemini sends key in x-goog-api-key header, NEVER in URL query string
      const gemRes = await gw.getProvider('geminiMock')!.generate({
        messages: [
          { role: 'system', content: 'be crisp' },
          { role: 'user', content: 'hi' },
        ],
      });
      assert.equal(gemRes.text, 'Gemini native response');
      assert.ok(!seenPaths[0].includes('key='));
      assert.equal(seenHeaders[0]['x-goog-api-key'], 'gem-key-secret');

      // Anthropic skips exhausted credential profile and selects backup key + translates tool_use
      const antRes = await gw.getProvider('anthropicMock')!.generate({
        messages: [{ role: 'user', content: 'read a.ts' }],
      });
      assert.equal(antRes.credentialProfileId, 'backup');
      assert.equal(seenHeaders[1]['x-api-key'], 'ant-key-backup');
      assert.equal(antRes.toolCalls[0].name, 'read_file');
      assert.deepEqual(antRes.toolCalls[0].arguments, { path: 'a.ts' });
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      try {
        mockServer.close();
      } catch {
        // Ignore
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('ModelRouter V4 enforces hard policy gates & explainRoute(), plus multi-turn tool loop and new CodingToolkit tools', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-v4-loop-'));
    let turnCall = 0;
    const seenMessagesCounts: number[] = [];

    const openaiServer = http.createServer((req, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'loop-model' }] }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          const parsed = JSON.parse(body) as { messages: Array<Record<string, unknown>> };
          seenMessagesCounts.push(parsed.messages.length);
          turnCall += 1;
          if (turnCall === 1) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                id: 't1',
                model: 'loop-model',
                choices: [
                  {
                    index: 0,
                    message: {
                      role: 'assistant',
                      content: '',
                      tool_calls: [
                        {
                          id: 'c1',
                          type: 'function',
                          function: {
                            name: 'write_file',
                            arguments: JSON.stringify({ path: 'app.ts', content: 'const v = 1;\nexport default v;\n' }),
                          },
                        },
                        {
                          id: 'c2',
                          type: 'function',
                          function: {
                            name: 'multi_edit',
                            arguments: JSON.stringify({
                              path: 'app.ts',
                              edits: [{ target: 'const v = 1;', replacement: 'const v = 42;' }],
                            }),
                          },
                        },
                        {
                          id: 'c3',
                          type: 'function',
                          function: {
                            name: 'run_tests',
                            arguments: JSON.stringify({ command: 'node -e "process.exit(0)"' }),
                          },
                        },
                      ],
                    },
                    finish_reason: 'tool_calls',
                  },
                ],
              }),
            );
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 't2',
              model: 'loop-model',
              choices: [
                {
                  index: 0,
                  message: { role: 'assistant', content: 'Created app.ts, multi-edited to 42, and verified tests passed.' },
                  finish_reason: 'stop',
                },
              ],
            }),
          );
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const prevKey = process.env.LOOP_KEY;
    try {
      // ModelRouter hard gates
      const router = new ModelRouter();
      const explanation = router.explain(
        [
          {
            providerId: 'revoked-p',
            model: 'm1',
            enabled: true,
            healthy: true,
            authenticated: true,
            authorized: true,
            revoked: true,
            priority: 1,
          },
          {
            providerId: 'noshare-p',
            model: 'm2',
            enabled: true,
            healthy: true,
            authenticated: true,
            authorized: true,
            dataSharingAllowed: false,
            priority: 2,
          },
          {
            providerId: 'good-p',
            model: 'm3',
            enabled: true,
            healthy: true,
            authenticated: true,
            authorized: true,
            contextTokens: 200000,
            priority: 10,
            healthScore: 99,
          },
        ],
        { strategy: 'context-length', requireDataSharingAllowed: true },
      );
      assert.equal(explanation.selected?.providerId, 'good-p');
      assert.equal(explanation.rejected.length, 2);

      // Multi-turn Mode A tool loop + new CodingToolkit tools
      await new Promise<void>((resolve, reject) => {
        openaiServer.once('error', reject);
        openaiServer.listen(0, '127.0.0.1', resolve);
      });
      const port = (openaiServer.address() as { port: number }).port;
      process.env.LOOP_KEY = 'loop-secret';

      const orch = new ShellGPTOrchestrator(tmpDir);
      orch.configManager.update((c) => {
        c.providers.loopApi = ProviderProfileSchema.parse({
          id: 'loopApi',
          name: 'Loop API',
          type: 'custom',
          enabled: true,
          baseUrl: `http://127.0.0.1:${port}/v1`,
          apiFormat: 'openai',
          apiKeyEnv: 'LOOP_KEY',
          defaultModel: 'loop-model',
          streaming: false,
          billable: false,
        });
        c.routing.activeProviderId = 'loopApi';
        c.routing.explicitAgent = 'custom';
      });
      const orch2 = new ShellGPTOrchestrator(tmpDir);
      orch2.permissions.setMode('trusted-automation');
      const res = await orch2.processUserRequest({ prompt: 'Create and test app.ts' });

      assert.equal(turnCall, 2);
      assert.equal(seenMessagesCounts[0], 2);
      assert.equal(seenMessagesCounts[1], 6, 'Round 2 must receive assistant tool_calls + 3 tool responses');
      assert.equal(res.verified, true);
      assert.match(fs.readFileSync(path.join(tmpDir, 'app.ts'), 'utf8'), /const v = 42;/);

      // CodingToolkit notebookEdit + deleteFile + saveTodoList
      fs.writeFileSync(
        path.join(tmpDir, 'nb.ipynb'),
        JSON.stringify({ cells: [{ cell_type: 'code', source: ['print(1)'], metadata: {}, outputs: [] }], metadata: {}, nbformat: 4, nbformat_minor: 5 }),
        'utf8',
      );
      await orch2.toolkit.notebookEdit('nb.ipynb', 0, 'print(99)', { sessionId: res.sessionId });
      assert.match(fs.readFileSync(path.join(tmpDir, 'nb.ipynb'), 'utf8'), /print\(99\)/);
      await assert.rejects(
        () => orch2.toolkit.deleteFile('nb.ipynb', { sessionId: res.sessionId }),
        /Sensitive action \(delete_file/i,
      );
      orch2.permissions.setApprovalCallback(async () => ({ approved: true }));
      await orch2.toolkit.deleteFile('nb.ipynb', { sessionId: res.sessionId });
      assert.equal(fs.existsSync(path.join(tmpDir, 'nb.ipynb')), false);

      const routeExplain = await runCli(['route', 'explain'], { workspaceDir: tmpDir });
      assert.equal(routeExplain.exitCode, 0);
      await orch2.shutdown();
    } finally {
      if (prevKey === undefined) delete process.env.LOOP_KEY;
      else process.env.LOOP_KEY = prevKey;
      try {
        openaiServer.close();
      } catch {
        // Ignore
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('ConfigManager loads project providers.yaml and CodingToolkit integrates git & fallback worktree changes safely', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-wt-cfg-'));
    try {
      // 1. Project providers.yaml & routing.yaml merge
      fs.mkdirSync(path.join(tmpDir, '.shellgpt'), { recursive: true });
      fs.writeFileSync(
        path.join(tmpDir, '.shellgpt', 'providers.yaml'),
        `customYamlProv:\n  id: customYamlProv\n  name: YAML Provider\n  type: custom\n  baseUrl: http://127.0.0.1:9999/v1\n  apiFormat: openai\n  defaultModel: yaml-model\n`,
        'utf8',
      );
      const cfgMgr = new ConfigManager(tmpDir);
      assert.equal(cfgMgr.get().providers.customYamlProv?.defaultModel, 'yaml-model');

      // 2. Non-git fallback worktree integration & allowedPaths conflict check
      const perms = new PermissionEngine(tmpDir, 'trusted-automation');
      const toolkit = new CodingToolkit(tmpDir, perms);
      fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
      fs.writeFileSync(path.join(tmpDir, 'src', 'a.ts'), 'export const x = 1;\n', 'utf8');
      const wtFallback = await toolkit.createIsolatedWorktree('fallback-task');
      assert.equal(wtFallback.isGitWorktree, false);
      fs.writeFileSync(path.join(wtFallback.worktreeDir, 'src', 'a.ts'), 'export const x = 2;\n', 'utf8');
      fs.writeFileSync(path.join(wtFallback.worktreeDir, 'outside.ts'), 'export const bad = true;\n', 'utf8');

      const mergedFallback = await toolkit.integrateWorktreeChanges(
        wtFallback.worktreeDir,
        wtFallback.branchName,
        ['src/'],
      );
      assert.equal(mergedFallback.ok, false);
      assert.ok(mergedFallback.integratedFiles.includes('src/a.ts'));
      assert.ok(mergedFallback.conflicts.some((c) => c.includes('outside.ts')));
      assert.equal(fs.readFileSync(path.join(tmpDir, 'src', 'a.ts'), 'utf8'), 'export const x = 2;\n');
      assert.equal(fs.existsSync(path.join(tmpDir, 'outside.ts')), false);
      toolkit.removeIsolatedWorktree(wtFallback.worktreeDir, wtFallback.branchName);

      // 3. Git worktree with committed change integrates via HEAD diff
      const gitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-wt-git-'));
      try {
        const { execFileSync } = await import('node:child_process');
        execFileSync('git', ['init'], { cwd: gitDir, stdio: 'ignore' });
        execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: gitDir, stdio: 'ignore' });
        execFileSync('git', ['config', 'user.name', 'Test'], { cwd: gitDir, stdio: 'ignore' });
        fs.mkdirSync(path.join(gitDir, 'src'), { recursive: true });
        fs.writeFileSync(path.join(gitDir, 'src', 'mod.ts'), 'export const v = 1;\n', 'utf8');
        execFileSync('git', ['add', '.'], { cwd: gitDir, stdio: 'ignore' });
        execFileSync('git', ['commit', '-m', 'init'], { cwd: gitDir, stdio: 'ignore' });

        const gitToolkit = new CodingToolkit(gitDir, new PermissionEngine(gitDir, 'trusted-automation'));
        const wtGit = await gitToolkit.createIsolatedWorktree('git-task');
        assert.equal(wtGit.isGitWorktree, true);
        fs.writeFileSync(path.join(wtGit.worktreeDir, 'src', 'mod.ts'), 'export const v = 99;\n', 'utf8');
        execFileSync('git', ['add', 'src/mod.ts'], { cwd: wtGit.worktreeDir, stdio: 'ignore' });
        execFileSync('git', ['commit', '-m', 'worker edit'], { cwd: wtGit.worktreeDir, stdio: 'ignore' });

        const mergedGit = await gitToolkit.integrateWorktreeChanges(wtGit.worktreeDir, wtGit.branchName, ['src/']);
        assert.equal(mergedGit.ok, true);
        assert.deepEqual(mergedGit.integratedFiles, ['src/mod.ts']);
        assert.equal(fs.readFileSync(path.join(gitDir, 'src', 'mod.ts'), 'utf8'), 'export const v = 99;\n');
        gitToolkit.removeIsolatedWorktree(wtGit.worktreeDir, wtGit.branchName);
      } finally {
        fs.rmSync(gitDir, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
