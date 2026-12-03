import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import * as dns from 'node:dns/promises';
import * as net from 'node:net';
import { execFileSync } from 'node:child_process';
import * as diff from 'diff';
import ignoreLib from 'ignore';
import { z } from 'zod';
import { sanitizeUntrustedContent, type PermissionEngine } from '@shellgpt/permissions';
import { runSandboxedProcess, type NetworkPolicy } from '@shellgpt/sandbox';
import type { MemoryManager, TaskPlanStep } from '@shellgpt/memory';
export * from './repo-index.ts';

export interface CommandExecutionResult {
  commandLine: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  cancelled?: boolean;
  durationMs: number;
  isolationApplied?: string[];
}

export interface GitStatusSummary {
  isRepo: boolean;
  branch: string;
  headCommit?: string;
  clean: boolean;
  modified: string[];
  staged: string[];
  untracked: string[];
  unmerged: string[];
}

export interface SymbolLocation {
  name: string;
  kind: 'function' | 'class' | 'interface' | 'type' | 'const' | 'method';
  file: string;
  line: number;
  signature: string;
}

export const NATIVE_TOOL_SCHEMAS = {
  read_file: z.object({
    path: z.string().min(1),
    start_line: z.number().int().positive().optional(),
    end_line: z.number().int().positive().optional(),
  }),
  write_file: z.object({
    path: z.string().min(1),
    content: z.string(),
  }),
  edit_file: z.object({
    path: z.string().min(1),
    target: z.string().min(1),
    replacement: z.string(),
  }),
  multi_edit: z.object({
    path: z.string().min(1),
    edits: z
      .array(
        z.object({
          target: z.string().min(1),
          replacement: z.string(),
        }),
      )
      .min(1),
  }),
  delete_file: z.object({
    path: z.string().min(1),
  }),
  notebook_edit: z.object({
    path: z.string().min(1),
    cell_index: z.number().int().nonnegative(),
    source: z.string(),
    cell_type: z.enum(['code', 'markdown', 'raw']).optional(),
  }),
  glob_files: z.object({
    pattern: z.string().default('**/*'),
  }),
  grep_content: z.object({
    query: z.string().min(1),
    file_filter: z.string().optional(),
    max_matches: z.number().int().positive().max(500).optional(),
  }),
  list_directory: z.object({
    path: z.string().default('.'),
  }),
  run_command: z.object({
    command: z.string().min(1),
    cwd: z.string().optional(),
    timeout_ms: z.number().int().positive().max(300000).optional(),
  }),
  web_fetch: z.object({
    url: z.string().url(),
    timeout_ms: z.number().int().positive().max(30000).optional(),
  }),
  todo_write: z.object({
    title: z.string().min(1),
    items: z.array(
      z.object({
        id: z.string().min(1),
        title: z.string().min(1),
        status: z.enum(['pending', 'running', 'completed', 'failed', 'skipped']),
      }),
    ),
  }),
} as const;

export class CodingToolkit {
  private readonly workspaceDir: string;
  private readonly permissions: PermissionEngine;
  private readonly memory?: MemoryManager;

  constructor(
    workspaceDir: string,
    permissions: PermissionEngine,
    memory?: MemoryManager,
  ) {
    this.workspaceDir = path.resolve(workspaceDir);
    this.permissions = permissions;
    this.memory = memory;
  }

  private async ensurePermission(
    actor: string,
    category: Parameters<PermissionEngine['checkPermission']>[0]['category'],
    target: string,
    description: string,
    riskLevel: Parameters<PermissionEngine['checkPermission']>[0]['riskLevel'] = 'low',
  ): Promise<void> {
    const decision = await this.permissions.checkPermission({
      id: `perm_${crypto.randomUUID().slice(0, 8)}`,
      actor,
      category,
      target,
      description,
      riskLevel,
    });
    if (
      decision.allowed &&
      (category === 'read_file' || category === 'write_file' || category === 'delete_file') &&
      !this.permissions.canReadPath(target)
    ) {
      throw new Error('Permission denied: file path changed or became unsafe during authorization.');
    }
    if (!decision.allowed) {
      throw new Error(`Permission denied (${decision.decision}): ${decision.reason}`);
    }
  }

  public async readFile(
    targetPath: string,
    options: { startLine?: number; endLine?: number; actor?: string } = {},
  ): Promise<{ content: string; totalLines: number; path: string }> {
    const absPath = path.resolve(this.workspaceDir, targetPath);
    await this.ensurePermission(
      options.actor || 'shellgpt',
      'read_file',
      absPath,
      `Read file ${targetPath}`,
      'low',
    );
    if (!fs.existsSync(absPath)) {
      throw new Error(`File not found: ${targetPath}`);
    }
    const raw = this.permissions.safeReadFileSync(absPath).toString('utf8');
    const lines = raw.split(/\r?\n/);
    const start = Math.max(1, options.startLine ?? 1);
    const end = Math.min(lines.length, options.endLine ?? lines.length);
    return {
      content: lines.slice(start - 1, end).join('\n'),
      totalLines: lines.length,
      path: path.relative(this.workspaceDir, absPath),
    };
  }

  public async writeFile(
    targetPath: string,
    content: string,
    options: { actor?: string; sessionId?: string; createCheckpoint?: boolean } = {},
  ): Promise<{ path: string; bytesWritten: number; checkpointId?: string }> {
    const absPath = path.resolve(this.workspaceDir, targetPath);
    await this.ensurePermission(
      options.actor || 'shellgpt',
      'write_file',
      absPath,
      `Write file ${targetPath}`,
      'medium',
    );

    let checkpointId: string | undefined;
    if (this.memory && options.sessionId && options.createCheckpoint !== false) {
      const cp = this.memory.createCheckpoint(
        options.sessionId,
        `Before write ${targetPath}`,
        [targetPath],
      );
      checkpointId = cp.id;
    }

    this.permissions.safeWriteFileSync(absPath, content);
    return {
      path: path.relative(this.workspaceDir, absPath),
      bytesWritten: Buffer.byteLength(content, 'utf8'),
      checkpointId,
    };
  }

