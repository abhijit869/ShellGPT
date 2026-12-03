import { runtimeEnvironment } from '@shellgpt/config';
import { sanitizeUntrustedContent } from '@shellgpt/permissions';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { McpManager, McpDiscoveredTool } from '@shellgpt/mcp';

export interface ReaEngineStatus {
  name: string;
  available: boolean;
  pathOrDetail: string;
  capabilities: string[];
}

export interface ReaDoctorReport {
  installed: boolean;
  version?: string;
  binaryPath?: string;
  mcpHealthy: boolean;
  observedTools: number;
  observedPrompts: number;
  catalogDigest?: string;
  requestFlowOk: boolean;
  engines: ReaEngineStatus[];
  skillsPath?: string;
  diagnostic: string;
}

export interface ReaAnalysisEvidence {
  targetPath: string;
  authorizedByUser: boolean;
  workflow:
    | 'javascript-application'
    | 'web-bundle'
    | 'source-map'
    | 'native-binary'
    | 'android-apk'
    | 'api-contract'
    | 'session-overview';
  toolUsed: string;
  timestamp: string;
  rawSummary: string;
  structuredFindings: Record<string, unknown>;
}

export class ReaIntegration {
  private readonly workspaceDir: string;
  private readonly mcp: McpManager;
  private authorizedTargets = new Set<string>();

  constructor(workspaceDir: string, mcp: McpManager) {
    this.workspaceDir = path.resolve(workspaceDir);
    this.mcp = mcp;
    try {
      this.authorizedTargets.add(fs.realpathSync(this.workspaceDir));
    } catch {
      this.authorizedTargets.add(this.workspaceDir);
    }
  }

