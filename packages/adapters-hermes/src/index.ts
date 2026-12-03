import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import type { PermissionEngine } from '@shellgpt/permissions';
import {
  buildScopedEnv,
  killProcessTree,
  inspectExecutable,
  captureWorkspaceSnapshot,
  diffWorkspaceSnapshots,
} from '@shellgpt/sandbox';
import type {
  AgentCapabilities,
  AgentEvent,
  AgentResult,
  AgentRuntime,
  AgentSession,
  AgentTask,
} from '@shellgpt/agents';

export interface HermesAdapterStatus {
  installed: boolean;
  authenticated: boolean;
  binaryPath?: string;
  transport: 'acp-stdio' | 'unavailable';
  version?: string;
  diagnostic: string;
}

export interface HermesAdapterOptions {
  workspaceDir?: string;
  binaryPath?: string;
  argsOverride?: string[];
  defaultModel?: string;
  hermesHome?: string;
  permissions?: PermissionEngine;
  mcpServers?: Array<{
    name: string;
    command: string;
    args: string[];
    env?: Array<{ name: string; value: string }>;
  }>;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Managed Hermes Agent Adapter communicating exclusively over Hermes's official
 * ACP stdio JSON-RPC boundary (`hermes acp` / `python -m acp_adapter.entry`).
 * Does not vendor Hermes internals and never exposes network endpoints.
 */
export class HermesAdapter implements AgentRuntime {
  public readonly agentId = 'hermes';
  private readonly workspaceDir: string;
  private readonly binaryHint: string;
  private readonly argsOverride?: string[];
  private readonly defaultModel: string;
  private readonly hermesHome: string;
  private readonly permissions?: PermissionEngine;
  private readonly mcpServers: Array<{
    name: string;
    command: string;
    args: string[];
    env?: Array<{ name: string; value: string }>;
  }>;
  private readonly sessions = new Map<string, AgentSession>();
  private readonly activeProcesses = new Map<string, ChildProcess>();
  private readonly activeRemoteSessions = new Map<string, string>();
  private lastAgentCapabilities: Record<string, unknown> = {};

  constructor(options: HermesAdapterOptions = {}) {
    this.workspaceDir = path.resolve(options.workspaceDir || process.cwd());
    this.binaryHint = process.env.HERMES_BIN || options.binaryPath || 'hermes';
    this.argsOverride = options.argsOverride;
    this.defaultModel = process.env.HERMES_MODEL || options.defaultModel || 'hermes-configured';
    this.hermesHome = path.resolve(
      options.hermesHome || process.env.HERMES_HOME || path.join(os.homedir(), '.hermes'),
    );
    this.permissions = options.permissions;
    this.mcpServers = options.mcpServers || [];
  }

  public async initialize(): Promise<void> {
    // Discovery occurs lazily via checkAvailability()
  }

  private resolveLaunchCommand(): { command: string; args: string[]; found: boolean } {
    if (this.argsOverride && this.binaryHint) {
      return { command: this.binaryHint, args: this.argsOverride, found: true };
    }
    const candidates = [this.binaryHint, 'hermes-acp', 'hermes'];
    for (const bin of candidates) {
      const probed = inspectExecutable(bin);
      if (probed.executable && probed.binaryPath) {
        return {
          command: probed.binaryPath,
          args: bin.endsWith('hermes-acp') || probed.binaryPath.endsWith('hermes-acp') ? [] : ['acp'],
          found: true,
        };
      }
    }
    return { command: this.binaryHint, args: ['acp'], found: false };
  }

