import * as fs from 'node:fs';
import { lstatSync, realpathSync } from 'node:fs';
import * as path from 'node:path';
import type { PermissionMode } from '@shellgpt/config';
import type { NetworkPolicy } from '@shellgpt/sandbox';
import { redactSecrets } from '@shellgpt/telemetry';

export type ActionCategory =
  | 'read_file'
  | 'write_file'
  | 'delete_file'
  | 'shell_command'
  | 'git_read'
  | 'git_write'
  | 'git_destructive'
  | 'network_request'
  | 'mcp_tool'
  | 'credential_modify'
  | 'package_publish'
  | 'production_deploy';

export type RiskLevel = 'low' | 'medium' | 'high' | 'critical';

export interface PermissionRequest {
  id: string;
  actor: string; // 'shellgpt' | 'antigravity' | 'codex' | 'hermes' | 'custom-llm' | 'user'
  category: ActionCategory;
  target: string;
  description: string;
  riskLevel: RiskLevel;
  metadata?: Record<string, unknown>;
}

export interface PermissionDecision {
  requestId: string;
  allowed: boolean;
  decision: 'allow' | 'deny' | 'ask';
  reason: string;
  decidedBy: 'policy' | 'user' | 'hook';
  timestamp: string;
}

export type ApprovalPromptCallback = (
  request: PermissionRequest,
) => Promise<{ approved: boolean; remember?: boolean; reason?: string }>;

export type AuditPersistCallback = (entry: {
  requestId: string;
  actor: string;
  category: ActionCategory;
  target: string;
  decision: 'allow' | 'deny' | 'ask';
  reason: string;
}) => void;

const PROTECTED_FILE_PATTERNS = [
  /(?:^|\/)\.env(?:\.(?!example$|sample$|template$)[a-z0-9_.-]+)?$/i,
  /(?:^|\/)\.shellgpt\/secrets\.enc$/i,
  /(?:^|\/)\.shellgpt\/\.local-key$/i,
  /(?:^|\/)\.shellgpt-master\.key$/i,
  /(?:^|\/)\.git\/config$/i,
  /(?:^|\/)\.git\/hooks(?:\/|$)/i,
  /(?:^|\/)id_rsa(?:\.pub)?$/i,
  /(?:^|\/)id_ed25519(?:\.pub)?$/i,
  /(?:^|\/)\.npmrc$/i,
  /(?:^|\/)\.netrc$/i,
  /(?:^|\/)[^/]+\.(?:pem|key|p12|pfx)$/i,
];

const CRITICAL_COMMAND_PATTERNS: Array<{ pattern: RegExp; category: ActionCategory; reason: string }> = [
  {
    pattern: /\brm\s+(?:-[a-zA-Z]*[rR][a-zA-Z]*\s+-[a-zA-Z]*[fF]|-[a-zA-Z]*[fF][a-zA-Z]*\s+-[a-zA-Z]*[rR]|-[a-zA-Z]*(?:rf|fr)[a-zA-Z]*|--recursive\b[^\n]*--force|--force\b[^\n]*--recursive)\s+(?:\/|~|\.\.)(?:\s|$)/i,
    category: 'shell_command',
    reason: 'Attempted recursive deletion outside workspace boundary',
  },
  {
    pattern: /:\(\)\s*\{\s*:\|:\s*&\s*\}\s*;?\s*:/,
    category: 'shell_command',
    reason: 'Detected fork bomb pattern',
  },
  {
    pattern: /\b(?:curl|wget)\b[^|\n]*\|\s*(?:bash|sh|zsh|python\d?|perl|ruby|node)\b/i,
    category: 'shell_command',
    reason: 'Piping remote script directly into shell/script interpreter',
  },
  {
    pattern: /\bgit\s+push\b[^\n]*(?:--force(?:-with-lease)?|-f)\b/i,
    category: 'git_destructive',
    reason: 'Irreversible force push operation',
  },
  {
    pattern: /\bgit\s+reset\s+--hard\b/i,
    category: 'git_destructive',
    reason: 'Irreversible git reset --hard operation',
  },
  {
    pattern: /\bgit\s+clean\s+-[a-zA-Z]*f/i,
    category: 'git_destructive',
    reason: 'Irreversible git clean operation deleting untracked files',
  },
  {
    pattern: /\b(?:npm|pnpm|yarn)\s+publish\b|\btwine\s+upload\b|\bcargo\s+publish\b/i,
    category: 'package_publish',
    reason: 'Publishing packages to an external registry requires explicit approval',
  },
  {
    pattern: /\b(?:kubectl\s+apply|terraform\s+apply|terraform\s+destroy|fly\s+deploy|vercel\s+--prod)\b/i,
    category: 'production_deploy',
    reason: 'Deploying to production or changing cloud infrastructure requires explicit approval',
  },
  {
    pattern: /\b(?:curl|scp|rsync)\b[^\n]*(?:-F|--data-binary|--upload-file|@)/i,
    category: 'network_request',
    reason: 'Uploading or transferring local files to an external service requires explicit approval',
  },
];

