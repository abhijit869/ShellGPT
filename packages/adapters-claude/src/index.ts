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

export interface ClaudeAdapterStatus {
  enabled: boolean;
  installed: boolean;
  authenticated: boolean;
  symlinkPresent: boolean;
  version?: string;
  binaryPath?: string;
  symlinkTarget?: string;
  diagnostic: string;
}

/**
 * Optional Claude Code CLI adapter implementing the official `claude -p --output-format stream-json`
 * interface when installed and explicitly enabled (`agents.claude.enabled: true`).
 * Disabled by default; never requires Claude authentication for ordinary ShellGPT operation.
 */
export class ClaudeAdapter implements AgentRuntime {
  public readonly agentId = 'claude';
  private readonly enabled: boolean;
  private readonly workspaceDir: string;
  private readonly binaryHint: string;
  private readonly defaultModel: string;
  private readonly permissions?: PermissionEngine;
  private readonly sessions = new Map<string, AgentSession>();
  private readonly activeProcesses = new Map<string, ChildProcess>();

  constructor(
    options: {
      enabled?: boolean;
      workspaceDir?: string;
      binaryPath?: string;
      defaultModel?: string;
      permissions?: PermissionEngine;
    } = {},
  ) {
    this.enabled = options.enabled ?? false;
    this.workspaceDir = path.resolve(options.workspaceDir || process.cwd());
    this.binaryHint = process.env.CLAUDE_BIN || options.binaryPath || 'claude';
    this.defaultModel =
      process.env.CLAUDE_MODEL || options.defaultModel || 'configured-default';
    this.permissions = options.permissions;
  }

  public async initialize(): Promise<void> {
    // Inspection occurs on demand
  }

  public async checkAvailability(): Promise<{
    available: boolean;
    version?: string;
    binaryPath?: string;
    detail: string;
  }> {
    const status = this.getStatusSync();
    return {
      available: this.enabled && status.installed,
      version: status.version,
      binaryPath: status.binaryPath,
      detail: status.diagnostic,
    };
  }

  public async checkAuthentication(): Promise<{
    authenticated: boolean;
    method?: string;
    detail: string;
  }> {
    const status = this.getStatusSync();
    return {
      authenticated: status.authenticated,
      method: process.env.ANTHROPIC_API_KEY
        ? 'ANTHROPIC_API_KEY'
        : process.env.CLAUDE_CODE_OAUTH_TOKEN
          ? 'CLAUDE_CODE_OAUTH_TOKEN'
          : 'claude-cli',
      detail: status.diagnostic,
    };
  }

  public async getCapabilities(): Promise<AgentCapabilities> {
    const status = this.getStatusSync();
    return {
      agentId: this.agentId,
      displayName: 'Claude Code Adapter (Optional)',
      version: status.version,
      available: this.enabled && status.installed,
      authenticated: status.authenticated,
      supportsStreaming: true,
      supportsToolCalling: true,
      supportsSessions: true,
      supportsSubagentDelegation: false,
      supportedModels:
        this.defaultModel !== 'configured-default' ? [this.defaultModel] : [],
      specializations: ['coding', 'review'],
      diagnostic: status.diagnostic,
    };
  }