  public async getStatus(): Promise<HermesAdapterStatus> {
    const launch = this.resolveLaunchCommand();
    if (!launch.found) {
      return {
        installed: false,
        authenticated: false,
        transport: 'unavailable',
        diagnostic:
          'Hermes CLI (`hermes` / `hermes-acp`) is not installed in PATH. Install Hermes Agent or configure HERMES_BIN to enable managed ACP delegation.',
      };
    }

    let version: string | undefined;
    try {
      version = execFileSync(launch.command, ['--version'], {
        encoding: 'utf8',
        timeout: 3000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      version = undefined;
    }

    const hasEnv =
      fs.existsSync(path.join(this.hermesHome, '.env')) ||
      fs.existsSync(path.join(this.hermesHome, 'config.yaml'));
    return {
      installed: true,
      authenticated: hasEnv || Boolean(this.argsOverride),
      binaryPath: launch.command,
      transport: 'acp-stdio',
      version,
      diagnostic: hasEnv
        ? `Hermes ACP available at ${launch.command} (HERMES_HOME=${this.hermesHome}).`
        : `Hermes CLI detected at ${launch.command}, but ${this.hermesHome} has no config/credentials.`,
    };
  }

  public async checkAvailability(): Promise<{
    available: boolean;
    version?: string;
    binaryPath?: string;
    detail: string;
  }> {
    const st = await this.getStatus();
    return {
      available: st.installed,
      version: st.version,
      binaryPath: st.binaryPath,
      detail: st.diagnostic,
    };
  }

  public async checkAuthentication(): Promise<{
    authenticated: boolean;
    method?: string;
    detail: string;
  }> {
    const st = await this.getStatus();
    return {
      authenticated: st.authenticated,
      method: st.authenticated ? 'hermes-acp' : undefined,
      detail: st.diagnostic,
    };
  }

  public async getCapabilities(): Promise<AgentCapabilities> {
    const st = await this.getStatus();
    return {
      agentId: this.agentId,
      displayName: 'Hermes Agent (ACP Sidecar)',
      version: st.version,
      available: st.installed,
      authenticated: st.authenticated,
      supportsStreaming: true,
      supportsToolCalling: true,
      supportsSessions: true,
      supportsSubagentDelegation: false,
      supportedModels: st.installed ? [this.defaultModel] : [],
      specializations: ['research', 'coding', 'skills', 'memory', 'general'],
      diagnostic: st.diagnostic,
    };
  }

  public async createSession(options: {
    sessionId?: string;
    model?: string;
    workspaceDir?: string;
  } = {}): Promise<AgentSession> {
    const now = new Date().toISOString();
    const session: AgentSession = {
      sessionId: options.sessionId || `hermes_sess_${crypto.randomUUID().slice(0, 10)}`,
      agentId: this.agentId,
      workspaceDir: options.workspaceDir || this.workspaceDir,
      model: options.model || this.defaultModel,
      createdAt: now,
      updatedAt: now,
    };
    this.sessions.set(session.sessionId, session);
    return session;
  }

  public async resumeSession(sessionId: string): Promise<AgentSession | undefined> {
    return this.sessions.get(sessionId);
  }

  public cancelTask(taskId: string): boolean {
    const child = this.activeProcesses.get(taskId);
    if (!child) return false;
    const remoteSessionId = this.activeRemoteSessions.get(taskId);
    if (remoteSessionId && child.stdin?.writable) {
      try {
        child.stdin.write(
          JSON.stringify({
            jsonrpc: '2.0',
            method: 'session/cancel',
            params: { sessionId: remoteSessionId },
          }) + '\n',
        );
      } catch {
        // Ignore write error before forced termination
      }
    }
    killProcessTree(child, 'SIGKILL');
    this.activeProcesses.delete(taskId);
    this.activeRemoteSessions.delete(taskId);
    return true;
  }

  public async shutdown(): Promise<void> {
    await this.dispose();
  }

  public async dispose(): Promise<void> {
    for (const id of Array.from(this.activeProcesses.keys())) {
      this.cancelTask(id);
    }
  }

  public async executeTask(task: AgentTask): Promise<AgentResult> {
    return this.streamTask(task, () => {});
  }

  public async streamTask(
    task: AgentTask,
    onEvent: (event: AgentEvent) => void,
  ): Promise<AgentResult> {
    const startTime = Date.now();
    if (task.signal?.aborted) {
      return {
        taskId: task.taskId,
        sessionId: task.sessionId,
        agentId: this.agentId,
        model: task.model || this.defaultModel,
        state: 'CANCELLED',
        status: 'cancelled',
        summary: 'Cancelled before Hermes ACP start.',
        responseText: '',
        filesModified: [],
        commandsExecuted: [],
        testOutcomes: [],
        errors: [{ code: 'CANCELLED', message: 'Task cancelled before execution', category: 'cancellation', recoverable: false, timestamp: new Date().toISOString() }],
        remainingIssues: ['Task was cancelled'],
        artifacts: [],
        toolEvents: [],
        delegationRequests: [],
        usage: { inputTokens: 'unavailable', outputTokens: 'unavailable', measurementType: 'unavailable' },
        durationMs: 0,
      };
    }

    const launch = this.resolveLaunchCommand();
    if (!launch.found) {
      return {
        taskId: task.taskId,
        sessionId: task.sessionId,
        agentId: this.agentId,
        model: task.model || this.defaultModel,
        state: 'FAILED',
        status: 'failed',
        summary: 'Hermes CLI not installed.',
        responseText: '',
        filesModified: [],
        commandsExecuted: [],
        testOutcomes: [],
        errors: [{ code: 'UNAVAILABLE', message: 'Hermes binary not found', category: 'runtime', recoverable: false, timestamp: new Date().toISOString() }],
        remainingIssues: ['Install Hermes Agent to use the Hermes ACP runtime'],
        artifacts: [],
        toolEvents: [],
        delegationRequests: [],
        usage: { inputTokens: 'unavailable', outputTokens: 'unavailable', measurementType: 'unavailable' },
        durationMs: Date.now() - startTime,
        diagnostic: 'Hermes binary not found.',
      };
    }

    const childPerms = this.permissions
      ? this.permissions.deriveChildAgentPermissions(task.readOnly ? 'read-only' : undefined)
      : { effectiveMode: task.readOnly ? ('read-only' as const) : ('ask' as const), hermesMode: task.readOnly ? ('read-only' as const) : ('ask' as const) };

    const env = buildScopedEnv({
      scopedEnv: {
        HERMES_HOME: this.hermesHome,
        SHELLGPT_PERMISSION_MODE: childPerms.hermesMode,
      },
      denyNetwork: this.permissions?.getMode() === 'sandbox',
    });

    const execWorkspace = task.workspaceDir || this.workspaceDir;
    const beforeSnap = captureWorkspaceSnapshot(execWorkspace);

    const child = spawn(launch.command, launch.args, {
      cwd: execWorkspace,
      env,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.activeProcesses.set(task.taskId, child);

    let nextId = 1;
    const pending = new Map<number, PendingRpc>();
    let buffer = '';
    let stderr = '';
    let textOut = '';
    const existingSession = this.sessions.get(task.sessionId);
    let remoteSessionId = existingSession?.externalThreadId || task.sessionId;
    const toolEvents: Array<{ name: string; args: Record<string, unknown>; output?: string }> = [];

    const sendJson = (payload: Record<string, unknown>) => {
      if (child.stdin.writable) {
        child.stdin.write(JSON.stringify(payload) + '\n');
      }
    };

    const callRpc = (method: string, params: Record<string, unknown>, timeoutMs = 30000): Promise<unknown> => {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`Hermes ACP RPC "${method}" timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        sendJson({ jsonrpc: '2.0', id, method, params });
      });
    };

    const onAbort = () => {
      if (remoteSessionId) {
        sendJson({
          jsonrpc: '2.0',
          method: 'session/cancel',
          params: { sessionId: remoteSessionId },
        });
      }
      killProcessTree(child, 'SIGKILL');
    };
    task.signal?.addEventListener('abort', onAbort, { once: true });

    const timeoutTimer = setTimeout(() => {
      killProcessTree(child, 'SIGKILL');
    }, task.timeoutMs ?? 120000);

    const handleLine = async (line: string) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }

      // Response to our RPC request
      if (typeof msg.id === 'number' && !msg.method) {
        const waiter = pending.get(msg.id);
        if (!waiter) return;
        pending.delete(msg.id);
        clearTimeout(waiter.timer);
        if (msg.error) {
          const errObj = msg.error as { message?: string };
          waiter.reject(new Error(errObj.message || 'Hermes ACP error'));
        } else {
          waiter.resolve(msg.result);
        }
        return;
      }

      // Server-initiated notification (session/update)
      if (msg.method === 'session/update') {
        const p = (msg.params || {}) as Record<string, unknown>;
        const update = (p.update || p) as Record<string, unknown>;
        const kind = String(update.sessionUpdate || update.type || '');
        if (kind === 'agent_message_chunk') {
          const content = update.content as { text?: string } | undefined;
          const chunkText = typeof content?.text === 'string' ? content.text : typeof update.text === 'string' ? update.text : '';
          if (chunkText) {
            textOut += chunkText;
            onEvent({
              type: 'agent.message.delta',
              taskId: task.taskId,
              sessionId: task.sessionId,
              agentId: this.agentId,
              timestamp: new Date().toISOString(),
              deltaText: chunkText,
            });
          }
        } else if (kind === 'tool_call' || kind === 'tool_call_update') {
          const name = String(update.title || update.name || 'tool');
          const args = (update.rawInput as Record<string, unknown>) || {};
          toolEvents.push({ name, args, output: typeof update.status === 'string' ? update.status : undefined });
          onEvent({
            type: kind === 'tool_call' ? 'agent.tool.started' : 'agent.tool.completed',
            taskId: task.taskId,
            sessionId: task.sessionId,
            agentId: this.agentId,
            timestamp: new Date().toISOString(),
            toolName: name,
            toolArgs: args,
          });
        }
        return;
      }

      // Server-initiated permission request routed strictly through ShellGPT PermissionEngine
      if (msg.method === 'session/request_permission' && msg.id !== undefined) {
        const p = (msg.params || {}) as Record<string, unknown>;
        const toolCall = (p.toolCall || {}) as Record<string, unknown>;
        const target = String(toolCall.title || toolCall.kind || 'hermes-tool');
        let allow = false;
        if (!task.readOnly && this.permissions) {
          const classified = this.permissions.classifyCommandRisk(target);
          const decision = await this.permissions.checkPermission({
            id: `hermes_${crypto.randomUUID().slice(0, 8)}`,
            actor: 'hermes',
            category: classified.category,
            target,
            description: `Hermes ACP tool approval for "${target}"`,
            riskLevel: classified.riskLevel,
          });
          allow = decision.allowed;
        }
        sendJson({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            outcome: {
              outcome: allow ? 'selected' : 'cancelled',
              ...(allow ? { optionId: 'allow-once' } : {}),
            },
          },
        });
      }
    };

    child.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (line.trim()) void handleLine(line.trim());
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.stdin.on('error', () => {
      // Ignore EPIPE during teardown
    });

    try {
      onEvent({
        type: 'agent.started',
        taskId: task.taskId,
        sessionId: task.sessionId,
        agentId: this.agentId,
        timestamp: new Date().toISOString(),
      });

      const initResp = (await callRpc('initialize', {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: { name: 'ShellGPT', version: '1.0.0' },
      })) as { agentCapabilities?: Record<string, unknown> } | undefined;

      this.lastAgentCapabilities = initResp?.agentCapabilities || {};
      const supportsLoadSession = Boolean(this.lastAgentCapabilities.loadSession);
      let sessionEstablished = false;

      if (supportsLoadSession && existingSession?.externalThreadId) {
        try {
          await callRpc('session/load', {
            sessionId: existingSession.externalThreadId,
            cwd: execWorkspace,
            mcpServers: task.allowSubagentDelegation === false ? [] : this.mcpServers,
          });
          remoteSessionId = existingSession.externalThreadId;
          sessionEstablished = true;
        } catch {
          sessionEstablished = false;
        }
      }

      if (!sessionEstablished) {
        const sessResp = (await callRpc('session/new', {
          cwd: execWorkspace,
          mcpServers: task.allowSubagentDelegation === false ? [] : this.mcpServers,
        })) as { sessionId?: string };
        if (sessResp?.sessionId) {
          remoteSessionId = sessResp.sessionId;
        }
      }
      this.activeRemoteSessions.set(task.taskId, remoteSessionId);
      if (existingSession) {
        existingSession.externalThreadId = remoteSessionId;
        existingSession.updatedAt = new Date().toISOString();
      }

      const fullPrompt = [
        task.systemInstructions ? `[ShellGPT Instructions]\n${task.systemInstructions}` : '',
        task.readOnly ? '[Constraint] Read-only mode: do not modify files or execute mutating commands.' : '',
        task.prompt,
      ]
        .filter(Boolean)
        .join('\n\n');

      const promptResp = (await callRpc(
        'session/prompt',
        {
          sessionId: remoteSessionId,
          prompt: [{ type: 'text', text: fullPrompt }],
        },
        task.timeoutMs ?? 120000,
      )) as { stopReason?: string; output?: string };

      if (!textOut && typeof promptResp?.output === 'string') {
        textOut = promptResp.output;
      }

      // Clean shutdown
      killProcessTree(child, 'SIGTERM');
      const afterSnap = captureWorkspaceSnapshot(execWorkspace);
      const verifiedModifiedFiles = task.readOnly ? [] : diffWorkspaceSnapshots(beforeSnap, afterSnap);

      return {
        taskId: task.taskId,
        sessionId: task.sessionId,
        externalSessionRef: remoteSessionId,
        agentId: this.agentId,
        model: task.model || this.defaultModel,
        state: 'COMPLETED',
        status: 'completed',
        summary: textOut.slice(0, 500) || 'Hermes ACP turn completed.',
        responseText: textOut,
        filesModified: verifiedModifiedFiles,
        commandsExecuted: [],
        testOutcomes: [],
        errors: [],
        remainingIssues: [],
        artifacts: [],
        toolEvents,
        delegationRequests: [],
        usage: { inputTokens: 'unavailable', outputTokens: 'unavailable', measurementType: 'unavailable' },
        durationMs: Date.now() - startTime,
        diagnostic: `Completed via Hermes ACP session ${remoteSessionId}`,
      };
    } catch (err) {
      const cancelled = Boolean(task.signal?.aborted);
      killProcessTree(child, 'SIGKILL');
      const errMsg = (err as Error).message || String(err);
      return {
        taskId: task.taskId,
        sessionId: task.sessionId,
        externalSessionRef: remoteSessionId,
        agentId: this.agentId,
        model: task.model || this.defaultModel,
        state: cancelled ? 'CANCELLED' : 'FAILED',
        status: cancelled ? 'cancelled' : 'failed',
        summary: cancelled ? 'Hermes ACP task cancelled.' : `Hermes ACP failed: ${errMsg}`,
        responseText: textOut,
        filesModified: [],
        commandsExecuted: [],
        testOutcomes: [],
        errors: [
          {
            code: cancelled ? 'CANCELLED' : 'ACP_ERROR',
            message: errMsg,
            category: cancelled ? 'cancellation' : 'runtime',
            recoverable: !cancelled,
            timestamp: new Date().toISOString(),
          },
        ],
        remainingIssues: [errMsg],
        artifacts: [],
        toolEvents,
        delegationRequests: [],
        usage: { inputTokens: 'unavailable', outputTokens: 'unavailable', measurementType: 'unavailable' },
        durationMs: Date.now() - startTime,
        diagnostic: stderr.trim() || errMsg,
      };
    } finally {
      clearTimeout(timeoutTimer);
      task.signal?.removeEventListener('abort', onAbort);
      for (const [, waiter] of pending.entries()) {
        clearTimeout(waiter.timer);
      }
      pending.clear();
      this.activeProcesses.delete(task.taskId);
      this.activeRemoteSessions.delete(task.taskId);
    }
  }
}
