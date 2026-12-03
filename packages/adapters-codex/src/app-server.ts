import * as crypto from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import {
  killProcessTree,
  captureWorkspaceSnapshot,
  diffWorkspaceSnapshots,
} from '@shellgpt/sandbox';
import type { PermissionEngine } from '@shellgpt/permissions';
import type { AgentEvent, TaskArtifact } from '@shellgpt/agents';

export interface CodexAppServerRunParams {
  taskId: string;
  sessionId: string;
  externalThreadId?: string;
  binaryPath: string;
  args?: string[];
  workspaceDir: string;
  env: NodeJS.ProcessEnv;
  prompt: string;
  systemInstructions?: string;
  model: string;
  sandboxMode: 'read-only' | 'workspace-write' | 'danger-full-access';
  readOnly?: boolean;
  permissions?: PermissionEngine;
  timeoutMs?: number;
  signal?: AbortSignal;
  onActiveProcess?: (child: ChildProcess | undefined) => void;
  onStreamEvent?: (event: { type: string; text?: string; raw: unknown }) => void;
  onAgentEvent?: (event: AgentEvent) => void;
}

export interface CodexAppServerRunResult {
  status: 'completed' | 'failed' | 'cancelled';
  threadId?: string;
  turnId?: string;
  responseText: string;
  filesModified: string[];
  commandsExecuted: string[];
  toolEvents: Array<{ name: string; args: Record<string, unknown> }>;
  artifacts: TaskArtifact[];
  capabilities: Record<string, unknown>;
  unknownEventsCount: number;
  usage: {
    inputTokens: number | 'unavailable';
    outputTokens: number | 'unavailable';
    measurementType: 'measured' | 'unavailable';
  };
  diagnostic?: string;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

function mapSandboxPolicy(
  mode: 'read-only' | 'workspace-write' | 'danger-full-access',
  workspaceDir: string,
): Record<string, unknown> {
  if (mode === 'read-only') {
    return { type: 'readOnly' };
  }
  if (mode === 'workspace-write') {
    return {
      type: 'workspaceWrite',
      writableRoots: [workspaceDir],
      networkAccess: false,
    };
  }
  return { type: 'dangerFullAccess' };
}

/**
 * Executes a Codex turn over the official `codex app-server` JSON-RPC 2.0 stdio protocol:
 * `initialize` -> `initialized` -> `thread/start|resume` -> `turn/start` -> streaming events
 * & permission-gated approval callbacks -> `turn/interrupt` on cancel -> clean shutdown.
 */
export async function executeCodexViaAppServer(
  params: CodexAppServerRunParams,
): Promise<CodexAppServerRunResult> {
  const startTime = Date.now();
  const now = () => new Date().toISOString();

  if (params.signal?.aborted) {
    return {
      status: 'cancelled',
      threadId: params.externalThreadId,
      responseText: '',
      filesModified: [],
      commandsExecuted: [],
      toolEvents: [],
      artifacts: [],
      capabilities: {},
      unknownEventsCount: 0,
      usage: { inputTokens: 'unavailable', outputTokens: 'unavailable', measurementType: 'unavailable' },
      diagnostic: 'Codex app-server task was aborted before startup.',
    };
  }

  const beforeSnap = captureWorkspaceSnapshot(params.workspaceDir);
  const spawnArgs = params.args && params.args.length > 0 ? params.args : ['app-server'];

  const child = spawn(params.binaryPath, spawnArgs, {
    cwd: params.workspaceDir,
    env: params.env,
    detached: process.platform !== 'win32',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  params.onActiveProcess?.(child);

  let nextId = 1;
  const pending = new Map<number, PendingRpc>();
  let lineBuf = '';
  let stderr = '';
  let threadId = params.externalThreadId;
  let turnId: string | undefined;
  let textOut = '';
  let unknownEventsCount = 0;
  let capabilities: Record<string, unknown> = {};
  const observedCommands: string[] = [];
  const toolEvents: Array<{ name: string; args: Record<string, unknown> }> = [];
  let tokenUsage: CodexAppServerRunResult['usage'] = {
    inputTokens: 'unavailable',
    outputTokens: 'unavailable',
    measurementType: 'unavailable',
  };

  let turnDoneResolve!: (outcome: { status: 'completed' | 'failed' | 'cancelled'; error?: string }) => void;
  const turnDonePromise = new Promise<{ status: 'completed' | 'failed' | 'cancelled'; error?: string }>(
    (resolve) => {
      turnDoneResolve = resolve;
    },
  );
  let turnDoneSettled = false;
  const finishTurn = (outcome: { status: 'completed' | 'failed' | 'cancelled'; error?: string }) => {
    if (turnDoneSettled) return;
    turnDoneSettled = true;
    turnDoneResolve(outcome);
  };

  const sendJson = (payload: Record<string, unknown>) => {
    if (child.stdin?.writable) {
      try {
        child.stdin.write(JSON.stringify(payload) + '\n');
      } catch {
        // Ignore write error during teardown
      }
    }
  };

  const callRpc = (
    method: string,
    rpcParams: Record<string, unknown>,
    timeoutMs = 20_000,
  ): Promise<unknown> => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Codex app-server RPC "${method}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      sendJson({ jsonrpc: '2.0', id, method, params: rpcParams });
    });
  };