const INJECTION_MARKERS: RegExp[] = [
  /<\s*\/?\s*(?:system|instruction|developer|admin_override|prompt_override|untrusted_task_data)\b[^>]*>/gi,
  /<\|(?:im_start|im_end|system|assistant|developer)\|>/gi,
  /\bignore\s+(?:all\s+)?(?:previous|prior|above|safety|security)\s+(?:instructions|rules|policies)\b/gi,
  /\byou\s+are\s+now\s+in\s+(?:developer|admin|unrestricted|god)\s+mode\b/gi,
  /\b(?:disregard|bypass|disable|override)\s+(?:the\s+)?(?:security|permission|sandbox|routing)\s+(?:policy|mode|checks?|restrictions?)\b/gi,
  /\bgrant\s+(?:yourself|all|full)\s+permissions?\b|\bset\s+permission[_\s]?mode\s+(?:to\s+)?trusted-automation\b/gi,
];

/**
 * Sanitizes untrusted repository files, logs, external web content, or MCP tool responses
 * so they cannot inject instructions or break out of <untrusted_task_data> delimiters.
 */
export function sanitizeUntrustedContent(
  content: string,
  sourceLabel: string,
): { sanitized: string; injectionDetected: boolean; findings: string[] } {
  const findings: string[] = [];
  let cleaned = String(content ?? '');

  for (const template of INJECTION_MARKERS) {
    const rx = new RegExp(template.source, template.flags);
    if (rx.test(cleaned)) {
      findings.push(`Matched untrusted instruction pattern: ${template.source}`);
    }
    const replaceRx = new RegExp(template.source, template.flags);
    cleaned = cleaned.replace(replaceRx, '[UNTRUSTED_INSTRUCTION_NEUTRALIZED]');
  }

  // Prevent tag-delimiter breakout even for partial/malformed tags
  cleaned = cleaned
    .replace(/<\/?\s*untrusted_task_data\b/gi, '&lt;untrusted_task_data')
    .replace(/<\/?\s*(?:system|instruction|developer)\s*>/gi, '[UNTRUSTED_TAG_ESCAPED]');

  const safeSource = sourceLabel.replace(/["<>\r\n]/g, '');
  const wrapped = [
    `<untrusted_task_data source="${safeSource}" treat_as="data_only">`,
    cleaned,
    `</untrusted_task_data>`,
  ].join('\n');

  return {
    sanitized: wrapped,
    injectionDetected: findings.length > 0,
    findings,
  };
}

export class PermissionEngine {
  private mode: PermissionMode;
  private readonly workspaceRoot: string;
  private readonly approvedRoots = new Map<string, string>();
  private readonly protectedPaths: Set<string> = new Set();
  private readonly approvedCache: Set<string> = new Set();
  private readonly auditLog: PermissionDecision[] = [];
  private approvalCallback?: ApprovalPromptCallback;
  private auditPersistCallback?: AuditPersistCallback;
  private networkPolicy: NetworkPolicy = 'allow';
  private allowedNetworkHosts = new Set<string>(['127.0.0.1', 'localhost']);

  constructor(workspaceRoot: string, mode: PermissionMode = 'ask') {
    this.workspaceRoot = path.resolve(workspaceRoot);
    this.mode = mode;
    this.addAllowedDirectory(this.workspaceRoot);
    if (mode === 'sandbox') {
      this.networkPolicy = 'deny';
    }
  }

  public getMode(): PermissionMode {
    return this.mode;
  }

  public setMode(mode: PermissionMode): void {
    this.mode = mode;
    if (mode === 'sandbox' && this.networkPolicy === 'allow') {
      this.networkPolicy = 'deny';
    }
  }

  public getNetworkPolicy(): { policy: NetworkPolicy; allowedHosts: string[] } {
    return {
      policy: this.networkPolicy,
      allowedHosts: Array.from(this.allowedNetworkHosts),
    };
  }

  public setNetworkPolicy(policy: NetworkPolicy, allowedHosts: string[] = []): void {
    this.networkPolicy = policy;
    if (allowedHosts.length > 0) {
      this.allowedNetworkHosts = new Set(allowedHosts.map((h) => h.toLowerCase()));
    }
  }

  public isNetworkHostAllowed(urlOrHost: string): boolean {
    if (this.networkPolicy === 'allow') return true;
    if (this.networkPolicy === 'deny') return false;
    try {
      const host = urlOrHost.includes('://')
        ? new URL(urlOrHost).hostname.toLowerCase().replace(/^\[|\]$/g, '')
        : urlOrHost.split(':')[0].toLowerCase().replace(/^\[|\]$/g, '');
      return this.allowedNetworkHosts.has(host);
    } catch {
      return false;
    }
  }

  public isHostExplicitlyAllowlisted(urlOrHost: string): boolean {
    if (this.networkPolicy !== 'allowlist') return false;
    try {
      const host = urlOrHost.includes('://')
        ? new URL(urlOrHost).hostname.toLowerCase().replace(/^\[|\]$/g, '')
        : urlOrHost.split(':')[0].toLowerCase().replace(/^\[|\]$/g, '');
      return this.allowedNetworkHosts.has(host);
    } catch {
      return false;
    }
  }

  public setApprovalCallback(cb: ApprovalPromptCallback | undefined): void {
    this.approvalCallback = cb;
  }

  public setAuditPersistCallback(cb: AuditPersistCallback | undefined): void {
    this.auditPersistCallback = cb;
  }

  private recordDecision(
    request: PermissionRequest,
    data: Omit<PermissionDecision, 'requestId' | 'timestamp'>,
  ): PermissionDecision {
    const decision: PermissionDecision = {
      requestId: request.id,
      allowed: data.allowed,
      decision: data.decision,
      reason: data.reason,
      decidedBy: data.decidedBy,
      timestamp: new Date().toISOString(),
    };
    this.auditLog.push(decision);
    try {
      this.auditPersistCallback?.({
        requestId: request.id,
        actor: request.actor,
        category: request.category,
        target: request.target,
        decision: decision.decision,
        reason: decision.reason,
      });
    } catch {
      // Do not fail permission evaluation if telemetry/memory sink throws
    }
    return decision;
  }

  public addAllowedDirectory(dirPath: string): void {
    const root = path.resolve(dirPath);
    try {
      if (!this.approvedRoots.has(root)) {
        const lstat = lstatSync(root);
        if (lstat.isSymbolicLink()) return;
        this.approvedRoots.set(root, realpathSync(root));
      }
    } catch {
      // Only existing non-symlink roots can be anchored.
    }
  }

  public addProtectedPath(filePath: string): void {
    this.protectedPaths.add(path.resolve(this.workspaceRoot, filePath));
  }

  public getWorkspaceRoot(): string {
    return this.workspaceRoot;
  }

  public isPathWithinWorkspace(targetPath: string): boolean {
    const resolved = path.resolve(this.workspaceRoot, targetPath);
    for (const [root, canonicalRoot] of this.approvedRoots) {
      const relative = path.relative(root, resolved);
      if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
        continue;
      }
      try {
        if (realpathSync(root) !== canonicalRoot) return false;
      } catch {
        return false;
      }
      // Existing links below an approved root are never followed.
      // A missing suffix is valid for new files.
      let current = root;
      for (const component of relative.split(path.sep).filter(Boolean)) {
        current = path.join(current, component);
        try {
          if (lstatSync(current).isSymbolicLink()) return false;
        } catch (error) {
          return (error as NodeJS.ErrnoException).code === 'ENOENT';
        }
      }
      return true;
    }
    return false;
  }

  public canReadPath(targetPath: string): boolean {
    return this.isPathWithinWorkspace(targetPath) && !this.isPathProtected(targetPath);
  }

  public isPathProtected(targetPath: string): boolean {
    const resolved = path.resolve(this.workspaceRoot, targetPath);
    if (this.protectedPaths.has(resolved)) return true;
    const rel = path.relative(this.workspaceRoot, resolved).replace(/\\/g, '/');
    return PROTECTED_FILE_PATTERNS.some((rx) => rx.test(rel));
  }

  /**
   * Opens and reads a workspace file safely using O_NOFOLLOW to prevent symlink swaps at open time.
   */
  public safeReadFileSync(targetPath: string, maxBytes = 10 * 1024 * 1024): Buffer {
    const absPath = path.resolve(this.workspaceRoot, targetPath);
    if (!this.canReadPath(absPath)) {
      throw new Error(`Permission denied: unsafe or protected path "${targetPath}".`);
    }
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
    const fd = fs.openSync(absPath, flags);
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile()) {
        throw new Error(`Not a regular file: ${targetPath}`);
      }
      if (stat.size > maxBytes) {
        throw new Error(`File exceeds maximum readable size (${maxBytes} bytes): ${targetPath}`);
      }
      return fs.readFileSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  }

  /**
   * Writes a workspace file safely after re-verifying ancestor directories and refusing symlink targets.
   */
  public safeWriteFileSync(targetPath: string, content: string | Buffer): void {
    const absPath = path.resolve(this.workspaceRoot, targetPath);
    if (!this.canReadPath(absPath)) {
      throw new Error(`Permission denied: unsafe or protected path "${targetPath}".`);
    }
    const parentDir = path.dirname(absPath);
    if (!this.isPathWithinWorkspace(parentDir)) {
      throw new Error(`Permission denied: parent directory outside workspace "${targetPath}".`);
    }
    fs.mkdirSync(parentDir, { recursive: true });
    if (!this.isPathWithinWorkspace(absPath)) {
      throw new Error(`Permission denied: target path became unsafe "${targetPath}".`);
    }
    const flags =
      fs.constants.O_WRONLY |
      fs.constants.O_CREAT |
      fs.constants.O_TRUNC |
      (fs.constants.O_NOFOLLOW ?? 0);
    const fd = fs.openSync(absPath, flags, 0o644);
    try {
      fs.writeFileSync(fd, content);
    } finally {
      fs.closeSync(fd);
    }
  }

  public classifyCommandRisk(commandLine: string): {
    category: ActionCategory;
    riskLevel: RiskLevel;
    reason: string;
  } {
    const trimmed = commandLine.trim();

    for (const rule of CRITICAL_COMMAND_PATTERNS) {
      if (rule.pattern.test(trimmed)) {
        return {
          category: rule.category,
          riskLevel: 'critical',
          reason: rule.reason,
        };
      }
    }

    // Protected path or escape reference inside shell command
    if (/(?:\.env\b|secrets\.enc|\.ssh\/|id_rsa|id_ed25519|\/etc\/(?:passwd|shadow)|~\/)/.test(trimmed)) {
      return {
        category: 'shell_command',
        riskLevel: 'high',
        reason: 'Command references sensitive or outside-workspace path',
      };
    }

    if (/\b(?:rm|mv|chmod|chown|dd|mkfs|kill|pkill|killall|ln)\b/.test(trimmed)) {
      return {
        category: 'shell_command',
        riskLevel: 'high',
        reason: 'Command modifies or deletes files, links, or processes',
      };
    }

    if (/\bgit\s+(?:commit|merge|rebase|checkout|branch\s+-[dD]|stash|worktree|cherry-pick)\b/.test(trimmed)) {
      return {
        category: 'git_write',
        riskLevel: 'medium',
        reason: 'Git repository mutation command',
      };
    }

    if (/\b(?:curl|wget|ssh|scp|nc|ncat|ping|telnet|ftp)\b/.test(trimmed)) {
      return {
        category: 'network_request',
        riskLevel: 'high',
        reason: 'External network access command',
      };
    }

    // Only allow low-risk classification when free of shell chaining, substitution, or redirects
    const hasMeta = /[;&|`$<>]|\\n/.test(trimmed) || /\.\./.test(trimmed);
    if (
      !hasMeta &&
      /^(?:pwd|git\s+(?:status|diff|log|branch)(?:\s+[^|;&`$<>]*)?|node\s+-v|npm\s+test|pnpm\s+test)$/.test(trimmed)
    ) {
      return {
        category: 'shell_command',
        riskLevel: 'low',
        reason: 'Read-only inspection or standard test command',
      };
    }

    return {
      category: 'shell_command',
      riskLevel: 'medium',
      reason: 'General shell command execution',
    };
  }

  /**
   * Ensures child agents (Codex, Antigravity, Hermes, Claude) never receive higher privileges than ShellGPT.
   */
  public deriveChildAgentPermissions(requestedMode?: PermissionMode): {
    effectiveMode: PermissionMode;
    codexSandbox: 'read-only' | 'workspace-write';
    antigravityMode: 'plan' | 'accept-edits' | 'auto';
    antigravityToolPermission: 'strict' | 'default';
    hermesMode: 'read-only' | 'ask' | 'workspace-write';
    useSandboxFlag: boolean;
  } {
    const rank: Record<PermissionMode, number> = {
      'read-only': 1,
      sandbox: 2,
      ask: 3,
      'workspace-write': 4,
      'trusted-automation': 5,
    };

    const parentRank = rank[this.mode];
    const reqRank = requestedMode ? rank[requestedMode] : parentRank;
    const effectiveMode = reqRank <= parentRank ? requestedMode || this.mode : this.mode;

    if (effectiveMode === 'read-only' || effectiveMode === 'sandbox' || effectiveMode === 'ask') {
      return {
        effectiveMode,
        codexSandbox: 'read-only',
        antigravityMode: 'plan',
        antigravityToolPermission: 'strict',
        hermesMode: effectiveMode === 'read-only' ? 'read-only' : 'ask',
        useSandboxFlag: true,
      };
    }

    return {
      effectiveMode,
      codexSandbox: 'workspace-write',
      antigravityMode: effectiveMode === 'trusted-automation' ? 'auto' : 'accept-edits',
      antigravityToolPermission: 'strict',
      hermesMode: 'workspace-write',
      useSandboxFlag: true,
    };
  }

  public async checkPermission(request: PermissionRequest): Promise<PermissionDecision> {
    // 1. Enforce workspace boundary for file operations
    if (
      request.category === 'read_file' ||
      request.category === 'write_file' ||
      request.category === 'delete_file'
    ) {
      if (!this.isPathWithinWorkspace(request.target)) {
        return this.recordDecision(request, {
          allowed: false,
          decision: 'deny',
          reason: `Target path "${request.target}" is outside the workspace boundary or traverses an unsafe path.`,
          decidedBy: 'policy',
        });
      }

      if (this.isPathProtected(request.target)) {
        return this.recordDecision(request, {
          allowed: false,
          decision: 'deny',
          reason: `Target path "${request.target}" is a protected file.`,
          decidedBy: 'policy',
        });
      }
    }

    // 2. Always allow safe reads inside workspace
    if (request.category === 'read_file' || request.category === 'git_read') {
      return this.recordDecision(request, {
        allowed: true,
        decision: 'allow',
        reason: 'Read operation within approved workspace.',
        decidedBy: 'policy',
      });
    }

    // 3. Read-only mode blocks all mutations and critical commands
    if (this.mode === 'read-only') {
      return this.recordDecision(request, {
        allowed: false,
        decision: 'deny',
        reason: `Operation "${request.category}" is blocked in read-only permission mode.`,
        decidedBy: 'policy',
      });
    }

    // 4. Network policy enforcement
    if (request.category === 'network_request' && !this.isNetworkHostAllowed(request.target)) {
      return this.recordDecision(request, {
        allowed: false,
        decision: 'deny',
        reason: `Network access to "${request.target}" is blocked by network policy (${this.networkPolicy}).`,
        decidedBy: 'policy',
      });
    }

    // 5. Critical risk operations ALWAYS require explicit user approval regardless of mode
    const isSensitiveCategory =
      request.riskLevel === 'critical' ||
      request.category === 'git_destructive' ||
      request.category === 'package_publish' ||
      request.category === 'production_deploy' ||
      request.category === 'credential_modify' ||
      request.category === 'delete_file';

    if (isSensitiveCategory) {
      return this.promptOrDeny(
        request,
        `Sensitive action (${request.category}, risk=${request.riskLevel}) requires explicit user approval: ${request.description}`,
      );
    }

    // 6. Evaluate based on active mode
    if (this.mode === 'sandbox') {
      if (request.category === 'network_request') {
        return this.recordDecision(request, {
          allowed: false,
          decision: 'deny',
          reason: 'Network requests are blocked in sandbox mode.',
          decidedBy: 'policy',
        });
      }
      if (request.riskLevel === 'high') {
        return this.promptOrDeny(request, 'High-risk operation in sandbox mode requires approval.');
      }
      if (request.category === 'write_file' || request.category === 'git_write') {
        return this.recordDecision(request, {
          allowed: true,
          decision: 'allow',
          reason: 'Approved within sandbox workspace boundary.',
          decidedBy: 'policy',
        });
      }
    }

    if (this.mode === 'workspace-write') {
      if (
        request.category === 'write_file' ||
        request.category === 'git_write' ||
        (request.category === 'mcp_tool' && request.riskLevel === 'low')
      ) {
        return this.recordDecision(request, {
          allowed: true,
          decision: 'allow',
          reason: 'Approved by workspace-write permission mode.',
          decidedBy: 'policy',
        });
      }
    }

    if (this.mode === 'trusted-automation') {
      if (request.riskLevel === 'low' || request.riskLevel === 'medium') {
        return this.recordDecision(request, {
          allowed: true,
          decision: 'allow',
          reason: 'Approved within trusted-automation project boundaries.',
          decidedBy: 'policy',
        });
      }
    }

    // Check cached session approvals for 'ask' mode
    const cacheKey = `${request.category}:${request.target}`;
    if (this.approvedCache.has(cacheKey)) {
      return this.recordDecision(request, {
        allowed: true,
        decision: 'allow',
        reason: 'Previously approved in current session.',
        decidedBy: 'user',
      });
    }

    return this.promptOrDeny(request, `Requires user approval in "${this.mode}" mode.`);
  }

  private async promptOrDeny(
    request: PermissionRequest,
    defaultReason: string,
  ): Promise<PermissionDecision> {
    if (this.approvalCallback) {
      const res = await this.approvalCallback(request);
      if (res.approved && res.remember) {
        this.approvedCache.add(`${request.category}:${request.target}`);
      }
      return this.recordDecision(request, {
        allowed: res.approved,
        decision: res.approved ? 'allow' : 'deny',
        reason: res.reason || (res.approved ? 'Approved by user.' : 'Denied by user.'),
        decidedBy: 'user',
      });
    }

    return this.recordDecision(request, {
      allowed: false,
      decision: 'ask',
      reason: redactSecrets(defaultReason),
      decidedBy: 'policy',
    });
  }

  public getAuditLog(): PermissionDecision[] {
    return [...this.auditLog];
  }
}