  public async createSession(
    options: {
      sessionId?: string;
      model?: string;
      workspaceDir?: string;
    } = {},
  ): Promise<AgentSession> {
    const now = new Date().toISOString();
    const session: AgentSession = {
      sessionId: options.sessionId || `claude_sess_${crypto.randomUUID().slice(0, 10)}`,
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
    killProcessTree(child, 'SIGKILL');
    this.activeProcesses.delete(taskId);
    return true;
  }

  public async dispose(): Promise<void> {
    for (const id of Array.from(this.activeProcesses.keys())) {
      this.cancelTask(id);
    }
  }

  public async shutdown(): Promise<void> {
    await this.dispose();
  }

  public async getStatus(): Promise<ClaudeAdapterStatus> {
    return this.getStatusSync();
  }

  public getStatusSync(): ClaudeAdapterStatus {
    const probed = inspectExecutable(this.binaryHint, [
      '/home/codespace/.local/bin/claude',
      '/usr/local/bin/claude',
    ]);

    if (!probed.discovered) {
      return {
        enabled: this.enabled,
        installed: false,
        authenticated: false,
        symlinkPresent: false,
        diagnostic: this.enabled
          ? 'Optional Claude Code CLI (claude) is enabled but not installed.'
          : 'Optional Claude Code adapter is not installed (disabled by default).',
      };
    }

    if (!probed.executable) {
      return {
        enabled: this.enabled,
        installed: false,
        authenticated: false,
        symlinkPresent: probed.symlinkPresent,
        binaryPath: probed.binaryPath,
        symlinkTarget: probed.symlinkTarget,
        diagnostic: probed.brokenSymlink
          ? `Claude Code symlink at ${probed.binaryPath} -> ${probed.symlinkTarget} (target unmounted in sandbox; enabled=${this.enabled}).`
          : `Claude Code binary at ${probed.binaryPath} is not executable (enabled=${this.enabled}).`,
      };
    }

    let version: string | undefined;
    try {
      version = execFileSync(probed.binaryPath!, ['--version'], {
        env: buildScopedEnv(),
        encoding: 'utf8',
        timeout: 4000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      version = undefined;
    }

    const claudeDir = path.join(os.homedir(), '.claude');
    const hasOauth =
      Boolean(process.env.ANTHROPIC_API_KEY) ||
      Boolean(process.env.CLAUDE_CODE_OAUTH_TOKEN) ||
      fs.existsSync(path.join(claudeDir, '.credentials.json'));

    return {
      enabled: this.enabled,
      installed: true,
      authenticated: hasOauth,
      symlinkPresent: probed.symlinkPresent,
      version,
      binaryPath: probed.binaryPath,
      symlinkTarget: probed.symlinkTarget,
      diagnostic: !this.enabled
        ? `Claude Code CLI installed at ${probed.binaryPath} (disabled by default; enable via agents.claude.enabled).`
        : hasOauth
          ? `Claude Code CLI (${version || 'detected'}) installed and authenticated.`
          : `Claude Code CLI (${version || 'detected'}) installed at ${probed.binaryPath}; run \`claude auth login\` or configure ANTHROPIC_API_KEY.`,
    };
  }

  public async executeTask(task: AgentTask): Promise<AgentResult> {
    return this.streamTask(task, () => {});
  }

  public async streamTask(
    task: AgentTask,
    onEvent: (event: AgentEvent) => void,
  ): Promise<AgentResult> {
    const startTime = Date.now();
    const now = () => new Date().toISOString();

    if (!this.enabled) {
      return {
        taskId: task.taskId,
        sessionId: task.sessionId,
        agentId: this.agentId,
        model: task.model || this.defaultModel,
        state: 'FAILED',
        status: 'failed',
        summary: 'Optional Claude Code adapter is disabled by default.',
        responseText: '',
        filesModified: [],
        commandsExecuted: [],
        testOutcomes: [],
        errors: [
          {
            code: 'DISABLED',
            message: 'Optional Claude Code adapter is disabled by default.',
            category: 'configuration',
            recoverable: false,
            timestamp: now(),
          },
        ],
        remainingIssues: ['Enable agents.claude.enabled=true to use the optional Claude Code adapter'],
        artifacts: [],
        toolEvents: [],
        delegationRequests: [],
        usage: { inputTokens: 'unavailable', outputTokens: 'unavailable', measurementType: 'unavailable' },
        durationMs: 0,
      };
    }

    if (task.signal?.aborted) {
      return {
        taskId: task.taskId,
        sessionId: task.sessionId,
        agentId: this.agentId,
        model: task.model || this.defaultModel,
        state: 'CANCELLED',
        status: 'cancelled',
        summary: 'Cancelled before Claude Code execution.',
        responseText: '',
        filesModified: [],
        commandsExecuted: [],
        testOutcomes: [],
        errors: [
          {
            code: 'CANCELLED',
            message: 'Task cancelled before execution',
            category: 'cancellation',
            recoverable: false,
            timestamp: now(),
          },
        ],
        remainingIssues: ['Task cancelled'],
        artifacts: [],
        toolEvents: [],
        delegationRequests: [],
        usage: { inputTokens: 'unavailable', outputTokens: 'unavailable', measurementType: 'unavailable' },
        durationMs: 0,
      };
    }

    const status = this.getStatusSync();
    if (!status.installed || !status.binaryPath) {
      return {
        taskId: task.taskId,
        sessionId: task.sessionId,
        agentId: this.agentId,
        model: task.model || this.defaultModel,
        state: 'FAILED',
        status: 'failed',
        summary: status.diagnostic,
        responseText: '',
        filesModified: [],
        commandsExecuted: [],
        testOutcomes: [],
        errors: [
          {
            code: 'UNAVAILABLE',
            message: status.diagnostic,
            category: 'runtime',
            recoverable: false,
            timestamp: now(),
          },
        ],
        remainingIssues: [status.diagnostic],
        artifacts: [],
        toolEvents: [],
        delegationRequests: [],
        usage: { inputTokens: 'unavailable', outputTokens: 'unavailable', measurementType: 'unavailable' },
        durationMs: Date.now() - startTime,
        diagnostic: status.diagnostic,
      };
    }

    const execWorkspace = task.workspaceDir || this.workspaceDir;
    const beforeSnap = captureWorkspaceSnapshot(execWorkspace);
    const permissionMode = task.readOnly
      ? 'plan'
      : this.permissions?.getMode() === 'trusted-automation'
        ? 'acceptEdits'
        : 'default';

    const args = [
      '-p',
      task.prompt,
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      permissionMode,
      ...(task.model && task.model !== 'configured-default' ? ['--model', task.model] : []),
      ...(task.systemInstructions ? ['--append-system-prompt', task.systemInstructions] : []),
    ];

    const scopedEnv: Record<string, string> = {};
    if (process.env.ANTHROPIC_API_KEY) scopedEnv.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
    if (process.env.CLAUDE_CODE_OAUTH_TOKEN) scopedEnv.CLAUDE_CODE_OAUTH_TOKEN = process.env.CLAUDE_CODE_OAUTH_TOKEN;
    const env = buildScopedEnv({
      allowedEnvNames: ['HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME'],
      scopedEnv,
      denyNetwork: this.permissions?.getMode() === 'sandbox',
    });

    onEvent({
      type: 'agent.started',
      taskId: task.taskId,
      sessionId: task.sessionId,
      agentId: this.agentId,
      timestamp: now(),
    });

    return new Promise<AgentResult>((resolve) => {
      const child = spawn(status.binaryPath!, args, {
        cwd: execWorkspace,
        env,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      this.activeProcesses.set(task.taskId, child);

      const onAbort = () => killProcessTree(child, 'SIGKILL');
      task.signal?.addEventListener('abort', onAbort, { once: true });

      const timer = setTimeout(() => {
        killProcessTree(child, 'SIGKILL');
      }, task.timeoutMs ?? 120000);

      let lineBuf = '';
      let stderr = '';
      let responseText = '';
      let externalSessionRef: string | undefined;

      const handleLine = (line: string) => {
        try {
          const ev = JSON.parse(line) as Record<string, unknown>;
          if (typeof ev.session_id === 'string') externalSessionRef = ev.session_id;
          if (typeof ev.result === 'string') {
            responseText = ev.result;
          } else if (typeof ev.delta === 'string') {
            responseText += ev.delta;
            onEvent({
              type: 'agent.message.delta',
              taskId: task.taskId,
              sessionId: task.sessionId,
              agentId: this.agentId,
              timestamp: now(),
              deltaText: ev.delta,
            });
          }
        } catch {
          // Ignore non-JSON lines
        }
      };

      child.stdout.on('data', (chunk: Buffer) => {
        lineBuf += chunk.toString('utf8');
        const lines = lineBuf.split(/\r?\n/);
        lineBuf = lines.pop() ?? '';
        for (const line of lines) {
          if (line.trim()) handleLine(line);
        }
      });

      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });

      child.on('close', (code) => {
        clearTimeout(timer);
        task.signal?.removeEventListener('abort', onAbort);
        this.activeProcesses.delete(task.taskId);
        if (lineBuf.trim()) handleLine(lineBuf);

        const afterSnap = captureWorkspaceSnapshot(execWorkspace);
        const filesModified = task.readOnly ? [] : diffWorkspaceSnapshots(beforeSnap, afterSnap);
        const cancelled = Boolean(task.signal?.aborted);
        const ok = !cancelled && code === 0;

        const result: AgentResult = {
          taskId: task.taskId,
          sessionId: task.sessionId,
          externalSessionRef,
          agentId: this.agentId,
          model: task.model || this.defaultModel,
          state: cancelled ? 'CANCELLED' : ok ? 'COMPLETED' : 'FAILED',
          status: cancelled ? 'cancelled' : ok ? 'completed' : 'failed',
          summary: responseText.slice(0, 300) || (ok ? 'Claude Code completed.' : stderr.trim().slice(0, 300)),
          responseText,
          filesModified,
          commandsExecuted: [],
          testOutcomes: [],
          errors: ok
            ? []
            : [
                {
                  code: cancelled ? 'CANCELLED' : 'CLAUDE_EXEC_ERROR',
                  message: cancelled ? 'Task cancelled' : stderr.trim() || `Exited with code ${code ?? 1}`,
                  category: cancelled ? 'cancellation' : 'runtime',
                  recoverable: !cancelled,
                  timestamp: now(),
                },
              ],
          remainingIssues: [],
          artifacts: [],
          toolEvents: [],
          delegationRequests: [],
          usage: { inputTokens: 'unavailable', outputTokens: 'unavailable', measurementType: 'unavailable' },
          durationMs: Date.now() - startTime,
          diagnostic: ok ? undefined : stderr.trim().slice(0, 300),
        };
        resolve(result);
      });

      child.on('error', (err) => {
        clearTimeout(timer);
        task.signal?.removeEventListener('abort', onAbort);
        this.activeProcesses.delete(task.taskId);
        resolve({
          taskId: task.taskId,
          sessionId: task.sessionId,
          agentId: this.agentId,
          model: task.model || this.defaultModel,
          state: 'FAILED',
          status: 'failed',
          summary: err.message,
          responseText: '',
          filesModified: [],
          commandsExecuted: [],
          testOutcomes: [],
          errors: [
            {
              code: 'CLAUDE_SPAWN_ERROR',
              message: err.message,
              category: 'runtime',
              recoverable: true,
              timestamp: now(),
            },
          ],
          remainingIssues: [err.message],
          artifacts: [],
          toolEvents: [],
          delegationRequests: [],
          usage: { inputTokens: 'unavailable', outputTokens: 'unavailable', measurementType: 'unavailable' },
          durationMs: Date.now() - startTime,
          diagnostic: err.message,
        });
      });
    });
  }
}