  const handleApprovalRequest = async (
    rpcId: string | number,
    kind: 'command' | 'file',
    reqParams: Record<string, unknown>,
  ) => {
    let decision: 'accept' | 'decline' = 'decline';
    const target =
      kind === 'command'
        ? String(reqParams.command || reqParams.reason || reqParams.itemId || 'codex-command')
        : String(reqParams.grantRoot || reqParams.reason || reqParams.itemId || 'codex-file-change');

    if (!params.readOnly && params.permissions) {
      const classified =
        kind === 'command'
          ? params.permissions.classifyCommandRisk(target)
          : { category: 'write_file' as const, riskLevel: 'medium' as const };
      const perm = await params.permissions.checkPermission({
        id: `codex_srv_${crypto.randomUUID().slice(0, 8)}`,
        actor: 'codex',
        category: classified.category,
        target,
        description: `Codex app-server ${kind} approval: ${target}`,
        riskLevel: classified.riskLevel,
      });
      decision = perm.allowed ? 'accept' : 'decline';
      params.onAgentEvent?.({
        type: 'agent.permission.required',
        taskId: params.taskId,
        sessionId: params.sessionId,
        agentId: 'codex',
        timestamp: now(),
        permission: {
          id: `perm_${crypto.randomUUID().slice(0, 8)}`,
          taskId: params.taskId,
          actor: 'codex',
          category: classified.category,
          target,
          mode: params.permissions.getMode(),
          approved: perm.allowed,
          reason: perm.reason,
          timestamp: now(),
        },
      });
    }

    sendJson({
      jsonrpc: '2.0',
      id: rpcId,
      result: { decision },
    });
  };

  const handleMessage = async (rawLine: string) => {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(rawLine) as Record<string, unknown>;
    } catch {
      return;
    }

    // Response to a client->server RPC call
    if (msg.id !== undefined && !msg.method) {
      const numId = Number(msg.id);
      const waiter = pending.get(numId);
      if (!waiter) return;
      pending.delete(numId);
      clearTimeout(waiter.timer);
      if (msg.error) {
        const errObj = msg.error as { message?: string };
        waiter.reject(new Error(errObj.message || 'Codex app-server RPC error'));
      } else {
        waiter.resolve(msg.result);
      }
      return;
    }

    const method = typeof msg.method === 'string' ? msg.method : '';
    const p = (typeof msg.params === 'object' && msg.params !== null ? msg.params : {}) as Record<
      string,
      unknown
    >;

