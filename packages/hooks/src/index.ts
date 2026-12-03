import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import type { PermissionEngine } from '@shellgpt/permissions';
import { runSandboxedProcess } from '@shellgpt/sandbox';

export type HookEventName =
  | 'SessionStart'
  | 'UserPromptReceived'
  | 'PreInvocation'
  | 'PostInvocation'
  | 'BeforeToolExecution'
  | 'PreToolUse'
  | 'AfterToolExecution'
  | 'PostToolUse'
  | 'BeforeFileEdit'
  | 'AfterFileEdit'
  | 'PermissionRequest'
  | 'AgentDispatched'
  | 'AgentCompleted'
  | 'VerificationCompleted'
  | 'SessionStopped'
  | 'Stop';

export interface HookHandlerSpec {
  type?: 'command';
  command: string;
  timeout?: number; // seconds, default 30
  trusted?: boolean;
}

export interface HookMatcherGroup {
  matcher?: string;
  hooks: HookHandlerSpec[];
}

export interface NamedHookConfig {
  enabled?: boolean;
  trusted?: boolean;
  [event: string]: unknown;
}

export interface HookExecutionPayload {
  conversationId: string;
  workspacePaths: string[];
  modelName: string;
  hookEventName: HookEventName;
  cwd: string;
  lastUserInput?: string;
  toolCall?: {
    id: string;
    name: string;
    args: Record<string, unknown>;
  };
  stepIdx?: number;
  error?: string;
  agent?: string;
}

export interface HookExecutionResult {
  hookName: string;
  event: HookEventName;
  decision?: 'allow' | 'deny' | 'ask' | 'force_ask' | 'continue';
  reason?: string;
  overwrite?: Record<string, unknown>;
  injectSteps?: Array<Record<string, unknown>>;
  terminationBehavior?: '' | 'terminate' | 'force_continue';
  timedOut?: boolean;
  cancelled?: boolean;
  error?: string;
}