  public async editFile(
    targetPath: string,
    targetString: string,
    replacementString: string,
    options: { actor?: string; sessionId?: string } = {},
  ): Promise<{ path: string; replacements: number; diffPreview: string; checkpointId?: string }> {
    const absPath = path.resolve(this.workspaceDir, targetPath);
    await this.ensurePermission(
      options.actor || 'shellgpt',
      'write_file',
      absPath,
      `Edit file ${targetPath}`,
      'medium',
    );

    if (!fs.existsSync(absPath)) {
      throw new Error(`File not found: ${targetPath}`);
    }
    const original = this.permissions.safeReadFileSync(absPath).toString('utf8');
    if (!original.includes(targetString)) {
      throw new Error(`Target string not found in ${targetPath}`);
    }

    let checkpointId: string | undefined;
    if (this.memory && options.sessionId) {
      const cp = this.memory.createCheckpoint(
        options.sessionId,
        `Before edit ${targetPath}`,
        [targetPath],
      );
      checkpointId = cp.id;
    }

    const parts = original.split(targetString);
    const updated = parts.join(replacementString);
    this.permissions.safeWriteFileSync(absPath, updated);

    const rel = path.relative(this.workspaceDir, absPath);
    const diffPreview = diff.createTwoFilesPatch(rel, rel, original, updated);
    return {
      path: rel,
      replacements: parts.length - 1,
      diffPreview,
      checkpointId,
    };
  }

  public async multiEdit(
    targetPath: string,
    edits: Array<{ target: string; replacement: string }>,
    options: { actor?: string; sessionId?: string } = {},
  ): Promise<{ path: string; editsApplied: number; diffPreview: string; checkpointId?: string }> {
    if (edits.length === 0) {
      throw new Error('multiEdit requires at least one edit.');
    }
    const absPath = path.resolve(this.workspaceDir, targetPath);
    await this.ensurePermission(
      options.actor || 'shellgpt',
      'write_file',
      absPath,
      `Multi-edit ${targetPath} (${edits.length} edits)`,
      'medium',
    );

    if (!fs.existsSync(absPath)) {
      throw new Error(`File not found: ${targetPath}`);
    }
    const original = this.permissions.safeReadFileSync(absPath).toString('utf8');
    let updated = original;
    for (const e of edits) {
      if (!updated.includes(e.target)) {
        throw new Error(`MultiEdit target snippet not found in ${targetPath}: "${e.target.slice(0, 60)}"`);
      }
      updated = updated.split(e.target).join(e.replacement);
    }

    let checkpointId: string | undefined;
    if (this.memory && options.sessionId) {
      const cp = this.memory.createCheckpoint(
        options.sessionId,
        `Before multiEdit ${targetPath}`,
        [targetPath],
      );
      checkpointId = cp.id;
    }

    this.permissions.safeWriteFileSync(absPath, updated);
    const rel = path.relative(this.workspaceDir, absPath);
    return {
      path: rel,
      editsApplied: edits.length,
      diffPreview: diff.createTwoFilesPatch(rel, rel, original, updated),
      checkpointId,
    };
  }

  public async deleteFile(
    targetPath: string,
    options: { actor?: string; sessionId?: string } = {},
  ): Promise<{ path: string; deleted: boolean; checkpointId?: string }> {
    const absPath = path.resolve(this.workspaceDir, targetPath);
    await this.ensurePermission(
      options.actor || 'shellgpt',
      'delete_file',
      absPath,
      `Delete file ${targetPath}`,
      'critical',
    );
    if (!fs.existsSync(absPath) || fs.lstatSync(absPath).isSymbolicLink()) {
      throw new Error(`File not found or unsafe path: ${targetPath}`);
    }
    let checkpointId: string | undefined;
    if (this.memory && options.sessionId) {
      const cp = this.memory.createCheckpoint(
        options.sessionId,
        `Before delete ${targetPath}`,
        [targetPath],
      );
      checkpointId = cp.id;
    }
    fs.unlinkSync(absPath);
    return {
      path: path.relative(this.workspaceDir, absPath),
      deleted: true,
      checkpointId,
    };
  }

  public async notebookEdit(
    targetPath: string,
    cellIndex: number,
    source: string,
    options: { cellType?: 'code' | 'markdown' | 'raw'; actor?: string; sessionId?: string } = {},
  ): Promise<{ path: string; cellIndex: number; checkpointId?: string }> {
    const absPath = path.resolve(this.workspaceDir, targetPath);
    await this.ensurePermission(
      options.actor || 'shellgpt',
      'write_file',
      absPath,
      `Edit notebook ${targetPath} cell ${cellIndex}`,
      'medium',
    );
    const raw = this.permissions.safeReadFileSync(absPath).toString('utf8');
    const nb = JSON.parse(raw) as {
      cells?: Array<{ cell_type?: string; source?: string[] | string }>;
    };
    if (!Array.isArray(nb.cells) || cellIndex < 0 || cellIndex >= nb.cells.length) {
      throw new Error(`Notebook cell index ${cellIndex} out of bounds for ${targetPath}.`);
    }
    let checkpointId: string | undefined;
    if (this.memory && options.sessionId) {
      const cp = this.memory.createCheckpoint(
        options.sessionId,
        `Before notebookEdit ${targetPath}`,
        [targetPath],
      );
      checkpointId = cp.id;
    }
    nb.cells[cellIndex].source = source.split('\n').map((l, idx, arr) => (idx < arr.length - 1 ? l + '\n' : l));
    if (options.cellType) {
      nb.cells[cellIndex].cell_type = options.cellType;
    }
    this.permissions.safeWriteFileSync(absPath, JSON.stringify(nb, null, 2) + '\n');
    return {
      path: path.relative(this.workspaceDir, absPath),
      cellIndex,
      checkpointId,
    };
  }

  public async applyPatch(
    targetPath: string,
    unifiedPatch: string,
    options: { actor?: string; sessionId?: string } = {},
  ): Promise<{ path: string; applied: boolean; checkpointId?: string }> {
    const absPath = path.resolve(this.workspaceDir, targetPath);
    await this.ensurePermission(
      options.actor || 'shellgpt',
      'write_file',
      absPath,
      `Apply patch to ${targetPath}`,
      'medium',
    );

    const original = fs.existsSync(absPath)
      ? this.permissions.safeReadFileSync(absPath).toString('utf8')
      : '';
    const patched = diff.applyPatch(original, unifiedPatch);
    if (patched === false) {
      throw new Error(`Patch failed to apply cleanly to ${targetPath}.`);
    }

    let checkpointId: string | undefined;
    if (this.memory && options.sessionId) {
      const cp = this.memory.createCheckpoint(
        options.sessionId,
        `Before patch ${targetPath}`,
        [targetPath],
      );
      checkpointId = cp.id;
    }

    this.permissions.safeWriteFileSync(absPath, patched);
    return {
      path: path.relative(this.workspaceDir, absPath),
      applied: true,
      checkpointId,
    };
  }