    // Server -> Client approval or other request (expects response)
    if (msg.id !== undefined && method) {
      if (
        method === 'item/commandExecution/requestApproval' ||
        method === 'execCommandApproval'
      ) {
        await handleApprovalRequest(msg.id as string | number, 'command', p);
        return;
      }
      if (
        method === 'item/fileChange/requestApproval' ||
        method === 'applyPatchApproval'
      ) {
        await handleApprovalRequest(msg.id as string | number, 'file', p);
        return;
      }
      // Safely decline unknown server requests without hanging the RPC peer
      unknownEventsCount += 1;
      sendJson({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32601, message: `Method "${method}" is not implemented by ShellGPT client.` },
      });
      return;
    }

    // Server -> Client notifications
    if (!method) return;

    if (method === 'thread/started') {
      const th = p.thread as { id?: string } | undefined;
      if (th?.id) threadId = th.id;
      return;
    }

    if (method === 'turn/started') {
      const tr = p.turn as { id?: string } | undefined;
      if (tr?.id) turnId = tr.id;
      return;
    }

    if (method === 'item/agentMessage/delta') {
      const delta = typeof p.delta === 'string' ? p.delta : '';
      if (delta) {
        textOut += delta;
        if (params.onStreamEvent) {
          params.onStreamEvent({ type: method, text: delta, raw: msg });
        } else {
          params.onAgentEvent?.({
            type: 'agent.message.delta',
            taskId: params.taskId,
            sessionId: params.sessionId,
            agentId: 'codex',
            timestamp: now(),
            deltaText: delta,
          });
        }
      }
      return;
    }

    if (method === 'item/commandExecution/outputDelta' || method === 'item/fileChange/outputDelta') {
      const delta = typeof p.delta === 'string' ? p.delta : undefined;
      params.onStreamEvent?.({ type: method, text: delta, raw: msg });
      return;
    }

    if (method === 'item/started' || method === 'item/completed') {
      const item = (p.item || {}) as Record<string, unknown>;
      const iType = String(item.type || '');
      if (iType === 'commandExecution' || iType === 'command_execution') {
        const command = String(item.command || '');
        if (method === 'item/completed' && command && !observedCommands.includes(command)) {
          observedCommands.push(command);
        }
        const args = { command, exit_code: item.exitCode ?? item.exit_code };
        toolEvents.push({ name: 'command_execution', args });
        params.onAgentEvent?.({
          type: method === 'item/started' ? 'agent.tool.started' : 'agent.tool.completed',
          taskId: params.taskId,
          sessionId: params.sessionId,
          agentId: 'codex',
          timestamp: now(),
          toolName: 'command_execution',
          toolArgs: args,
        });
      } else if (iType === 'fileChange' || iType === 'file_change') {
        const args = { changes: item.changes ?? [] };
        toolEvents.push({ name: 'file_change', args });
        params.onAgentEvent?.({
          type: method === 'item/started' ? 'agent.tool.started' : 'agent.tool.completed',
          taskId: params.taskId,
          sessionId: params.sessionId,
          agentId: 'codex',
          timestamp: now(),
          toolName: 'file_change',
          toolArgs: args,
        });
      } else if (iType === 'agentMessage' || iType === 'agent_message') {
        if (!textOut && typeof item.text === 'string') {
          textOut = item.text;
        }
      }
      return;
    }

    if (method === 'turn/completed') {
      const tr = (p.turn || {}) as {
        id?: string;
        status?: string;
        error?: { message?: string };
      };
      const u = (p.usage || {}) as { inputTokens?: number; outputTokens?: number; input_tokens?: number; output_tokens?: number };
      const inTok = u.inputTokens ?? u.input_tokens;
      const outTok = u.outputTokens ?? u.output_tokens;
      if (typeof inTok === 'number') {
        tokenUsage = {
          inputTokens: inTok,
          outputTokens: outTok ?? 0,
          measurementType: 'measured',
        };
      }
      if (tr.status === 'interrupted') {
        finishTurn({ status: 'cancelled', error: 'Turn interrupted' });
      } else if (tr.status === 'failed') {
        finishTurn({ status: 'failed', error: tr.error?.message || 'Codex turn failed' });
      } else {
        finishTurn({ status: 'completed' });
      }
      return;
    }

    // Safely count and ignore unknown protocol notifications
    unknownEventsCount += 1;
    params.onStreamEvent?.({ type: method, raw: msg });
  };

  child.stdout?.on('data', (chunk: Buffer) => {
    lineBuf += chunk.toString('utf8');
    const lines = lineBuf.split(/\r?\n/);
    lineBuf = lines.pop() ?? '';
    for (const line of lines) {
      if (line.trim()) void handleMessage(line.trim());
    }
  });

  child.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
  });

  child.stdin?.on('error', () => {
    // Ignore EPIPE during teardown
  });

  child.on('close', (code) => {
    if (lineBuf.trim()) void handleMessage(lineBuf.trim());
    for (const [, waiter] of pending.entries()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(`Codex app-server exited (code=${code ?? 'null'})`));
    }
    pending.clear();
    if (!turnDoneSettled) {
      finishTurn({
        status: params.signal?.aborted ? 'cancelled' : code === 0 ? 'completed' : 'failed',
        error: code === 0 ? undefined : stderr.trim() || `Codex app-server exited with code ${code ?? 1}`,
      });
    }
  });

  const onAbort = () => {
    if (threadId && turnId) {
      sendJson({
        jsonrpc: '2.0',
        id: nextId++,
        method: 'turn/interrupt',
        params: { threadId, turnId },
      });
    }
    setTimeout(() => killProcessTree(child, 'SIGKILL'), 150);
    finishTurn({ status: 'cancelled', error: 'Cancelled by user signal' });
  };
  params.signal?.addEventListener('abort', onAbort, { once: true });

  const overallTimer = setTimeout(() => {
    killProcessTree(child, 'SIGKILL');
    finishTurn({ status: 'failed', error: `Codex app-server timed out after ${params.timeoutMs ?? 120_000}ms` });
  }, params.timeoutMs ?? 120_000);

  try {
    const initResp = (await callRpc('initialize', {
      clientInfo: { name: 'ShellGPT', title: 'ShellGPT CLI', version: '1.0.0' },
      capabilities: { experimentalApi: false },
    })) as Record<string, unknown> | undefined;

    if (initResp && typeof initResp === 'object') {
      capabilities = initResp;
    }

    sendJson({ jsonrpc: '2.0', method: 'initialized', params: {} });

    const approvalPolicy = params.readOnly
      ? 'never'
      : params.permissions?.getMode() === 'trusted-automation'
        ? 'never'
        : 'on-request';

    if (threadId) {
      try {
        const res = (await callRpc('thread/resume', {
          threadId,
          cwd: params.workspaceDir,
          ...(params.model && params.model !== 'configured-default' ? { model: params.model } : {}),
          sandbox: params.sandboxMode,
          approvalPolicy,
        })) as { thread?: { id?: string } };
        if (res?.thread?.id) threadId = res.thread.id;
      } catch {
        threadId = undefined;
      }
    }

    if (!threadId) {
      const startRes = (await callRpc('thread/start', {
        cwd: params.workspaceDir,
        ...(params.model && params.model !== 'configured-default' ? { model: params.model } : {}),
        sandbox: params.sandboxMode,
        approvalPolicy,
        ...(params.systemInstructions ? { baseInstructions: params.systemInstructions } : {}),
      })) as { thread?: { id?: string } };
      if (!startRes?.thread?.id) {
        throw new Error('Codex app-server did not return a thread ID from thread/start.');
      }
      threadId = startRes.thread.id;
    }

    const turnResp = (await callRpc('turn/start', {
      threadId,
      input: [{ type: 'text', text: params.prompt }],
      cwd: params.workspaceDir,
      ...(params.model && params.model !== 'configured-default' ? { model: params.model } : {}),
      sandboxPolicy: mapSandboxPolicy(params.sandboxMode, params.workspaceDir),
      approvalPolicy,
    })) as { turn?: { id?: string } };
    if (turnResp?.turn?.id) turnId = turnResp.turn.id;

    const outcome = await turnDonePromise;

    // Graceful shutdown of stdio app-server child
    try {
      child.stdin?.end();
    } catch {
      // Ignore
    }
    killProcessTree(child, 'SIGTERM');

    const afterSnap = captureWorkspaceSnapshot(params.workspaceDir);
    const verifiedModifiedFiles = params.readOnly ? [] : diffWorkspaceSnapshots(beforeSnap, afterSnap);

    const artifacts: TaskArtifact[] = verifiedModifiedFiles.map((f) => ({
      id: `art_${crypto.randomUUID().slice(0, 8)}`,
      taskId: params.taskId,
      type: 'file',
      path: f,
      summary: `Verified file modification via Codex app-server (${Date.now() - startTime}ms): ${f}`,
      createdAt: now(),
    }));

    return {
      status: outcome.status,
      threadId,
      turnId,
      responseText: textOut,
      filesModified: verifiedModifiedFiles,
      commandsExecuted: observedCommands,
      toolEvents,
      artifacts,
      capabilities,
      unknownEventsCount,
      usage: tokenUsage,
      diagnostic: outcome.error,
    };
  } catch (err) {
    const cancelled = Boolean(params.signal?.aborted);
    killProcessTree(child, 'SIGKILL');
    return {
      status: cancelled ? 'cancelled' : 'failed',
      threadId,
      turnId,
      responseText: textOut,
      filesModified: [],
      commandsExecuted: observedCommands,
      toolEvents,
      artifacts: [],
      capabilities,
      unknownEventsCount,
      usage: tokenUsage,
      diagnostic: (err as Error).message || stderr.trim() || 'Codex app-server failed',
    };
  } finally {
    clearTimeout(overallTimer);
    params.signal?.removeEventListener('abort', onAbort);
    params.onActiveProcess?.(undefined);
    for (const [, waiter] of pending.entries()) {
      clearTimeout(waiter.timer);
    }
    pending.clear();
  }
}