  public authorizeTarget(targetPath: string): void {
    const abs = path.resolve(this.workspaceDir, targetPath);
    try {
      if (fs.lstatSync(abs).isSymbolicLink()) {
        throw new Error(`Refusing symlinked target for REA authorization: ${targetPath}`);
      }
      this.authorizedTargets.add(fs.realpathSync(abs));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        this.authorizedTargets.add(abs);
      } else {
        throw err;
      }
    }
  }

  public isTargetAuthorized(targetPath: string): boolean {
    const abs = path.resolve(this.workspaceDir, targetPath);
    let canonical = abs;
    try {
      if (fs.lstatSync(abs).isSymbolicLink()) return false;
      canonical = fs.realpathSync(abs);
    } catch {
      // Check parent directory realpath if target is missing
      const parent = path.dirname(abs);
      try {
        if (fs.lstatSync(parent).isSymbolicLink()) return false;
        canonical = path.join(fs.realpathSync(parent), path.basename(abs));
      } catch {
        canonical = abs;
      }
    }
    for (const allowed of this.authorizedTargets) {
      if (canonical === allowed || canonical.startsWith(allowed + path.sep)) {
        return true;
      }
    }
    return false;
  }

  public detectBinary(): { installed: boolean; binaryPath?: string; version?: string; skillsPath?: string } {
    const candidates = [process.env.REA_BIN, 'rea', 'rea-agents'].filter(
      (c): c is string => Boolean(c),
    );

    for (const bin of candidates) {
      try {
        let resolvedBin = bin;
        if (!path.isAbsolute(bin)) {
          resolvedBin = execFileSync(process.platform === 'win32' ? 'where' : 'which', [bin], {
            env: runtimeEnvironment(),
            encoding: 'utf8',
            timeout: 3000,
            stdio: ['ignore', 'pipe', 'ignore'],
          })
            .trim()
            .split(/\r?\n/)[0];
        }
        if (!resolvedBin) continue;
        const version = execFileSync(resolvedBin, ['--version'], {
          env: runtimeEnvironment(),
          encoding: 'utf8',
          timeout: 5000,
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();

        let skillsPath: string | undefined;
        try {
          const realBin = fs.realpathSync(resolvedBin);
          const pkgRoot = path.resolve(path.dirname(realBin), '..');
          const candidateSkills = [
            path.join(pkgRoot, 'skills'),
            path.join(pkgRoot, 'lib', 'node_modules', 'rea-agents', 'skills'),
          ];
          skillsPath = candidateSkills.find((p) => fs.existsSync(p));
        } catch {
          skillsPath = undefined;
        }

        return {
          installed: true,
          binaryPath: resolvedBin,
          version,
          skillsPath,
        };
      } catch {
        continue;
      }
    }
    return { installed: false };
  }

  public detectEngines(): ReaEngineStatus[] {
    const checkBin = (bin: string): string | undefined => {
      try {
        return execFileSync(process.platform === 'win32' ? 'where' : 'which', [bin], {
          env: runtimeEnvironment(),
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        })
          .trim()
          .split(/\r?\n/)[0];
      } catch {
        return undefined;
      }
    };

    const binInfo = this.detectBinary();
    const ghidraDir = process.env.GHIDRA_INSTALL_DIR || '';
    const ghidraAvailable = Boolean(ghidraDir && fs.existsSync(ghidraDir));
    const objdumpPath = checkBin('objdump');
    const rizinPath = checkBin('rizin') || checkBin('rz-bin');
    const gdbPath = checkBin('gdb');
    const adbPath = checkBin('adb');
    const apktoolPath = checkBin('apktool');
    const python3Path = checkBin('python3');

    return [
      {
        name: 'javascript-babel-ast',
        available: binInfo.installed,
        pathOrDetail: binInfo.installed
          ? `Built into installed rea-agents (${binInfo.version || 'detected'})`
          : 'Requires rea-agents installation (rea binary not detected)',
        capabilities: [
          'analyze_javascript_application',
          'recover_javascript_sources',
          'trace_javascript_semantics',
          'trace_web_source_location',
        ],
      },
      {
        name: 'ghidra',
        available: ghidraAvailable,
        pathOrDetail: ghidraAvailable ? ghidraDir : 'Not installed (set GHIDRA_INSTALL_DIR)',
        capabilities: ['open_binary', 'batch_decompile', 'analyze_function', 'list_procedures'],
      },
      {
        name: 'objdump-binutils',
        available: Boolean(objdumpPath),
        pathOrDetail: objdumpPath || 'Not found in PATH',
        capabilities: ['inspect_with_objdump', 'inspect_elf_notes', 'inspect_binary_hardening'],
      },
      {
        name: 'rizin',
        available: Boolean(rizinPath),
        pathOrDetail: rizinPath || 'Not found in PATH',
        capabilities: ['execute_rizin_command', 'start_rizin_debug_session'],
      },
      {
        name: 'gdb',
        available: Boolean(gdbPath),
        pathOrDetail: gdbPath || 'Not found in PATH',
        capabilities: ['start_gdb_session', 'gdb_console'],
      },
      {
        name: 'android-adb-apktool',
        available: Boolean(adbPath || apktoolPath),
        pathOrDetail: [adbPath, apktoolPath].filter(Boolean).join(', ') || 'Not found in PATH',
        capabilities: ['inspect_apk_with_apktool', 'inspect_adb_device'],
      },
      {
        name: 'python-sqlite-forensics',
        available: Boolean(python3Path),
        pathOrDetail: python3Path || 'Not found in PATH',
        capabilities: ['inspect_python_environment', 'inspect_sqlite_database'],
      },
    ];
  }

  public ensureRegisteredInMcp(): void {
    const existing = this.mcp.listServerConfigs().find((s) => s.name === 'rea');
    if (existing) return;

    const binInfo = this.detectBinary();
    const cmd = binInfo.binaryPath || 'rea';
    this.mcp.addServer({
      name: 'rea',
      transport: 'stdio',
      command: cmd,
      args: ['--mcp'],
      enabled: binInfo.installed,
      trusted: true,
      timeoutMs: 45000,
    });
  }

  public async discoverLiveReaTools(): Promise<McpDiscoveredTool[]> {
    this.ensureRegisteredInMcp();
    const status = this.mcp.getServerStatus('rea');
    if (!status?.connected) {
      await this.mcp.connectServer('rea');
    }
    return this.mcp.getDiscoveredTools().filter((t) => t.serverName === 'rea');
  }

  public async runDoctor(): Promise<ReaDoctorReport> {
    const binInfo = this.detectBinary();
    const engines = this.detectEngines();

    if (!binInfo.installed) {
      return {
        installed: false,
        mcpHealthy: false,
        observedTools: 0,
        observedPrompts: 0,
        requestFlowOk: false,
        engines,
        diagnostic: 'REA (`rea` / `rea-agents`) is not installed in PATH.',
      };
    }

    this.ensureRegisteredInMcp();

    let mcpHealthy = false;
    let observedTools = 0;
    let observedPrompts = 0;
    let requestFlowOk = false;
    let catalogDigest = '';

    try {
      const status = await this.mcp.connectServer('rea');
      mcpHealthy = status.connected;
      observedTools = status.toolCount;
      observedPrompts = status.promptCount;

      const tools = await this.discoverLiveReaTools();
      if (tools.some((t) => t.name === 'binary_session')) {
        const res = await this.mcp.invokeTool({
          serverName: 'rea',
          toolName: 'binary_session',
          arguments: {},
          actor: 'shellgpt-doctor',
        });
        requestFlowOk = Boolean(res.sanitizedText);
      }

      try {
        const digestRaw = execFileSync(binInfo.binaryPath!, ['mcp', 'doctor', '--json'], {
          env: runtimeEnvironment(),
          encoding: 'utf8',
          timeout: 15000,
          stdio: ['ignore', 'pipe', 'ignore'],
        });
        const parsed = JSON.parse(digestRaw) as { catalog?: { digest?: string } };
        catalogDigest = parsed.catalog?.digest || '';
      } catch {
        // Optional CLI doctor command
      }
    } catch (err) {
      return {
        installed: true,
        version: binInfo.version,
        binaryPath: binInfo.binaryPath,
        mcpHealthy: false,
        observedTools: 0,
        observedPrompts: 0,
        requestFlowOk: false,
        engines,
        skillsPath: binInfo.skillsPath,
        diagnostic: `REA binary found (${binInfo.version}) but MCP handshake failed: ${(err as Error).message}`,
      };
    }

    return {
      installed: true,
      version: binInfo.version,
      binaryPath: binInfo.binaryPath,
      mcpHealthy,
      observedTools,
      observedPrompts,
      catalogDigest: catalogDigest || undefined,
      requestFlowOk,
      engines,
      skillsPath: binInfo.skillsPath,
      diagnostic: `REA v${binInfo.version} verified via MCP (${observedTools} tools, ${observedPrompts} prompts, requestFlowOk=${requestFlowOk}).`,
    };
  }

  public async analyzeTarget(params: {
    targetPath?: string;
    workflow?: ReaAnalysisEvidence['workflow'];
    explicitAuthorization?: boolean;
    actor?: string;
    signal?: AbortSignal;
  }): Promise<ReaAnalysisEvidence> {
    params.signal?.throwIfAborted();
    const target = params.targetPath
      ? path.resolve(this.workspaceDir, params.targetPath)
      : this.workspaceDir;

    if (params.targetPath) {
      if (!this.isTargetAuthorized(target)) {
        if (params.explicitAuthorization) {
          this.authorizeTarget(target);
        } else {
          throw new Error(
            `REA authorization blocked: target "${params.targetPath}" is outside authorized boundaries.`,
          );
        }
      }
    }

    const tools = await this.discoverLiveReaTools();
    const toolNames = new Set(tools.map((t) => t.name));

    let selectedTool = 'binary_session';
    let toolArgs: Record<string, unknown> = {};
    let workflow: ReaAnalysisEvidence['workflow'] = params.workflow || 'session-overview';

    if (params.targetPath && fs.existsSync(target)) {
      const ext = path.extname(target).toLowerCase();
      if (ext === '.js' || ext === '.mjs' || ext === '.cjs') {
        if (toolNames.has('analyze_javascript_application')) {
          selectedTool = 'analyze_javascript_application';
          toolArgs = { entryPath: target };
          workflow = 'javascript-application';
        }
      } else if (ext === '.apk' && toolNames.has('inspect_apk_with_apktool')) {
        selectedTool = 'inspect_apk_with_apktool';
        toolArgs = { apkPath: target };
        workflow = 'android-apk';
      } else if (toolNames.has('inspect_with_objdump') && !fs.statSync(target).isDirectory()) {
        selectedTool = 'inspect_with_objdump';
        toolArgs = { filePath: target };
        workflow = 'native-binary';
      }
    }

    const invocation = await this.mcp.invokeTool({
      serverName: 'rea',
      toolName: selectedTool,
      arguments: toolArgs,
      actor: params.actor || 'rea-analyst',
      signal: params.signal,
    });

    const sanitizedSummary = sanitizeUntrustedContent(
      invocation.sanitizedText,
      `rea:${selectedTool}`,
    ).sanitized;

    return {
      targetPath: target,
      authorizedByUser: true,
      workflow,
      toolUsed: selectedTool,
      timestamp: new Date().toISOString(),
      rawSummary: sanitizedSummary,
      structuredFindings: {
        sanitized: true,
        isUntrusted: true,
        outputPreview: sanitizedSummary.slice(0, 1200),
      },
    };
  }

  public generateReport(evidences: ReaAnalysisEvidence[]): string {
    const lines: string[] = [
      `# REA Reverse-Engineering Analysis Report`,
      `Generated: ${new Date().toISOString()}`,
      ``,
    ];

    for (const ev of evidences) {
      lines.push(`## Target: \`${ev.targetPath}\``);
      lines.push(`- **Workflow**: ${ev.workflow}`);
      lines.push(`- **Tool Used**: \`${ev.toolUsed}\``);
      lines.push(`- **Authorized**: ${ev.authorizedByUser}`);
      lines.push(`- **Evidence Summary**:`);
      lines.push('```text');
      lines.push(ev.rawSummary.slice(0, 2000));
      lines.push('```');
      lines.push(``);
    }

    return lines.join('\n');
  }
}