function computeHookDigest(cfg: NamedHookConfig): string {
  const normalized: Record<string, unknown> = {};
  for (const key of Object.keys(cfg).sort()) {
    if (key === 'trusted') continue;
    normalized[key] = cfg[key];
  }
  return crypto.createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

export class HookEngine {
  private readonly workspaceDir: string;
  private readonly permissions?: PermissionEngine;
  private readonly hooks = new Map<
    string,
    { config: NamedHookConfig; baseDir: string; sha256: string; sourceFile?: string }
  >();
  private requireExplicitTrust = true;
  private readonly trustedHookHashes = new Map<string, string>(); // hookName -> approved sha256

  constructor(
    workspaceDir: string = process.cwd(),
    requireExplicitTrust = true,
    permissions?: PermissionEngine,
  ) {
    this.workspaceDir = path.resolve(workspaceDir);
    this.requireExplicitTrust = requireExplicitTrust;
    this.permissions = permissions;
    this.loadConfigs();
  }

  private readHookConfigNoFollow(file: string): Record<string, NamedHookConfig> | undefined {
    if (!fs.existsSync(file) || fs.lstatSync(file).isSymbolicLink()) return undefined;
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.size > 256 * 1024) return undefined;
      return JSON.parse(fs.readFileSync(fd, 'utf8')) as Record<string, NamedHookConfig>;
    } finally {
      fs.closeSync(fd);
    }
  }

  public loadConfigs(): void {
    this.hooks.clear();
    this.trustedHookHashes.clear();
    const candidates = [
      path.join(this.workspaceDir, '.agents', 'hooks.json'),
      path.join(this.workspaceDir, '.shellgpt', 'hooks.json'),
    ];

    for (const file of candidates) {
      try {
        const raw = this.readHookConfigNoFollow(file);
        if (!raw) continue;
        for (const [name, cfg] of Object.entries(raw)) {
          this.hooks.set(name, {
            config: cfg,
            baseDir: path.dirname(file),
            sha256: computeHookDigest(cfg),
            sourceFile: file,
          });
        }
      } catch {
        // Ignore invalid hooks.json
      }
    }
  }

  public registerHook(
    name: string,
    config: NamedHookConfig,
    options: { trusted?: boolean; baseDir?: string } = {},
  ): void {
    const sha256 = computeHookDigest(config);
    this.hooks.set(name, {
      config,
      baseDir: options.baseDir || this.workspaceDir,
      sha256,
    });
    this.trustedHookHashes.delete(name);
    if (options.trusted) {
      this.trustedHookHashes.set(name, sha256);
    }
  }

  public trustHook(name: string): boolean {
    const entry = this.hooks.get(name);
    if (!entry) return false;
    this.trustedHookHashes.set(name, entry.sha256);
    return true;
  }

  public trustHookWithDigest(name: string, expectedSha256: string): boolean {
    const entry = this.hooks.get(name);
    if (!entry || entry.sha256 !== expectedSha256) return false;
    this.trustedHookHashes.set(name, entry.sha256);
    return true;
  }

  public getHookDigest(name: string): string | undefined {
    return this.hooks.get(name)?.sha256;
  }

  public untrustHook(name: string): void {
    this.trustedHookHashes.delete(name);
  }

  public isHookTrusted(name: string): boolean {
    const entry = this.hooks.get(name);
    if (!entry) return false;
    return this.trustedHookHashes.get(name) === entry.sha256;
  }

  public setHookEnabled(name: string, enabled: boolean): boolean {
    const entry = this.hooks.get(name);
    if (!entry) return false;
    entry.config.enabled = enabled;
    return true;
  }

  public listHooks(): Array<{
    name: string;
    enabled: boolean;
    trusted: boolean;
    sha256: string;
    events: string[];
  }> {
    const list: Array<{
      name: string;
      enabled: boolean;
      trusted: boolean;
      sha256: string;
      events: string[];
    }> = [];
    for (const [name, entry] of this.hooks.entries()) {
      const events = Object.keys(entry.config).filter(
        (k) => k !== 'enabled' && k !== 'trusted',
      );
      list.push({
        name,
        enabled: entry.config.enabled !== false,
        trusted: this.isHookTrusted(name),
        sha256: entry.sha256,
        events,
      });
    }
    return list;
  }

  private matchesTool(matcher: string | undefined, toolName: string | undefined): boolean {
    if (!matcher || matcher === '*') return true;
    if (!toolName) return false;
    try {
      const rx = new RegExp(`^(?:${matcher})$`, 'i');
      return rx.test(toolName);
    } catch {
      return matcher === toolName;
    }
  }

  public async emit(
    event: HookEventName,
    payload: Omit<HookExecutionPayload, 'hookEventName'>,
    signal?: AbortSignal,
  ): Promise<HookExecutionResult[]> {
    signal?.throwIfAborted();
    const results: HookExecutionResult[] = [];
    const aliasEvents: HookEventName[] = [event];
    if (event === 'BeforeToolExecution') aliasEvents.push('PreToolUse');
    if (event === 'PreToolUse') aliasEvents.push('BeforeToolExecution');
    if (event === 'AfterToolExecution') aliasEvents.push('PostToolUse');
    if (event === 'PostToolUse') aliasEvents.push('AfterToolExecution');
    if (event === 'UserPromptReceived') aliasEvents.push('PreInvocation');
    if (event === 'SessionStopped') aliasEvents.push('Stop');

    for (const [hookName, entry] of this.hooks.entries()) {
      if (signal?.aborted) break;
      const { config, baseDir } = entry;
      if (config.enabled === false) continue;

      if (this.requireExplicitTrust && !this.isHookTrusted(hookName)) {
        results.push({
          hookName,
          event,
          error: `Skipped untrusted hook "${hookName}" (sha256=${entry.sha256.slice(0, 12)}). Trust it explicitly before execution.`,
        });
        continue;
      }

      // Re-verify disk-backed hooks at execution time with O_NOFOLLOW to defeat post-approval TOCTOU swaps.
      if (entry.sourceFile) {
        let verifiedOnDisk = false;
        try {
          const diskRaw = this.readHookConfigNoFollow(entry.sourceFile);
          const diskCfg = diskRaw?.[hookName];
          if (diskCfg) {
            const diskDigest = computeHookDigest(diskCfg);
            if (diskDigest === entry.sha256 && (!this.requireExplicitTrust || this.trustedHookHashes.get(hookName) === diskDigest)) {
              verifiedOnDisk = true;
            }
          }
        } catch {
          verifiedOnDisk = false;
        }
        if (!verifiedOnDisk) {
          this.trustedHookHashes.delete(hookName);
          results.push({
            hookName,
            event,
            decision: 'deny',
            error: `Blocked hook "${hookName}": disk configuration modified or missing since digest verification (TOCTOU guard).`,
          });
          continue;
        }
      }

      for (const evName of aliasEvents) {
        const rawEntries = config[evName];
        if (!Array.isArray(rawEntries)) continue;

        for (const item of rawEntries) {
          if (item && typeof item === 'object' && 'hooks' in item) {
            const group = item as HookMatcherGroup;
            if (!this.matchesTool(group.matcher, payload.toolCall?.name)) continue;
            for (const handler of group.hooks || []) {
              results.push(
                await this.runCommandHandler(
                  hookName,
                  event,
                  handler,
                  baseDir,
                  { ...payload, hookEventName: event },
                  signal,
                ),
              );
            }
          } else if (item && typeof item === 'object' && 'command' in item) {
            const handler = item as HookHandlerSpec;
            results.push(
              await this.runCommandHandler(
                hookName,
                event,
                handler,
                baseDir,
                { ...payload, hookEventName: event },
                signal,
              ),
            );
          }
        }
      }
    }

    return results;
  }

  private async runCommandHandler(
    hookName: string,
    event: HookEventName,
    handler: HookHandlerSpec,
    baseDir: string,
    payload: HookExecutionPayload,
    signal?: AbortSignal,
  ): Promise<HookExecutionResult> {
    if (signal?.aborted) {
      return {
        hookName,
        event,
        cancelled: true,
        error: `Hook "${hookName}" cancelled before execution.`,
      };
    }

    if (this.permissions) {
      if (this.permissions.getMode() === 'read-only') {
        return {
          hookName,
          event,
          decision: 'deny',
          error: `Hook "${hookName}" blocked in read-only permission mode.`,
        };
      }
      const perm = await this.permissions.checkPermission({
        id: `hook_${crypto.randomUUID().slice(0, 8)}`,
        actor: `hook:${hookName}`,
        category: 'shell_command',
        target: handler.command,
        description: `Execute approved hook "${hookName}" for ${event}: ${handler.command}`,
        riskLevel: 'medium',
      });
      if (!perm.allowed) {
        return {
          hookName,
          event,
          decision: perm.decision === 'deny' ? 'deny' : 'ask',
          error: `Hook "${hookName}" denied by permission policy (${perm.reason}).`,
        };
      }
    }

    const timeoutMs = (handler.timeout ?? 30) * 1000;
    const shellBin = process.platform === 'win32' ? 'cmd.exe' : '/bin/sh';
    const shellArgs =
      process.platform === 'win32'
        ? ['/d', '/s', '/c', handler.command]
        : ['-c', handler.command];

    const res = await runSandboxedProcess({
      command: shellBin,
      args: shellArgs,
      cwd: baseDir,
      workspaceRoot: this.workspaceDir,
      timeoutMs,
      signal,
      sandboxMode: this.permissions?.getMode() === 'sandbox' ? 'strict' : 'restricted',
      networkPolicy: this.permissions?.getNetworkPolicy().policy ?? 'deny',
      stdinData: JSON.stringify(payload) + '\n',
    });

    if (res.cancelled) {
      return {
        hookName,
        event,
        cancelled: true,
        error: `Hook "${hookName}" cancelled.`,
      };
    }
    if (res.timedOut) {
      return {
        hookName,
        event,
        timedOut: true,
        error: `Hook "${hookName}" timed out after ${handler.timeout ?? 30}s`,
      };
    }
    try {
      const parsed = res.stdout.trim()
        ? (JSON.parse(res.stdout.trim()) as Record<string, unknown>)
        : {};
      return {
        hookName,
        event,
        decision: parsed.decision as HookExecutionResult['decision'],
        reason: typeof parsed.reason === 'string' ? parsed.reason : undefined,
        overwrite:
          parsed.overwrite && typeof parsed.overwrite === 'object'
            ? (parsed.overwrite as Record<string, unknown>)
            : undefined,
        injectSteps: Array.isArray(parsed.injectSteps)
          ? (parsed.injectSteps as Array<Record<string, unknown>>)
          : undefined,
        terminationBehavior:
          typeof parsed.terminationBehavior === 'string'
            ? (parsed.terminationBehavior as HookExecutionResult['terminationBehavior'])
            : undefined,
      };
    } catch {
      return {
        hookName,
        event,
        error: res.stderr.trim() || 'Hook returned non-JSON output',
      };
    }
  }
}