  /**
   * Selectively applies chosen hunk indices (0-based) from a unified diff with automatic checkpointing.
   */
  public async applySelectivePatch(
    targetPath: string,
    unifiedPatch: string,
    hunkIndices: number[],
    options: { actor?: string; sessionId?: string } = {},
  ): Promise<{ path: string; applied: boolean; selectedHunks: number; checkpointId?: string }> {
    const absPath = path.resolve(this.workspaceDir, targetPath);
    await this.ensurePermission(
      options.actor || 'shellgpt',
      'write_file',
      absPath,
      `Apply selective patch (${hunkIndices.join(',')}) to ${targetPath}`,
      'medium',
    );
    const parsed = diff.parsePatch(unifiedPatch);
    if (!parsed.length) {
      throw new Error(`No parseable patch hunks provided for ${targetPath}.`);
    }
    const first = parsed[0];
    const selectedSet = new Set(hunkIndices);
    const filteredHunks = first.hunks.filter((_h, idx) => selectedSet.has(idx));
    if (filteredHunks.length === 0) {
      throw new Error(`No valid hunk indices matched [${hunkIndices.join(', ')}] in patch for ${targetPath}.`);
    }
    const selectivePatch = diff.formatPatch({
      ...first,
      hunks: filteredHunks,
    });
    const res = await this.applyPatch(targetPath, selectivePatch, options);
    return {
      ...res,
      selectedHunks: filteredHunks.length,
    };
  }

  /**
   * Creates a task-scoped checkpoint recording git HEAD and validates ownership on restore.
   */
  public createTaskScopedCheckpoint(
    sessionId: string,
    taskId: string,
    label: string,
    filePaths: string[],
  ) {
    if (!this.memory) {
      throw new Error('MemoryManager is not configured on CodingToolkit.');
    }
    const status = this.gitStatus();
    return this.memory.createCheckpoint(
      sessionId,
      `[task:${taskId}] ${label}`,
      filePaths,
      status.isRepo ? status.headCommit : undefined,
    );
  }

  public async restoreTaskCheckpoint(
    checkpointId: string,
    options: { expectedSessionId?: string; actor?: string } = {},
  ): Promise<{ restoredFiles: string[]; deletedFiles: string[] }> {
    if (!this.memory) {
      throw new Error('MemoryManager is not configured on CodingToolkit.');
    }
    await this.ensurePermission(
      options.actor || 'shellgpt',
      'write_file',
      checkpointId,
      `Restore checkpoint ${checkpointId}`,
      'high',
    );
    if (options.expectedSessionId) {
      const cps = this.memory.listCheckpoints(options.expectedSessionId);
      if (!cps.some((c) => c.id === checkpointId)) {
        throw new Error(`Checkpoint "${checkpointId}" does not belong to session "${options.expectedSessionId}".`);
      }
    }
    return this.memory.restoreCheckpoint(checkpointId);
  }

