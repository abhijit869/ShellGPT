import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { CodexAdapter } from '@shellgpt/adapters-codex';
import { AntigravityAdapter } from '@shellgpt/adapters-antigravity';
import { HermesAdapter } from '@shellgpt/adapters-hermes';
import { PermissionEngine } from '@shellgpt/permissions';
import type { AgentEvent } from '@shellgpt/agents';

describe('V5 Agent Adapter Protocols (Codex App-Server, Antigravity Session Continuation, Hermes MCP)', () => {
  it('CodexAdapter executes full app-server JSON-RPC protocol with approvals, thread continuation, unknown event tolerance, and turn/interrupt cancellation', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-codex-app-'));
    const serverScript = path.join(tmpDir, 'mock-codex-app-server.mjs');
    const traceFile = path.join(tmpDir, 'rpc-trace.jsonl');

    fs.writeFileSync(
      serverScript,
      `#!/usr/bin/env node
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as readline from 'node:readline';

const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('0.173.0-fixture'); process.exit(0); }
if (args[0] === 'login' && args[1] === 'status') { console.log('Logged in'); process.exit(0); }
if (args[0] === 'app-server' && args.includes('--help')) { console.log('app-server help'); process.exit(0); }

const tracePath = ${JSON.stringify(traceFile)};
const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
let activeThreadId = null;
let turnCounter = 0;
let pendingApprovalReq = null;
let pendingTurnId = null;
let slowTimer = null;

rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  fs.appendFileSync(tracePath, JSON.stringify(msg) + '\\n');

  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'codex-fixture/0.173.0', capabilities: { threads: true } } });
    return;
  }
  if (msg.method === 'initialized') {
    return;
  }
  if (msg.method === 'thread/start') {
    activeThreadId = 'thr_real_001';
    send({ jsonrpc: '2.0', method: 'thread/started', params: { thread: { id: activeThreadId } } });
    send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: activeThreadId } } });
    return;
  }
  if (msg.method === 'thread/resume') {
    activeThreadId = msg.params.threadId;
    send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: activeThreadId } } });
    return;
  }
  if (msg.method === 'turn/interrupt') {
    if (slowTimer) clearTimeout(slowTimer);
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
    send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: activeThreadId, turn: { id: msg.params.turnId, status: 'interrupted' } } });
    return;
  }
  if (msg.method === 'turn/start') {
    turnCounter += 1;
    pendingTurnId = 'turn_' + turnCounter;
    const textInput = (msg.params.input || []).map((i) => i.text || '').join(' ');
    send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: pendingTurnId, status: 'inProgress' } } });
    send({ jsonrpc: '2.0', method: 'turn/started', params: { threadId: activeThreadId, turn: { id: pendingTurnId, status: 'inProgress' } } });
    // Emit an unknown protocol notification and unknown server request to verify safe resilience
    send({ jsonrpc: '2.0', method: 'experimental/futureNotification', params: { foo: 'bar' } });
    send({ jsonrpc: '2.0', id: 777, method: 'experimental/unknownRequest', params: {} });

    if (textInput.includes('SLOW_CANCEL')) {
      send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { threadId: activeThreadId, turnId: pendingTurnId, itemId: 'm1', delta: 'Working...' } });
      slowTimer = setTimeout(() => {
        send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: activeThreadId, turn: { id: pendingTurnId, status: 'completed' } } });
      }, 8000);
      return;
    }

    // Request command execution approval from ShellGPT PermissionEngine
    pendingApprovalReq = { turnId: pendingTurnId, textInput, cmdDecision: null };
    send({
      jsonrpc: '2.0',
      id: 901,
      method: 'item/commandExecution/requestApproval',
      params: { itemId: 'cmd_1', command: 'echo hello', cwd: msg.params.cwd, reason: 'Run echo check' }
    });
    return;
  }
  if (msg.id === 901 && pendingApprovalReq) {
    const decision = msg.result?.decision || 'decline';
    pendingApprovalReq.cmdDecision = decision;
    if (decision === 'accept') {
      fs.writeFileSync(path.join(${JSON.stringify(tmpDir)}, 'created-by-codex.txt'), 'app-server-ok\\n', 'utf8');
      send({ jsonrpc: '2.0', method: 'item/started', params: { item: { type: 'commandExecution', command: 'echo hello' } } });
      send({ jsonrpc: '2.0', method: 'item/completed', params: { item: { type: 'commandExecution', command: 'echo hello', exitCode: 0 } } });
      send({ jsonrpc: '2.0', method: 'item/completed', params: { item: { type: 'fileChange', changes: [{ path: 'created-by-codex.txt' }] } } });
    }
    send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { threadId: activeThreadId, turnId: pendingTurnId, itemId: 'msg_1', delta: 'AppServer decision=' + decision } });
    send({
      jsonrpc: '2.0',
      method: 'turn/completed',
      params: { threadId: activeThreadId, turn: { id: pendingTurnId, status: 'completed' }, usage: { inputTokens: 15, outputTokens: 7 } }
    });
    pendingApprovalReq = null;
  }
});
`,
      { mode: 0o755 },
    );

    try {
      // 1. Read-only mode must decline commandExecution approval and refuse file mutations
      const roPerms = new PermissionEngine(tmpDir, 'read-only');
      const codexRo = new CodexAdapter({
        workspaceDir: tmpDir,
        binaryPath: serverScript,
        permissions: roPerms,
        transport: 'app-server',
        appServerArgsOverride: ['app-server'],
      });
      const roEvents: AgentEvent[] = [];
      const roRes = await codexRo.streamTask(
        { taskId: 'codex_ro_1', sessionId: 'sess_codex_1', prompt: 'Try writing', readOnly: true },
        (ev) => roEvents.push(ev),
      );
      assert.equal(roRes.status, 'completed');
      assert.match(roRes.responseText, /decision=decline/);
      assert.equal(roRes.filesModified.length, 0);
      assert.equal(roEvents.filter((e) => e.type === 'agent.message.delta').length, 1);

      // 2. Trusted-automation approves commandExecution, creates real file, and turn 2 resumes external threadId
      const taPerms = new PermissionEngine(tmpDir, 'trusted-automation');
      const codexTa = new CodexAdapter({
        workspaceDir: tmpDir,
        binaryPath: serverScript,
        permissions: taPerms,
        transport: 'app-server',
        appServerArgsOverride: ['app-server'],
      });
      const sess = await codexTa.createSession({ sessionId: 'sess_app_cont' });
      const taRes1 = await codexTa.streamTask(
        { taskId: 'codex_ta_1', sessionId: sess.sessionId, prompt: 'Create file' },
        () => {},
      );
      assert.equal(taRes1.status, 'completed');
      assert.match(taRes1.responseText, /decision=accept/);
      assert.ok(taRes1.filesModified.includes('created-by-codex.txt'));
      assert.equal(taRes1.externalSessionRef, 'thr_real_001');
      assert.equal(taRes1.usage.inputTokens, 15);
      assert.equal(taRes1.usage.measurementType, 'measured');

      // Second turn on same session should invoke thread/resume with thr_real_001
      const taRes2 = await codexTa.streamTask(
        { taskId: 'codex_ta_2', sessionId: sess.sessionId, prompt: 'Continue thread' },
        () => {},
      );
      assert.equal(taRes2.status, 'completed');
      const traceLines = fs.readFileSync(traceFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      assert.ok(traceLines.some((m) => m.method === 'initialized'));
      assert.ok(traceLines.some((m) => m.method === 'thread/resume' && m.params?.threadId === 'thr_real_001'));
      assert.ok(traceLines.some((m) => m.id === 777 && m.error?.code === -32601));

      // 3. Cancellation invokes turn/interrupt cleanly
      const abort = new AbortController();
      setTimeout(() => abort.abort(), 120);
      const cancelRes = await codexTa.streamTask(
        { taskId: 'codex_cancel', sessionId: 'sess_cancel', prompt: 'SLOW_CANCEL', signal: abort.signal },
        () => {},
      );
      assert.equal(cancelRes.status, 'cancelled');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('AntigravityAdapter tracks external conversation_id for session continuation and streams tool events', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-agy-cont-'));
    const fakeAgy = path.join(tmpDir, 'agy');
    const argLog = path.join(tmpDir, 'agy-args.jsonl');

    fs.writeFileSync(
      fakeAgy,
      `#!/usr/bin/env node
import * as fs from 'node:fs';
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('1.5.23'); process.exit(0); }
if (args.includes('models')) { console.log('gemini-fixture'); process.exit(0); }
fs.appendFileSync(${JSON.stringify(argLog)}, JSON.stringify(args) + '\\n');
let input = '';
process.stdin.on('data', (c) => (input += c));
process.stdin.on('end', () => {
  console.log(JSON.stringify({ event: 'tool_call', name: 'read_file', arguments: { path: 'README.md' } }));
  console.log(JSON.stringify({ event: 'tool_result', name: 'read_file', arguments: { path: 'README.md' } }));
  console.log(JSON.stringify({ event: 'message', delta: 'Streamed chunk' }));
  console.log(JSON.stringify({
    event: 'result',
    result: {
      status: 'SUCCESS',
      conversation_id: 'agy_conv_real_42',
      structured_output: { text: 'Done', tool_calls: [{ name: 'read_file', arguments: '{"path":"README.md"}' }] }
    }
  }));
});
`,
      { mode: 0o755 },
    );

    try {
      const perms = new PermissionEngine(tmpDir, 'workspace-write');
      const agy = new AntigravityAdapter({
        workspaceDir: tmpDir,
        binaryPath: fakeAgy,
        permissions: perms,
      });

      assert.match(agy.getLoginInstructions().instructions, /acp --login/);

      const events: AgentEvent[] = [];
      const r1 = await agy.streamTask(
        { taskId: 'a1', sessionId: 'shellgpt_sess_1', prompt: 'Turn 1' },
        (ev) => events.push(ev),
      );
      assert.equal(r1.status, 'completed');
      assert.equal(r1.externalSessionRef, 'agy_conv_real_42');
      // Real-time tool events emitted once without post-turn duplication
      assert.equal(events.filter((e) => e.type === 'agent.tool.requested').length, 1);
      assert.equal(events.filter((e) => e.type === 'agent.tool.completed').length, 1);

      const r2 = await agy.streamTask(
        { taskId: 'a2', sessionId: 'shellgpt_sess_1', prompt: 'Turn 2' },
        () => {},
      );
      assert.equal(r2.status, 'completed');

      const recordedCalls = fs.readFileSync(argLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]);
      assert.equal(recordedCalls[0].includes('--conversation'), false, 'Turn 1 must not pass raw ShellGPT sessionId as --conversation');
      const convIdx = recordedCalls[1].indexOf('--conversation');
      assert.ok(convIdx >= 0 && recordedCalls[1][convIdx + 1] === 'agy_conv_real_42', 'Turn 2 must pass captured external conversation_id');

      await agy.dispose();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('HermesAdapter passes configured MCP servers to ACP session/new', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-hermes-mcp-'));
    const hermesHome = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-hh-'));
    fs.writeFileSync(path.join(hermesHome, 'config.yaml'), 'model: test\n', 'utf8');
    const seenNewParamsPath = path.join(tmpDir, 'session-new.json');
    const mockHermes = path.join(tmpDir, 'mock-hermes.mjs');
    fs.writeFileSync(
      mockHermes,
      `import * as fs from 'node:fs';
import * as readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
  if (msg.method === 'session/new') {
    fs.writeFileSync(${JSON.stringify(seenNewParamsPath)}, JSON.stringify(msg.params));
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'h_1' } });
  }
  if (msg.method === 'session/prompt') {
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn', output: 'ok' } });
  }
});`,
      'utf8',
    );

    try {
      const hermes = new HermesAdapter({
        workspaceDir: tmpDir,
        binaryPath: process.execPath,
        argsOverride: [mockHermes],
        hermesHome,
        mcpServers: [{ name: 'shellgpt', command: 'shellgpt', args: ['mcp', 'server'] }],
      });
      const res = await hermes.executeTask({ taskId: 'hm1', sessionId: 'hs1', prompt: 'check mcp' });
      assert.equal(res.status, 'completed');
      const captured = JSON.parse(fs.readFileSync(seenNewParamsPath, 'utf8'));
      assert.equal(captured.mcpServers[0].name, 'shellgpt');
    } finally {
      fs.rmSync(hermesHome, { recursive: true, force: true });
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
