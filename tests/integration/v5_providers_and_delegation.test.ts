import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as http from 'node:http';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { SecretStore, runtimeEnvironment } from '../../packages/config/src/index.ts';
import { ProviderGateway } from '../../packages/providers/src/index.ts';
import { ShellGPTOrchestrator } from '../../packages/core/src/index.ts';
import { runCli } from '../../apps/cli/src/index.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('V5 Providers: Anthropic SSE, Gemini SSE, OpenAI Responses SSE, custom protocol plugin, and credential profiles', async () => {
  const dir = makeTempDir('sgpt-v5-prov-');
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const url = req.url || '/';
      if (url.endsWith('/v1/messages')) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(
          `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { id: 'msg_ant_1', usage: { input_tokens: 12 } } })}\n\n`,
        );
        res.write(
          `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}\n\n`,
        );
        res.write(
          `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello from Anthropic ' } })}\n\n`,
        );
        res.write(
          `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}\n\n`,
        );
        res.write(
          `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: 'read_file' } })}\n\n`,
        );
        res.write(
          `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"path":"README.md"}' } })}\n\n`,
        );
        res.write(
          `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 1 })}\n\n`,
        );
        res.write(
          `event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', usage: { output_tokens: 9 } })}\n\n`,
        );
        res.end();
        return;
      }

      if (url.includes(':streamGenerateContent')) {
        assert.equal(req.headers['x-goog-api-key'], 'gem-secret');
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(
          `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Gemini delta ' }] } }] })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            candidates: [{ content: { parts: [{ functionCall: { name: 'git_status', args: {} } }] } }],
            usageMetadata: { promptTokenCount: 15, candidatesTokenCount: 7 },
          })}\n\n`,
        );
        res.end();
        return;
      }

      if (url.endsWith('/responses')) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(
          `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: 'Responses API ' })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            type: 'response.output_item.added',
            item: { id: 'item_fc_1', type: 'function_call', call_id: 'call_resp_1', name: 'read_file' },
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            type: 'response.function_call_arguments.delta',
            item_id: 'item_fc_1',
            delta: '{"path":"package.json"}',
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            type: 'response.output_item.done',
            item: { id: 'item_fc_1', type: 'function_call', call_id: 'call_resp_1', name: 'read_file' },
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            type: 'response.completed',
            response: { id: 'resp_live_1', usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } },
          })}\n\n`,
        );
        res.end();
        return;
      }

      res.writeHead(404).end('Not found');
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const secrets = new SecretStore(path.join(dir, 'secrets.enc'));
    secrets.setSecret('ANT_KEY', 'ant-secret');
    secrets.setSecret('GEM_KEY', 'gem-secret');
    secrets.setSecret('OAI_KEY', 'oai-secret');
    secrets.setSecret('CUST_KEY', 'cust-secret');

    const gateway = new ProviderGateway(
      {
        ant: {
          id: 'ant',
          name: 'Anthropic Mock',
          type: 'anthropic',
          baseUrl,
          apiFormat: 'anthropic',
          apiKeyEnv: 'ANT_KEY',
          defaultModel: 'claude-sonnet-4-5',
          enabled: true,
          streaming: true,
          timeoutMs: 5000,
          capabilities: ['streaming', 'tools'],
          headers: {},
          maxOutputTokens: 1024,
          contextBudget: 128000,
          temperature: 0.1,
          billable: false,
          dataSharingAllowed: true,
        },
        gem: {
          id: 'gem',
          name: 'Gemini Mock',
          type: 'gemini',
          baseUrl,
          apiFormat: 'gemini',
          apiKeyEnv: 'GEM_KEY',
          defaultModel: 'gemini-2.5-flash',
          enabled: true,
          streaming: true,
          timeoutMs: 5000,
          capabilities: ['streaming', 'tools'],
          headers: {},
          maxOutputTokens: 1024,
          contextBudget: 128000,
          temperature: 0.1,
          billable: false,
          dataSharingAllowed: true,
        },
        oai_resp: {
          id: 'oai_resp',
          name: 'OpenAI Responses Mock',
          type: 'openai',
          baseUrl,
          apiFormat: 'openai',
          useResponsesApi: true,
          apiKeyEnv: 'OAI_KEY',
          defaultModel: 'gpt-5',
          enabled: true,
          streaming: true,
          timeoutMs: 5000,
          capabilities: ['streaming', 'tools'],
          headers: {},
          maxOutputTokens: 1024,
          contextBudget: 128000,
          temperature: 0.1,
          billable: false,
          dataSharingAllowed: true,
        },
        plug_custom: {
          id: 'plug_custom',
          name: 'Plugin Protocol Provider',
          type: 'openai-compatible',
          baseUrl: 'http://plugin.local',
          apiFormat: 'custom',
          apiKeyEnv: 'CUST_KEY',
          defaultModel: 'plugin-v1',
          enabled: true,
          streaming: true,
          timeoutMs: 5000,
          capabilities: ['streaming'],
          headers: {},
          maxOutputTokens: 512,
          contextBudget: 128000,
          temperature: 0,
          billable: false,
          dataSharingAllowed: true,
        },
      },
      secrets,
      {
        p_ant: {
          id: 'p_ant',
          providerId: 'ant',
          label: 'p_ant',
          secretRef: 'ANT_KEY',
          enabled: true,
          revoked: false,
          priority: 1,
          spentUsd: 0,
          allowFailover: false,
        },
      },
      'p_ant',
    );

    gateway.registerProtocolHandler('custom', async ({ model, onChunk }) => {
      onChunk?.({ text: 'plugin-chunk' });
      return {
        id: 'plug_1',
        providerId: 'plug_custom',
        model,
        text: 'plugin-chunk',
        toolCalls: [],
        finishReason: 'stop',
        usage: {
          inputTokens: 3,
          outputTokens: 2,
          totalTokens: 5,
          measurementType: 'measured',
          estimatedCostUsd: 0,
        },
      };
    });

    const antChunks: string[] = [];
    const antTools: string[] = [];
    const antRes = await gateway.getProvider('ant')!.stream(
      { messages: [{ role: 'user', content: 'hi' }] },
      (delta) => {
        if (delta.text) antChunks.push(delta.text);
        if (delta.toolCall) antTools.push(`${delta.toolCall.name}:${JSON.stringify(delta.toolCall.arguments)}`);
      },
    );
    assert.equal(antRes.id, 'msg_ant_1');
    assert.equal(antRes.credentialProfileId, 'p_ant');
    assert.equal(antChunks.join(''), 'Hello from Anthropic ');
    assert.deepEqual(antTools, ['read_file:{"path":"README.md"}']);
    assert.equal(antRes.usage.totalTokens, 21);

    const gemChunks: string[] = [];
    const gemTools: string[] = [];
    const gemRes = await gateway.getProvider('gem')!.stream(
      { messages: [{ role: 'user', content: 'hi' }] },
      (delta) => {
        if (delta.text) gemChunks.push(delta.text);
        if (delta.toolCall) gemTools.push(delta.toolCall.name);
      },
    );
    assert.equal(gemChunks.join(''), 'Gemini delta ');
    assert.deepEqual(gemTools, ['git_status']);
    assert.equal(gemRes.usage.totalTokens, 22);

    const oaiChunks: string[] = [];
    const oaiTools: string[] = [];
    const oaiRes = await gateway.getProvider('oai_resp')!.stream(
      { messages: [{ role: 'user', content: 'hi' }] },
      (delta) => {
        if (delta.text) oaiChunks.push(delta.text);
        if (delta.toolCall) oaiTools.push(`${delta.toolCall.name}:${JSON.stringify(delta.toolCall.arguments)}`);
      },
    );
    assert.equal(oaiRes.id, 'resp_live_1');
    assert.equal(oaiChunks.join(''), 'Responses API ');
    assert.deepEqual(oaiTools, ['read_file:{"path":"package.json"}']);
    assert.equal(oaiRes.usage.totalTokens, 15);

    const plugChunks: string[] = [];
    const plugRes = await gateway.getProvider('plug_custom')!.stream(
      { messages: [{ role: 'user', content: 'hi' }] },
      (d) => {
        if (d.text) plugChunks.push(d.text);
      },
    );
    assert.equal(plugRes.text, 'plugin-chunk');
    assert.deepEqual(plugChunks, ['plugin-chunk']);

    // CLI profile lifecycle including --expires and remove
    const cfgPath = path.join(dir, 'config.yaml');
    const addRes = await runCli([
      'profile',
      'add',
      'corp-1',
      'ant',
      'ANT_KEY',
      '10',
      '5',
      '--expires',
      '2029-01-01T00:00:00Z',
      '--failover',
      '--workspace',
      dir,
      '--config',
      cfgPath,
    ]);
    assert.equal(addRes.exitCode, 0);

    const useRes = await runCli([
      'profile',
      'use',
      'corp-1',
      '--workspace',
      dir,
      '--config',
      cfgPath,
    ]);
    assert.equal(useRes.exitCode, 0);

    const listRes = await runCli([
      'profile',
      'list',
      '--json',
      '--workspace',
      dir,
      '--config',
      cfgPath,
    ]);
    const listParsed = JSON.parse(listRes.stdout) as Array<{ id: string; expiresAt?: string }>;
    assert.equal(listParsed.find((p) => p.id === 'corp-1')?.expiresAt, '2029-01-01T00:00:00Z');

    const rmRes = await runCli([
      'profile',
      'remove',
      'corp-1',
      '--workspace',
      dir,
      '--config',
      cfgPath,
    ]);
    assert.equal(rmRes.exitCode, 0);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('V5 Mode D dataSharingAllowed & privacy strategy omit cloud subagents; bidirectional delegation & team DAG', async () => {
  const dir = makeTempDir('sgpt-v5-moded-');
  const localServer = http.createServer((req, res) => {
    if (req.url === '/api/tags') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: [{ name: 'qwen2.5-coder:7b' }] }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ message: { content: 'local reply' }, eval_count: 8 }));
  });
  await new Promise<void>((resolve) => localServer.listen(0, '127.0.0.1', () => resolve()));
  const port = (localServer.address() as { port: number }).port;

  try {
    const cfgPath = path.join(dir, 'config.yaml');
    const orch = new ShellGPTOrchestrator(dir, cfgPath);
    orch.configManager.update((cfg) => {
      cfg.routing.enableAutomaticFallback = true;
      cfg.routing.allowLocalModelRecovery = true;
      cfg.routing.modelStrategy = 'privacy-first';
      cfg.providers.ollama = {
        ...cfg.providers.ollama,
        enabled: true,
        baseUrl: `http://127.0.0.1:${port}`,
        defaultModel: 'qwen2.5-coder:7b',
        dataSharingAllowed: false,
      };
      // Disable all non-local providers cleanly
      for (const [k, p] of Object.entries(cfg.providers)) {
        if (k !== 'ollama') p.enabled = false;
      }
      cfg.agents.codex.enabled = true;
      cfg.agents.antigravity.enabled = true;
      cfg.agents.hermes.enabled = true;
    });

    // Simulate healthy cloud agents
    (orch.codex as unknown as { getStatus: () => Promise<unknown> }).getStatus = async () => ({
      installed: true,
      authenticated: true,
      diagnostic: 'mock codex ready',
    });
    (orch.antigravity as unknown as { getStatus: () => Promise<unknown> }).getStatus = async () => ({
      installed: true,
      authenticated: true,
      diagnostic: 'mock agy ready',
    });
    (orch.hermes as unknown as { getStatus: () => Promise<unknown> }).getStatus = async () => ({
      installed: true,
      authenticated: true,
      diagnostic: 'mock hermes ready',
    });

    const routeNoShare = await orch.resolveRoute({ taskOverrideAgent: 'local' });
    assert.equal(routeNoShare.mode, 'MODE_D_LOCAL_RECOVERY');
    assert.deepEqual(routeNoShare.supportingAgents, []);

    // Even when auto falls through to local with dataSharingAllowed=false
    const autoRouteNoShare = await orch.resolveRoute();
    assert.equal(autoRouteNoShare.mode, 'MODE_D_LOCAL_RECOVERY');
    assert.deepEqual(autoRouteNoShare.supportingAgents, []);

    // When privacy-first is off AND dataSharingAllowed is true, supportingAgents are permitted
    orch.configManager.update((cfg) => {
      cfg.routing.modelStrategy = 'priority';
      cfg.providers.ollama.dataSharingAllowed = true;
    });
    const routeAllowShare = await orch.resolveRoute({ taskOverrideAgent: 'local' });
    assert.ok(routeAllowShare.supportingAgents.includes('codex'));
    assert.ok(routeAllowShare.supportingAgents.includes('antigravity'));

    // Stub executeTask on adapters to test full 11-field delegation & team coordinator DAG
    (orch.antigravity as unknown as { executeTask: (t: { taskId: string }) => Promise<unknown> }).executeTask = async (t) => ({
      taskId: t.taskId,
      agentId: 'antigravity',
      conversationId: 'conv-agy-77',
      status: 'completed',
      responseText: 'Architecture blueprint created.',
      filesModified: [],
      commandsExecuted: [],
      toolEvents: [{ name: 'plan', args: { step: 1 }, output: 'ok' }],
      delegationRequests: [],
      usage: { inputTokens: 10, outputTokens: 10, measurementType: 'measured' },
    });
    (orch.codex as unknown as { executeTask: (t: { taskId: string }) => Promise<unknown> }).executeTask = async (t) => ({
      taskId: t.taskId,
      agentId: 'codex',
      threadId: 'thr-cdx-88',
      sessionRef: 'thr-cdx-88',
      status: 'completed',
      responseText: 'Implemented & verified module.',
      filesModified: ['src/app.ts'],
      commandsExecuted: ['npm test'],
      toolEvents: [{ name: 'commandExecution', args: { command: 'npm test' }, output: 'ok' }],
      delegationRequests: [],
      usage: { inputTokens: 14, outputTokens: 12, measurementType: 'measured' },
    });

    // Hermes -> Codex delegation record checks all canonical fields
    const env = orch.instructions.createDelegationEnvelope({
      parentSessionId: orch.getActiveSession().id,
      requestedBy: 'hermes',
      assignedTo: 'codex',
      role: 'Backend Engineer',
      objective: 'Implement endpoint',
      scope: 'src',
      allowedPaths: ['.'],
      permissions: 'workspace-write',
      readOnly: false,
      depth: 1,
    });
    const outcome = await orch.executeDelegatedEnvelope(env);
    assert.equal(outcome.status, 'completed');
    assert.equal(outcome.calling_runtime, 'hermes');
    assert.equal(outcome.assigned_runtime, 'codex');
    assert.equal(outcome.execution_session, 'thr-cdx-88');
    assert.equal(outcome.allowed_permissions, 'workspace-write');
    assert.equal(outcome.workspace, dir);
    assert.equal(outcome.summary, 'Implemented & verified module.');
    assert.ok((outcome.tool_events?.length || 0) >= 1);

    // Multi-role autonomous team DAG
    const teamResult = await orch.runAutonomousTeam('Architect backend API and verify tests', {
      includeArchitecture: true,
      includeBackend: true,
      includeTesting: true,
      includeFrontend: false,
      includeSecurityReview: false,
    });
    assert.equal(teamResult.allVerified, true);
    assert.ok(teamResult.activatedRoles.includes('Architect'));
    assert.ok(teamResult.activatedRoles.includes('Backend Engineer'));
    assert.ok(teamResult.activatedRoles.includes('Test Engineer'));
    assert.equal(teamResult.outcomes.length, 3);

    await orch.shutdown();
  } finally {
    localServer.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('V5 Stdio MCP server stays alive across initialize, tools/list, and delegate_to_agent calls', async () => {
  const dir = makeTempDir('sgpt-v5-mcp-srv-');
  try {
    const cliEntry = path.resolve(process.cwd(), 'apps/cli/src/index.ts');
    const cfgPath = path.join(dir, 'config.yaml');
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--no-warnings', cliEntry, 'mcp', 'server', '--workspace', dir, '--config', cfgPath],
      env: runtimeEnvironment(process.env) as Record<string, string>,
      stderr: 'pipe',
    });
    const client = new Client({ name: 'v5-test-client', version: '1.0.0' }, { capabilities: {} });

    await client.connect(transport);
    const listed = await client.listTools();
    assert.ok(listed.tools.some((t) => t.name === 'delegate_to_agent'));

    const callRes = await client.callTool({
      name: 'delegate_to_agent',
      arguments: {
        target_agent: 'codex',
        objective: 'Check stdio server responsiveness',
        permissions: 'read-only',
      },
    });
    const contentArr = callRes.content as Array<{ text?: string }>;
    const parsed = JSON.parse(contentArr[0]?.text || '{}') as { assigned_to?: string; status?: string };
    assert.equal(parsed.assigned_to, 'codex');
    // Since codex is broken/unavailable in sandbox, status is expected to be failed with structured diagnostic
    assert.equal(parsed.status, 'failed');

    await transport.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