  public searchFiles(pattern = ''): string[] {
    const ig = ignoreLib();
    ig.add([
      '.git',
      'node_modules',
      '__pycache__',
      '.shellgpt/logs',
      '.shellgpt/worktrees',
      '.shellgpt/*.db',
      '.shellgpt/*.db-*',
      '.shellgpt/otel-*.jsonl',
      'dist',
    ]);
    const gitignorePath = path.join(this.workspaceDir, '.gitignore');
    if (this.permissions.canReadPath(gitignorePath) && fs.existsSync(gitignorePath)) {
      ig.add(this.permissions.safeReadFileSync(gitignorePath).toString('utf8'));
    }

    const results: string[] = [];
    const lowerPattern = pattern.toLowerCase();

    const walk = (dir: string): void => {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const full = path.join(dir, entry.name);
        const rel = path.relative(this.workspaceDir, full).replace(/\\/g, '/');
        if (!rel || ig.ignores(rel) || !this.permissions.canReadPath(full)) continue;
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile()) {
          if (!lowerPattern || rel.toLowerCase().includes(lowerPattern)) {
            results.push(rel);
          }
        }
      }
    };

    walk(this.workspaceDir);
    return results.sort();
  }

  public searchContent(
    query: string,
    options: { fileFilter?: string; maxMatches?: number } = {},
  ): Array<{ file: string; line: number; text: string }> {
    const files = this.searchFiles(options.fileFilter || '');
    const matches: Array<{ file: string; line: number; text: string }> = [];
    const maxMatches = options.maxMatches ?? 100;
    const regex = new RegExp(query, 'i');

    for (const rel of files) {
      if (matches.length >= maxMatches) break;
      const abs = path.join(this.workspaceDir, rel);
      try {
        const content = this.permissions.safeReadFileSync(abs, 1024 * 1024).toString('utf8');
        const lines = content.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          if (regex.test(lines[i])) {
            matches.push({ file: rel, line: i + 1, text: lines[i].trim() });
            if (matches.length >= maxMatches) break;
          }
        }
      } catch {
        // Ignore unreadable, oversized, or protected files
      }
    }
    return matches;
  }

  public findSymbols(symbolQuery = ''): SymbolLocation[] {
    const files = this.searchFiles().filter((f) => /\.(ts|tsx|js|jsx|mjs|py)$/.test(f));
    const symbols: SymbolLocation[] = [];
    const patterns: Array<{ kind: SymbolLocation['kind']; regex: RegExp }> = [
      { kind: 'class', regex: /^\s*(?:export\s+)?class\s+([A-Za-z0-9_]+)/ },
      { kind: 'interface', regex: /^\s*(?:export\s+)?interface\s+([A-Za-z0-9_]+)/ },
      { kind: 'type', regex: /^\s*(?:export\s+)?type\s+([A-Za-z0-9_]+)\s*=/ },
      {
        kind: 'function',
        regex: /^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_]+)\s*\(/,
      },
      {
        kind: 'method',
        regex: /^\s*(?:public|private|protected)\s+(?:async\s+)?([A-Za-z0-9_]+)\s*\(/,
      },
      { kind: 'function', regex: /^\s*(?:async\s+)?def\s+([A-Za-z0-9_]+)\s*\(/ },
      {
        kind: 'const',
        regex: /^\s*(?:export\s+)?const\s+([A-Za-z0-9_]+)\s*=/,
      },
    ];

    const lowerQuery = symbolQuery.toLowerCase();
    for (const rel of files) {
      const abs = path.join(this.workspaceDir, rel);
      try {
        const lines = this.permissions.safeReadFileSync(abs, 512 * 1024).toString('utf8').split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          for (const p of patterns) {
            const m = p.regex.exec(line);
            if (m && m[1]) {
              if (!lowerQuery || m[1].toLowerCase().includes(lowerQuery)) {
                symbols.push({
                  name: m[1],
                  kind: p.kind,
                  file: rel,
                  line: i + 1,
                  signature: line.trim().slice(0, 120),
                });
              }
            }
          }
        }
      } catch {
        // Ignore unreadable files
      }
    }
    return symbols;
  }

  public inspectDependencies(): {
    packageManager: string;
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
    pythonRequirements: string[];
  } {
    const pkgJsonPath = path.join(this.workspaceDir, 'package.json');
    let dependencies: Record<string, string> = {};
    let devDependencies: Record<string, string> = {};
    if (this.permissions.canReadPath(pkgJsonPath) && fs.existsSync(pkgJsonPath)) {
      try {
        const pkg = JSON.parse(this.permissions.safeReadFileSync(pkgJsonPath).toString('utf8'));
        dependencies = pkg.dependencies || {};
        devDependencies = pkg.devDependencies || {};
      } catch {
        // Ignore
      }
    }
    const reqPath = path.join(this.workspaceDir, 'requirements.txt');
    const pythonRequirements =
      this.permissions.canReadPath(reqPath) && fs.existsSync(reqPath)
        ? this.permissions
            .safeReadFileSync(reqPath)
            .toString('utf8')
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter((l) => l && !l.startsWith('#'))
        : [];

    const packageManager = fs.existsSync(path.join(this.workspaceDir, 'pnpm-workspace.yaml'))
      ? 'pnpm'
      : 'npm';

    return {
      packageManager,
      dependencies,
      devDependencies,
      pythonRequirements,
    };
  }

  private extractMappedIpv4(host: string): string {
    const normalized = host.toLowerCase().replace(/^\[|\]$/g, '');
    if (normalized.startsWith('::ffff:')) {
      const tail = normalized.slice(7);
      if (/^\d+\.\d+\.\d+\.\d+$/.test(tail)) return tail;
      const hexPair = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
      if (hexPair) {
        const hi = parseInt(hexPair[1], 16);
        const lo = parseInt(hexPair[2], 16);
        return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      }
    }
    return normalized;
  }

  private classifyIpAddress(rawIp: string): 'metadata' | 'private' | 'public' {
    const mapped = this.extractMappedIpv4(rawIp);
    const v4 = net.isIPv4(mapped);
    if (v4) {
      const parts = mapped.split('.').map(Number);
      const [a, b] = parts;
      if (a === 169 && b === 254) return 'metadata';
      if (a === 0) return 'metadata';
      if (a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) {
        return 'private';
      }
      if (a === 100 && b >= 64 && b <= 127) return 'private';
      if (a >= 224) return 'private';
      return 'public';
    }
    if (net.isIPv6(mapped)) {
      const lower = mapped.toLowerCase();
      if (lower === '::' || lower === '0:0:0:0:0:0:0:0') return 'metadata';
      if (/^fe[89ab][0-9a-f]?:/i.test(lower)) return 'metadata';
      if (lower === '::1' || lower === '0:0:0:0:0:0:0:1') return 'private';
      if (/^(?:fc|fd)[0-9a-f]{2}:/i.test(lower) || /^ff[0-9a-f]{2}:/i.test(lower)) return 'private';
    }
    return 'public';
  }

  private assertSafeHttpUrl(rawUrl: string): URL {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new Error(`Invalid URL: "${rawUrl}"`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`Blocked unsafe URL protocol "${parsed.protocol}"; only http and https are permitted.`);
    }
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const ipForm = this.extractMappedIpv4(host);
    if (
      host === '169.254.169.254' ||
      host === 'metadata.google.internal' ||
      host === 'metadata.goog' ||
      host === 'metadata.aws.internal' ||
      host.startsWith('169.254.') ||
      host.startsWith('fe80:') ||
      (net.isIP(ipForm) > 0 && this.classifyIpAddress(ipForm) === 'metadata')
    ) {
      throw new Error(`Blocked access to link-local/cloud metadata host "${host}".`);
    }
    if (!this.permissions.isNetworkHostAllowed(parsed.toString())) {
      throw new Error(
        `Network access to "${host}" is blocked by network policy (${this.permissions.getNetworkPolicy().policy}).`,
      );
    }
    return parsed;
  }

  private async verifyResolvedNetworkHost(parsed: URL): Promise<void> {
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const mapped = this.extractMappedIpv4(host);
    const ipsToCheck: string[] = [];

    if (net.isIP(mapped) > 0) {
      ipsToCheck.push(mapped);
    } else if (net.isIP(host) > 0) {
      ipsToCheck.push(host);
    } else {
      try {
        const records = await dns.lookup(host, { all: true });
        for (const rec of records) {
          ipsToCheck.push(rec.address);
        }
      } catch {
        // Offline / unresolved hostnames will be handled or reported cleanly by fetch()
      }
    }

    for (const ip of ipsToCheck) {
      const cls = this.classifyIpAddress(ip);
      if (cls === 'metadata') {
        throw new Error(`Blocked access to link-local/cloud metadata host "${host}" (resolved ${ip}).`);
      }
      if (cls === 'private' && !this.permissions.isHostExplicitlyAllowlisted(host)) {
        throw new Error(
          `Blocked SSRF target "${host}": non-public/internal IP "${ip}" requires explicit networkPolicy='allowlist' entry.`,
        );
      }
    }
  }

  public async webFetch(
    url: string,
    options: { timeoutMs?: number; actor?: string; signal?: AbortSignal } = {},
  ): Promise<{ url: string; status: number; sanitizedContent: string; injectionDetected: boolean }> {
    options.signal?.throwIfAborted();
    let currentUrl = this.assertSafeHttpUrl(url);
    await this.ensurePermission(
      options.actor || 'shellgpt',
      'network_request',
      currentUrl.toString(),
      `Fetch documentation/URL ${currentUrl.toString()}`,
      'medium',
    );
    await this.verifyResolvedNetworkHost(currentUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 15000);
    const onAbort = () => controller.abort();
    options.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      let res = await fetch(currentUrl.toString(), {
        signal: controller.signal,
        redirect: 'manual',
      });
      let redirects = 0;
      while (res.status >= 300 && res.status < 400 && redirects < 5) {
        const loc = res.headers.get('location');
        if (!loc) break;
        currentUrl = this.assertSafeHttpUrl(new URL(loc, currentUrl).toString());
        await this.ensurePermission(
          options.actor || 'shellgpt',
          'network_request',
          currentUrl.toString(),
          `Follow redirect to ${currentUrl.toString()}`,
          'medium',
        );
        await this.verifyResolvedNetworkHost(currentUrl);
        res = await fetch(currentUrl.toString(), {
          signal: controller.signal,
          redirect: 'manual',
        });
        redirects += 1;
      }
      const text = (await res.text()).slice(0, 200_000);
      const safe = sanitizeUntrustedContent(text, `web:${currentUrl.toString()}`);
      return {
        url: currentUrl.toString(),
        status: res.status,
        sanitizedContent: safe.sanitized,
        injectionDetected: safe.injectionDetected,
      };
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    }
  }

  public saveTodoList(
    sessionId: string,
    title: string,
    items: Array<{ id: string; title: string; status: TaskPlanStep['status'] }>,
  ): void {
    if (!this.memory) return;
    this.memory.saveTaskPlan({
      sessionId,
      title,
      steps: items.map((item) => ({
        id: item.id,
        title: item.title,
        assignedAgent: 'shellgpt',
        status: item.status,
        files: [],
      })),
    });
  }

  public async runCommand(
    commandLine: string,
    options: {
      cwd?: string;
      timeoutMs?: number;
      actor?: string;
      signal?: AbortSignal;
      networkPolicy?: NetworkPolicy;
      allowedEnvNames?: string[];
    } = {},
  ): Promise<CommandExecutionResult> {
    options.signal?.throwIfAborted();
    const cwd = path.resolve(this.workspaceDir, options.cwd ?? '.');
    if (!this.permissions.isPathWithinWorkspace(cwd)) {
      throw new Error(
        'Permission denied: command working directory is outside the approved workspace or traverses an unsafe path.',
      );
    }
    const classification = this.permissions.classifyCommandRisk(commandLine);
    await this.ensurePermission(
      options.actor || 'shellgpt',
      classification.category,
      commandLine,
      `${classification.reason}: ${commandLine}`,
      classification.riskLevel,
    );

    options.signal?.throwIfAborted();
    if (!this.permissions.isPathWithinWorkspace(cwd)) {
      throw new Error('Permission denied: command working directory changed during authorization.');
    }

    const shellBin = process.platform === 'win32' ? 'cmd.exe' : '/bin/bash';
    const shellArgs =
      process.platform === 'win32' ? ['/d', '/s', '/c', commandLine] : ['-c', commandLine];

    const mode = this.permissions.getMode();
    const netPolicy = options.networkPolicy ?? this.permissions.getNetworkPolicy().policy;
    const res = await runSandboxedProcess({
      command: shellBin,
      args: shellArgs,
      cwd,
      workspaceRoot: this.workspaceDir,
      timeoutMs: options.timeoutMs ?? 60000,
      signal: options.signal,
      sandboxMode: mode === 'sandbox' ? 'strict' : 'restricted',
      networkPolicy: netPolicy,
      envOptions: {
        allowedEnvNames: options.allowedEnvNames,
      },
    });

    return {
      commandLine,
      exitCode: res.exitCode,
      stdout: res.stdout,
      stderr: res.stderr,
      timedOut: res.timedOut,
      cancelled: res.cancelled,
      durationMs: res.durationMs,
      isolationApplied: res.isolationApplied,
    };
  }

  public gitStatus(): GitStatusSummary {
    try {
      const branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
        cwd: this.workspaceDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      const headCommit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
        cwd: this.workspaceDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      const porcelain = execFileSync('git', ['status', '--porcelain'], {
        cwd: this.workspaceDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });

      const modified: string[] = [];
      const staged: string[] = [];
      const untracked: string[] = [];
      const unmerged: string[] = [];

      for (const line of porcelain.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const x = line[0];
        const y = line[1];
        const file = line.slice(3).trim();
        if (x === '?' && y === '?') {
          untracked.push(file);
        } else if (
          (x === 'U' || y === 'U') ||
          (x === 'A' && y === 'A') ||
          (x === 'D' && y === 'D')
        ) {
          unmerged.push(file);
        } else {
          if (x !== ' ' && x !== '?') staged.push(file);
          if (y !== ' ' && y !== '?') modified.push(file);
        }
      }

      return {
        isRepo: true,
        branch,
        headCommit,
        clean:
          modified.length === 0 &&
          staged.length === 0 &&
          untracked.length === 0 &&
          unmerged.length === 0,
        modified,
        staged,
        untracked,
        unmerged,
      };
    } catch {
      return {
        isRepo: false,
        branch: 'none',
        clean: true,
        modified: [],
        staged: [],
        untracked: [],
        unmerged: [],
      };
    }
  }

  public gitDiff(target?: string): string {
    try {
      const args = target ? ['diff', '--', target] : ['diff'];
      return execFileSync('git', args, {
        cwd: this.workspaceDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      return '';
    }
  }

  public gitFileHistory(targetPath: string, limit = 10): Array<{ hash: string; date: string; subject: string }> {
    try {
      const out = execFileSync(
        'git',
        ['log', `-n`, String(limit), '--pretty=format:%h|%ad|%s', '--date=short', '--', targetPath],
        {
          cwd: this.workspaceDir,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        },
      );
      return out
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => {
          const [hash, date, ...rest] = line.split('|');
          return { hash, date, subject: rest.join('|') };
        });
    } catch {
      return [];
    }
  }

  public async gitCommit(
    message: string,
    filesToStage: string[] = [],
    actor = 'shellgpt',
  ): Promise<{ committed: boolean; commitHash?: string; preview: string }> {
    const status = this.gitStatus();
    if (!status.isRepo) {
      throw new Error('Workspace is not a Git repository.');
    }

    const preview = [
      `Proposed Commit Message: ${message}`,
      `Files to stage: ${filesToStage.length > 0 ? filesToStage.join(', ') : '(currently staged files)'}`,
      `Modified files: ${status.modified.join(', ') || 'none'}`,
      `Staged files: ${status.staged.join(', ') || 'none'}`,
    ].join('\n');

    await this.ensurePermission(
      actor,
      'git_write',
      message,
      `Create Git commit: "${message}"\n${preview}`,
      'medium',
    );

    if (filesToStage.length > 0) {
      execFileSync('git', ['add', '--', ...filesToStage], { cwd: this.workspaceDir });
    }
    execFileSync('git', ['commit', '-m', message], { cwd: this.workspaceDir });
    const commitHash = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: this.workspaceDir,
      encoding: 'utf8',
    }).trim();

    return {
      committed: true,
      commitHash,
      preview,
    };
  }

  private matchWorktreePattern(relPath: string, pattern: string): boolean {
    const normRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    const normPat = pattern.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
    if (!normPat) return false;
    if (!normPat.includes('*') && !normPat.includes('?')) {
      return normRel === normPat || normRel.startsWith(`${normPat}/`);
    }
    let out = '^';
    for (let i = 0; i < normPat.length; i++) {
      const ch = normPat[i];
      if (ch === '*') {
        if (normPat[i + 1] === '*') {
          if (normPat[i + 2] === '/') {
            out += '(?:.*/)?';
            i += 2;
          } else {
            out += '.*';
            i += 1;
          }
        } else {
          out += '[^/]*';
        }
      } else if (ch === '?') {
        out += '[^/]';
      } else if ('\\^$.|+()[]{}'.includes(ch)) {
        out += `\\${ch}`;
      } else {
        out += ch;
      }
    }
    return new RegExp(`${out}(?:/.*)?$`).test(normRel);
  }

  private copyWorktreeIncludes(worktreeDir: string): string[] {
    const includeAbs = path.join(this.workspaceDir, '.worktreeinclude');
    if (!fs.existsSync(includeAbs)) return [];
    let raw = '';
    try {
      raw = this.permissions.safeReadFileSync(includeAbs, 256 * 1024).toString('utf8');
    } catch {
      return [];
    }
    const patterns = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#') && !path.isAbsolute(l) && !l.includes('..'));
    if (patterns.length === 0) return [];

    // Collect non-symlink relative paths across workspace (including non-protected dotfiles listed explicitly)
    const candidateFiles = new Set<string>(this.searchFiles());
    for (const pat of patterns) {
      if (!pat.includes('*') && !pat.includes('?')) {
        const clean = pat.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
        const abs = path.resolve(this.workspaceDir, clean);
        if (!abs.startsWith(this.workspaceDir + path.sep)) continue;
        try {
          if (fs.existsSync(abs) && !fs.lstatSync(abs).isSymbolicLink()) {
            const st = fs.statSync(abs);
            if (st.isFile()) candidateFiles.add(clean);
            else if (st.isDirectory()) {
              for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
                if (!entry.isSymbolicLink() && entry.isFile()) {
                  candidateFiles.add(path.posix.join(clean, entry.name));
                }
              }
            }
          }
        } catch {
          // Ignore unreadable include paths
        }
      }
    }

    const copied: string[] = [];
    const realWorktree = fs.realpathSync(worktreeDir);
    for (const rel of candidateFiles) {
      if (!patterns.some((pat) => this.matchWorktreePattern(rel, pat))) continue;
      const srcAbs = path.resolve(this.workspaceDir, rel);
      const dstAbs = path.resolve(realWorktree, rel);
      if (!dstAbs.startsWith(realWorktree + path.sep)) continue;
      try {
        // Strictly enforce PermissionEngine protected-file & O_NOFOLLOW guarantees
        const buf = this.permissions.safeReadFileSync(srcAbs);
        fs.mkdirSync(path.dirname(dstAbs), { recursive: true });
        if (fs.existsSync(dstAbs) && fs.lstatSync(dstAbs).isSymbolicLink()) continue;
        fs.writeFileSync(dstAbs, buf);
        copied.push(rel);
      } catch {
        // Protected secret files, symlinks, or oversized files are intentionally skipped
      }
    }
    return copied;
  }

  public async createIsolatedWorktree(taskId: string): Promise<{
    worktreeDir: string;
    branchName?: string;
    isGitWorktree: boolean;
    includedFiles?: string[];
  }> {
    const safeId = taskId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const worktreeBase = path.join(this.workspaceDir, '.shellgpt', 'worktrees');
    fs.mkdirSync(worktreeBase, { recursive: true });
    const worktreeDir = path.join(worktreeBase, safeId);
    const branchName = `shellgpt-task-${safeId}`;

    try {
      if (fs.existsSync(worktreeDir)) {
        fs.rmSync(worktreeDir, { recursive: true, force: true });
      }
      execFileSync('git', ['worktree', 'add', '-b', branchName, worktreeDir, 'HEAD'], {
        cwd: this.workspaceDir,
        stdio: 'ignore',
      });
      const includedFiles = this.copyWorktreeIncludes(worktreeDir);
      return { worktreeDir, branchName, isGitWorktree: true, includedFiles };
    } catch {
      // Fallback: copy safe workspace files so non-git workspaces still have context
      fs.mkdirSync(worktreeDir, { recursive: true });
      for (const rel of this.searchFiles()) {
        const src = path.join(this.workspaceDir, rel);
        const dst = path.join(worktreeDir, rel);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        try {
          fs.copyFileSync(src, dst);
        } catch {
          // Skip uncopyable files
        }
      }
      const includedFiles = this.copyWorktreeIncludes(worktreeDir);
      return { worktreeDir, isGitWorktree: false, includedFiles };
    }
  }

  /**
   * Integrates changes produced inside an isolated worktree back into the primary workspace
   * using patch/diff reconciliation with explicit conflict detection before cleanup.
   */
  public async integrateWorktreeChanges(
    worktreeDir: string,
    branchName?: string,
    allowedPaths: string[] = ['.'],
    actor = 'shellgpt',
  ): Promise<{ integratedFiles: string[]; conflicts: string[]; ok: boolean }> {
    const integratedFiles: string[] = [];
    const conflicts: string[] = [];

    if (!fs.existsSync(worktreeDir)) {
      return { integratedFiles, conflicts, ok: true };
    }

    const isAllowedRel = (rel: string): boolean => {
      if (allowedPaths.length === 0 || allowedPaths.includes('.')) return true;
      const norm = rel.replace(/\\/g, '/');
      return allowedPaths.some((ap) => {
        const clean = ap.replace(/\\/g, '/').replace(/\/+$/, '');
        return norm === clean || norm.startsWith(clean + '/');
      });
    };

    const changedSet = new Set<string>();
    if (branchName) {
      let baseCommit = 'HEAD';
      try {
        baseCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
          cwd: this.workspaceDir,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim() || 'HEAD';
      } catch {
        baseCommit = 'HEAD';
      }
      try {
        const committedDiff = execFileSync('git', ['diff', '--name-only', baseCommit], {
          cwd: worktreeDir,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        });
        for (const line of committedDiff.split(/\r?\n/)) {
          const rel = line.trim();
          if (rel) changedSet.add(rel);
        }
      } catch {
        // Ignore if baseCommit cannot be diffed
      }
      try {
        const porcelain = execFileSync('git', ['status', '--porcelain'], {
          cwd: worktreeDir,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        });
        for (const line of porcelain.split(/\r?\n/)) {
          if (!line.trim()) continue;
          const rel = line.slice(3).trim();
          if (rel) changedSet.add(rel);
        }
      } catch {
        // Ignore
      }
    } else {
      // Non-git fallback worktree copy: compare worktree files against primary workspace
      const collectRelFiles = (root: string, relDir = ''): string[] => {
        const absDir = path.join(root, relDir);
        if (!fs.existsSync(absDir)) return [];
        const list: string[] = [];
        for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
          if (entry.isSymbolicLink() || entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.shellgpt') {
            continue;
          }
          const rel = relDir ? path.posix.join(relDir, entry.name) : entry.name;
          if (entry.isDirectory()) {
            list.push(...collectRelFiles(root, rel));
          } else if (entry.isFile()) {
            list.push(rel);
          }
        }
        return list;
      };
      for (const rel of collectRelFiles(worktreeDir)) {
        const wtFile = path.join(worktreeDir, rel);
        const wsFile = path.join(this.workspaceDir, rel);
        if (!fs.existsSync(wsFile)) {
          changedSet.add(rel);
          continue;
        }
        try {
          const wtBuf = fs.readFileSync(wtFile);
          const wsBuf = this.permissions.safeReadFileSync(wsFile);
          if (!wtBuf.equals(wsBuf)) {
            changedSet.add(rel);
          }
        } catch {
          changedSet.add(rel);
        }
      }
    }

    for (const rel of Array.from(changedSet).sort()) {
      if (rel.startsWith('.shellgpt/')) continue;
      if (!isAllowedRel(rel)) {
        conflicts.push(`${rel}: modified outside allowed_paths`);
        continue;
      }
      const wtFile = path.join(worktreeDir, rel);
      const wsFile = path.join(this.workspaceDir, rel);
      if (!this.permissions.isPathWithinWorkspace(wsFile) || this.permissions.isPathProtected(wsFile)) {
        conflicts.push(`${rel}: protected or unsafe target path`);
        continue;
      }
      if (fs.existsSync(wtFile) && fs.lstatSync(wtFile).isSymbolicLink()) {
        conflicts.push(`${rel}: symlink in worktree refused`);
        continue;
      }
      await this.ensurePermission(
        actor,
        fs.existsSync(wtFile) ? 'write_file' : 'delete_file',
        wsFile,
        `Integrate worktree change to ${rel}`,
        fs.existsSync(wtFile) ? 'medium' : 'critical',
      );
      if (fs.existsSync(wtFile)) {
        const wtContent = fs.readFileSync(wtFile);
        this.permissions.safeWriteFileSync(wsFile, wtContent);
        integratedFiles.push(rel);
      } else if (fs.existsSync(wsFile)) {
        fs.unlinkSync(wsFile);
        integratedFiles.push(rel);
      }
    }

    return {
      integratedFiles,
      conflicts,
      ok: conflicts.length === 0,
    };
  }

  public removeIsolatedWorktree(worktreeDir: string, branchName?: string): void {
    try {
      execFileSync('git', ['worktree', 'remove', '--force', worktreeDir], {
        cwd: this.workspaceDir,
        stdio: 'ignore',
      });
      if (branchName) {
        execFileSync('git', ['branch', '-D', branchName], {
          cwd: this.workspaceDir,
          stdio: 'ignore',
        });
      }
    } catch {
      if (fs.existsSync(worktreeDir)) {
        fs.rmSync(worktreeDir, { recursive: true, force: true });
      }
    }
  }

  public globFiles(globPattern: string): string[] {
    const allFiles = this.searchFiles();
    if (!globPattern || globPattern === '*' || globPattern === '**/*') {
      return allFiles;
    }
    const escaped = globPattern
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*\*/g, ':::DOUBLE_STAR:::')
      .replace(/\*/g, '[^/]*')
      .replace(/\?/g, '[^/]')
      .replace(/:::DOUBLE_STAR:::/g, '.*');
    const regex = new RegExp(`^${escaped}$`, 'i');
    return allFiles.filter((f) => regex.test(f) || f.includes(globPattern.replace(/\*/g, '')));
  }

  public async listDirectory(
    dirPath = '.',
    actor = 'shellgpt',
  ): Promise<
    Array<{ name: string; path: string; type: 'file' | 'directory'; size: number }>
  > {
    const absDir = path.resolve(this.workspaceDir, dirPath);
    await this.ensurePermission(
      actor,
      'read_file',
      absDir,
      `List directory ${dirPath}`,
      'low',
    );
    if (!fs.existsSync(absDir) || fs.lstatSync(absDir).isSymbolicLink() || !fs.statSync(absDir).isDirectory()) {
      throw new Error(`Directory not found or unsafe path: ${dirPath}`);
    }
    const entries = fs.readdirSync(absDir, { withFileTypes: true });
    const out: Array<{ name: string; path: string; type: 'file' | 'directory'; size: number }> = [];
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const full = path.join(absDir, e.name);
      if (!this.permissions.canReadPath(full)) continue;
      const rel = path.relative(this.workspaceDir, full).replace(/\\/g, '/');
      let size = 0;
      try {
        size = e.isFile() ? fs.lstatSync(full).size : 0;
      } catch {
        size = 0;
      }
      out.push({
        name: e.name,
        path: rel,
        type: e.isDirectory() ? 'directory' : 'file',
        size,
      });
    }
    return out;
  }

  public async inspectFile(
    targetPath: string,
    actor = 'shellgpt',
  ): Promise<{
    exists: boolean;
    path: string;
    sizeBytes: number;
    linesCount: number;
    extension: string;
    lastModified: string;
    sha256: string;
  }> {
    const absPath = path.resolve(this.workspaceDir, targetPath);
    await this.ensurePermission(
      actor,
      'read_file',
      absPath,
      `Inspect file ${targetPath}`,
      'low',
    );
    const rel = path.relative(this.workspaceDir, absPath).replace(/\\/g, '/');
    if (!fs.existsSync(absPath) || fs.lstatSync(absPath).isSymbolicLink() || !fs.statSync(absPath).isFile()) {
      return {
        exists: false,
        path: rel,
        sizeBytes: 0,
        linesCount: 0,
        extension: path.extname(rel),
        lastModified: '',
        sha256: '',
      };
    }
    const stat = fs.lstatSync(absPath);
    const buf = this.permissions.safeReadFileSync(absPath);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    const linesCount = buf.toString('utf8').split(/\r?\n/).length;
    return {
      exists: true,
      path: rel,
      sizeBytes: stat.size,
      linesCount,
      extension: path.extname(rel),
      lastModified: stat.mtime.toISOString(),
      sha256,
    };
  }

  public gitBranches(): { current: string; branches: string[] } {
    try {
      const current = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
        cwd: this.workspaceDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      const raw = execFileSync('git', ['branch', '--format=%(refname:short)'], {
        cwd: this.workspaceDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const branches = raw
        .split(/\r?\n/)
        .map((b) => b.trim())
        .filter(Boolean);
      return { current, branches };
    } catch {
      return { current: 'none', branches: [] };
    }
  }

  public gitValidateMerge(): {
    clean: boolean;
    hasConflictMarkers: boolean;
    conflictingFiles: string[];
    diagnostic: string;
  } {
    const files = this.searchFiles();
    const conflictingFiles: string[] = [];
    const markerRegex = /^(?:<{7}\s|={7}$|>{7}\s)/m;

    for (const rel of files) {
      const abs = path.join(this.workspaceDir, rel);
      try {
        const content = this.permissions.safeReadFileSync(abs, 512 * 1024).toString('utf8');
        if (markerRegex.test(content)) {
          conflictingFiles.push(rel);
        }
      } catch {
        // Ignore oversized/protected files
      }
    }

    const status = this.gitStatus();
    for (const u of status.unmerged) {
      if (!conflictingFiles.includes(u)) conflictingFiles.push(u);
    }

    const mergeHead = fs.existsSync(path.join(this.workspaceDir, '.git', 'MERGE_HEAD'));
    const hasConflictMarkers = conflictingFiles.length > 0 || mergeHead;
    return {
      clean: status.clean && !hasConflictMarkers,
      hasConflictMarkers,
      conflictingFiles,
      diagnostic: hasConflictMarkers
        ? `Detected unresolved merge conflict state/markers (${conflictingFiles.join(', ') || 'MERGE_HEAD present'})`
        : `No merge conflict markers detected (branch: ${status.branch}, clean: ${status.clean}).`,
    };
  }

  public snapshotWorkspaceFingerprints(): Map<string, string> {
    const snap = new Map<string, string>();
    for (const rel of this.searchFiles()) {
      if (rel.startsWith('.shellgpt/')) continue;
      const abs = path.join(this.workspaceDir, rel);
      try {
        const stat = fs.lstatSync(abs);
        if (stat.size <= 512 * 1024) {
          const buf = this.permissions.safeReadFileSync(abs, 512 * 1024);
          const hash = crypto.createHash('sha256').update(buf).digest('hex');
          snap.set(rel, hash);
        } else {
          snap.set(rel, `${stat.size}:${stat.mtimeMs}`);
        }
      } catch {
        // Ignore
      }
    }
    return snap;
  }

  public diffWorkspaceFingerprints(
    before: Map<string, string>,
    after: Map<string, string> = this.snapshotWorkspaceFingerprints(),
  ): string[] {
    const modified: string[] = [];
    for (const [rel, hash] of after.entries()) {
      if (before.get(rel) !== hash) {
        modified.push(rel);
      }
    }
    for (const rel of before.keys()) {
      if (!after.has(rel)) {
        modified.push(rel);
      }
    }
    return modified.sort();
  }

  /**
   * Automated Validation Pipeline: only marks verified=true if at least one verification step
   * genuinely ran and all executed steps succeeded.
   */
  public async runVerificationPipeline(options: {
    beforeSnapshot?: Map<string, string>;
    lintCommand?: string;
    typecheckCommand?: string;
    testCommand?: string;
    buildCommand?: string;
    actor?: string;
    sessionId?: string;
    taskId?: string;
    signal?: AbortSignal;
  } = {}): Promise<{
    verified: boolean;
    modifiedFiles: string[];
    steps: Array<{
      step: 'lint' | 'typecheck' | 'test' | 'build';
      command?: string;
      status: 'passed' | 'failed' | 'not_executed';
      exitCode: number | null;
      output: string;
      durationMs: number;
    }>;
    diagnostics: string[];
  }> {
    const modifiedFiles = options.beforeSnapshot
      ? this.diffWorkspaceFingerprints(options.beforeSnapshot)
      : this.gitStatus().modified;

    const steps: Array<{
      step: 'lint' | 'typecheck' | 'test' | 'build';
      command?: string;
      status: 'passed' | 'failed' | 'not_executed';
      exitCode: number | null;
      output: string;
      durationMs: number;
    }> = [];
    const diagnostics: string[] = [];

    const runStep = async (
      stepName: 'lint' | 'typecheck' | 'test' | 'build',
      cmd?: string,
    ): Promise<void> => {
      if (!cmd) {
        steps.push({
          step: stepName,
          status: 'not_executed',
          exitCode: null,
          output: `Step "${stepName}" was not configured for this run (not_executed).`,
          durationMs: 0,
        });
        return;
      }
      const res = await this.runCommand(cmd, {
        actor: options.actor || 'verification-engine',
        signal: options.signal,
      });
      const passed = res.exitCode === 0 && !res.timedOut && !res.cancelled;
      const out = (res.stdout + '\n' + res.stderr).trim().slice(0, 2000);
      steps.push({
        step: stepName,
        command: cmd,
        status: passed ? 'passed' : 'failed',
        exitCode: res.exitCode,
        output: out,
        durationMs: res.durationMs,
      });
      if (this.memory && options.sessionId) {
        this.memory.recordTestResult({
          sessionId: options.sessionId,
          taskId: options.taskId,
          command: cmd,
          passed,
          exitCode: res.exitCode,
          output: `[${stepName.toUpperCase()}] ${out}`,
          durationMs: res.durationMs,
        });
      }
      if (!passed) {
        diagnostics.push(
          `Verification step "${stepName}" (${cmd}) failed with exit code ${res.exitCode}: ${out.slice(0, 300)}`,
        );
      }
    };

    await runStep('lint', options.lintCommand);
    await runStep('typecheck', options.typecheckCommand);
    await runStep('test', options.testCommand);
    await runStep('build', options.buildCommand);

    const anyFailed = steps.some((s) => s.status === 'failed');
    const anyExecuted = steps.some((s) => s.status !== 'not_executed');
    if (!anyExecuted) {
      diagnostics.push('No verification commands were configured or executed.');
    }

    return {
      verified: !anyFailed && anyExecuted,
      modifiedFiles,
      steps,
      diagnostics,
    };
  }
}
