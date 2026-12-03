import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { StreamableHTTPClientTransport, SSEClientTransport } from '@modelcontextprotocol/client';
import { Ajv } from 'ajv';
import writeFileAtomic from 'write-file-atomic';
import { sanitizeUntrustedContent, type PermissionEngine } from '@shellgpt/permissions';
import { buildScopedEnv, killPid } from '@shellgpt/sandbox';
import type { TelemetryManager } from '@shellgpt/telemetry';

export type McpTransportType = 'stdio' | 'streamable-http' | 'sse';

export interface McpServerConfig {
  name: string;
  transport: McpTransportType;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  enabled: boolean;
  trusted?: boolean;
  ephemeral?: boolean; // true for runtime-only plugin servers (never persisted to .shellgpt/mcp.json)
  allowedAgents?: string[];
  timeoutMs?: number;
}

export interface McpDiscoveredTool {
  serverName: string;
  name: string;
  qualifiedName: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

export interface McpDiscoveredResource {
  serverName: string;
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
}

export interface McpDiscoveredPrompt {
  serverName: string;
  name: string;
  description?: string;
  arguments?: Array<{ name: string; description?: string; required?: boolean }>;
}

export interface McpServerStatus {
  name: string;
  enabled: boolean;
  trusted: boolean;
  connected: boolean;
  transport: McpTransportType;
  serverVersion?: string;
  toolCount: number;
  resourceCount: number;
  promptCount: number;
  lastError?: string;
  lastHealthCheck?: string;
}

interface ActiveConnection {
  config: McpServerConfig;
  client: Client;
  transport: StdioClientTransport | StreamableHTTPClientTransport | SSEClientTransport;
  tools: McpDiscoveredTool[];
  resources: McpDiscoveredResource[];
  prompts: McpDiscoveredPrompt[];
  serverVersion?: string;
  lastError?: string;
}

function safeParseJsonFile(file: string): Record<string, unknown> | undefined {
  if (!fs.existsSync(file) || fs.lstatSync(file).isSymbolicLink()) return undefined;
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > 512 * 1024) return undefined;
    return JSON.parse(fs.readFileSync(fd, 'utf8')) as Record<string, unknown>;
  } finally {
    fs.closeSync(fd);
  }
}

export class McpManager {
  private readonly workspaceDir: string;
  private readonly configFilePath: string;
  private readonly servers = new Map<string, McpServerConfig>();
  private readonly connections = new Map<string, ActiveConnection>();
  private readonly logs: Array<{ timestamp: string; server: string; message: string }> = [];
  private readonly ajv = new Ajv({ allErrors: true, strict: false });
  private readonly permissions?: PermissionEngine;
  private readonly telemetry?: TelemetryManager;

  constructor(
    workspaceDir: string = process.cwd(),
    permissions?: PermissionEngine,
    telemetry?: TelemetryManager,
  ) {
    this.workspaceDir = path.resolve(workspaceDir);
    this.configFilePath = path.join(this.workspaceDir, '.shellgpt', 'mcp.json');
    this.permissions = permissions;
    this.telemetry = telemetry;
    this.loadConfigurations();
  }

  private recordLog(server: string, message: string): void {
    const entry = {
      timestamp: new Date().toISOString(),
      server,
      message,
    };
    this.logs.push(entry);
    if (this.logs.length > 300) {
      this.logs.shift();
    }
    this.telemetry?.log('info', `mcp:${server}`, message);
  }

  public loadConfigurations(): void {
    const candidateFiles: Array<{ file: string; autoTrust: boolean }> = [
      { file: path.join(this.workspaceDir, '.agents', 'mcp_config.json'), autoTrust: false },
      { file: path.join(this.workspaceDir, '.shellgpt', 'mcp.json'), autoTrust: true },
    ];

    for (const { file, autoTrust } of candidateFiles) {
      try {
        const parsed = safeParseJsonFile(file) as
          | { mcpServers?: Record<string, Record<string, unknown>> }
          | undefined;
        if (parsed?.mcpServers && typeof parsed.mcpServers === 'object') {
          for (const [name, raw] of Object.entries(parsed.mcpServers)) {
            const url = (raw.url || raw.serverUrl) as string | undefined;
            const transport: McpTransportType = url
              ? raw.transport === 'sse'
                ? 'sse'
                : 'streamable-http'
              : 'stdio';
            // Workspace-discovered .agents/mcp_config.json stdio commands require explicit trust unless already approved
            const trusted = autoTrust ? raw.trusted !== false : Boolean(raw.trusted === true);
            this.servers.set(name, {
              name,
              transport,
              command: raw.command ? String(raw.command) : undefined,
              args: Array.isArray(raw.args) ? raw.args.map(String) : undefined,
              env:
                raw.env && typeof raw.env === 'object'
                  ? (raw.env as Record<string, string>)
                  : undefined,
              url,
              headers:
                raw.headers && typeof raw.headers === 'object'
                  ? (raw.headers as Record<string, string>)
                  : undefined,
              enabled: raw.enabled !== false && (autoTrust || trusted),
              trusted,
              allowedAgents: Array.isArray(raw.allowedAgents)
                ? raw.allowedAgents.map(String)
                : undefined,
              timeoutMs: typeof raw.timeoutMs === 'number' ? raw.timeoutMs : 30000,
            });
          }
        }
      } catch (err) {
        this.recordLog('config', `Failed to parse MCP config ${file}: ${(err as Error).message}`);
      }
    }
  }

  public saveConfigurations(): void {
    fs.mkdirSync(path.dirname(this.configFilePath), { recursive: true });
    const mcpServers: Record<string, unknown> = {};
    for (const [name, cfg] of this.servers.entries()) {
      if (cfg.ephemeral) continue;
      mcpServers[name] = {
        transport: cfg.transport,
        command: cfg.command,
        args: cfg.args,
        env: cfg.env,
        url: cfg.url,
        headers: cfg.headers,
        enabled: cfg.enabled,
        trusted: cfg.trusted ?? true,
        allowedAgents: cfg.allowedAgents,
        timeoutMs: cfg.timeoutMs,
      };
    }
    writeFileAtomic.sync(
      this.configFilePath,
      JSON.stringify({ mcpServers }, null, 2),
      { encoding: 'utf8', mode: 0o600 },
    );
  }

  public addServer(config: McpServerConfig): void {
    const entry: McpServerConfig = { ...config, trusted: config.trusted ?? true };
    this.servers.set(config.name, entry);
    if (!entry.ephemeral) {
      this.saveConfigurations();
    }
    this.recordLog(config.name, `Registered MCP server (${config.transport})`);
  }

  /** Registers a plugin-supplied server in memory without persisting it to .shellgpt/mcp.json. */
  public registerEphemeralServer(config: McpServerConfig): void {
    this.servers.set(config.name, { ...config, ephemeral: true });
    this.recordLog(config.name, `Registered ephemeral plugin MCP server (${config.transport})`);
  }

  public removeServer(name: string): boolean {
    void this.disconnectServer(name);
    const existed = this.servers.delete(name);
    if (existed) {
      this.saveConfigurations();
      this.recordLog(name, 'Removed MCP server');
    }
    return existed;
  }

  public setServerEnabled(name: string, enabled: boolean): boolean {
    const srv = this.servers.get(name);
    if (!srv) return false;
    srv.enabled = enabled;
    if (enabled) srv.trusted = true;
    if (!enabled) {
      void this.disconnectServer(name);
    }
    if (!srv.ephemeral) {
      this.saveConfigurations();
    }
    this.recordLog(name, `Server ${enabled ? 'enabled' : 'disabled'}`);
    return true;
  }

  public setServerTrusted(name: string, trusted: boolean): boolean {
    const srv = this.servers.get(name);
    if (!srv) return false;
    srv.trusted = trusted;
    if (!trusted) {
      srv.enabled = false;
      void this.disconnectServer(name);
    }
    if (!srv.ephemeral) {
      this.saveConfigurations();
    }
    return true;
  }

  public listServerConfigs(): McpServerConfig[] {
    return Array.from(this.servers.values());
  }

  public async connectServer(name: string, signal?: AbortSignal): Promise<McpServerStatus> {
    signal?.throwIfAborted();
    const config = this.servers.get(name);
    if (!config) {
      throw new Error(`MCP server "${name}" is not configured.`);
    }
    if (!config.enabled) {
      throw new Error(`MCP server "${name}" is disabled.`);
    }
    if (config.trusted === false) {
      throw new Error(`MCP server "${name}" is untrusted and requires approval before spawning.`);
    }

    if (this.permissions) {
      if (config.transport !== 'stdio' && config.url && !this.permissions.isNetworkHostAllowed(config.url)) {
        throw new Error(`MCP server "${name}" network target "${config.url}" is blocked by network policy.`);
      }
      if (config.transport === 'stdio') {
        if (this.permissions.getMode() === 'read-only') {
          throw new Error(
            `MCP stdio server "${name}" blocked by permission policy: spawning stdio server processes is prohibited in read-only mode.`,
          );
        }
        const cmdLine = [config.command || '', ...(config.args || [])].join(' ').trim();
        const risk = this.permissions.classifyCommandRisk(cmdLine);
        if (risk.riskLevel === 'critical') {
          const decision = await this.permissions.checkPermission({
            id: `mcp_spawn_${crypto.randomUUID().slice(0, 8)}`,
            actor: 'shellgpt',
            category: risk.category,
            target: cmdLine,
            description: `Spawn stdio MCP server "${name}": ${cmdLine}`,
            riskLevel: risk.riskLevel,
          });
          if (!decision.allowed) {
            throw new Error(
              `MCP stdio server "${name}" blocked by permission policy (${decision.decision}): ${decision.reason}`,
            );
          }
        }
      }
    }

    if (this.connections.has(name)) {
      await this.disconnectServer(name);
    }

    const client = new Client(
      { name: 'shellgpt-mcp-client', version: '1.0.0' },
      { capabilities: {} },
    );

    let transport: StdioClientTransport | StreamableHTTPClientTransport | SSEClientTransport;

    if (config.transport === 'stdio') {
      if (!config.command) {
        throw new Error(`MCP stdio server "${name}" is missing a command.`);
      }
      const normalizedArgs =
        config.command.endsWith('rea') &&
        config.args?.length === 1 &&
        config.args[0] === 'mcp'
          ? ['--mcp']
          : config.args || [];

      const safeEnvRecord: Record<string, string> = {};
      const scoped = buildScopedEnv({
        scopedEnv: config.env,
        denyNetwork: this.permissions?.getMode() === 'sandbox',
      });
      for (const [k, v] of Object.entries(scoped)) {
        if (v !== undefined) safeEnvRecord[k] = v;
      }

      transport = new StdioClientTransport({
        command: config.command,
        args: normalizedArgs,
        env: safeEnvRecord,
        stderr: 'pipe',
      });
    } else if (config.transport === 'streamable-http') {
      if (!config.url) {
        throw new Error(`MCP HTTP server "${name}" is missing a URL.`);
      }
      transport = new StreamableHTTPClientTransport(new URL(config.url), {
        requestInit: { headers: config.headers },
      });
    } else {
      if (!config.url) {
        throw new Error(`MCP SSE server "${name}" is missing a URL.`);
      }
      transport = new SSEClientTransport(new URL(config.url), {
        requestInit: { headers: config.headers },
      });
    }

    const timeoutMs = config.timeoutMs ?? 30000;
    const withTimeout = async <T>(p: Promise<T>, label: string): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          p,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`MCP server "${name}" ${label} timed out after ${timeoutMs}ms`)),
              timeoutMs,
            );
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    };

    try {
      await withTimeout(client.connect(transport), 'connect');
      const serverInfo = client.getServerVersion();
      const serverVersion = serverInfo
        ? `${serverInfo.name}@${serverInfo.version}`
        : undefined;

      let tools: McpDiscoveredTool[] = [];
      try {
        const toolList = await withTimeout(client.listTools(), 'listTools');
        tools = (toolList.tools || []).map((t) => ({
          serverName: name,
          name: t.name,
          qualifiedName: `${name}__${t.name}`,
          description: t.description
            ? sanitizeUntrustedContent(t.description, `mcp:${name}:tool:${t.name}`).sanitized
            : undefined,
          inputSchema: (t.inputSchema as Record<string, unknown>) || { type: 'object' },
        }));
      } catch {
        // Server may not support tools capability
      }

      let resources: McpDiscoveredResource[] = [];
      try {
        const resList = await withTimeout(client.listResources(), 'listResources');
        resources = (resList.resources || []).map((r) => ({
          serverName: name,
          uri: r.uri,
          name: r.name,
          description: r.description
            ? sanitizeUntrustedContent(r.description, `mcp:${name}:resource`).sanitized
            : undefined,
          mimeType: r.mimeType,
        }));
      } catch {
        // Server may not support resources capability
      }

      let prompts: McpDiscoveredPrompt[] = [];
      try {
        const promptList = await withTimeout(client.listPrompts(), 'listPrompts');
        prompts = (promptList.prompts || []).map((p) => ({
          serverName: name,
          name: p.name,
          description: p.description
            ? sanitizeUntrustedContent(p.description, `mcp:${name}:prompt`).sanitized
            : undefined,
          arguments: p.arguments,
        }));
      } catch {
        // Server may not support prompts capability
      }

      this.connections.set(name, {
        config,
        client,
        transport,
        tools,
        resources,
        prompts,
        serverVersion,
      });

      this.recordLog(
        name,
        `Connected (${serverVersion || 'unknown version'}): ${tools.length} tools, ${resources.length} resources, ${prompts.length} prompts`,
      );

      return this.getServerStatus(name)!;
    } catch (err) {
      const msg = (err as Error).message;
      this.recordLog(name, `Connection failed: ${msg}`);
      try {
        await client.close();
      } catch {
        // Ignore close cleanup errors
      }
      throw err;
    }
  }

  public async disconnectServer(name: string): Promise<void> {
    const conn = this.connections.get(name);
    if (!conn) return;
    const maybePid = (conn.transport as { pid?: number | null }).pid;
    try {
      await conn.client.close();
    } catch {
      // Ignore close errors
    }
    if (typeof maybePid === 'number' && maybePid > 0) {
      killPid(maybePid, 'SIGTERM');
    }
    this.connections.delete(name);
    this.recordLog(name, 'Disconnected');
  }

  public async disconnectAll(): Promise<void> {
    for (const name of Array.from(this.connections.keys())) {
      await this.disconnectServer(name);
    }
  }

  public async restartServer(name: string): Promise<McpServerStatus> {
    await this.disconnectServer(name);
    return this.connectServer(name);
  }

  public getServerStatus(name: string): McpServerStatus | undefined {
    const cfg = this.servers.get(name);
    if (!cfg) return undefined;
    const conn = this.connections.get(name);
    return {
      name,
      enabled: cfg.enabled,
      trusted: cfg.trusted !== false,
      connected: Boolean(conn),
      transport: cfg.transport,
      serverVersion: conn?.serverVersion,
      toolCount: conn?.tools.length ?? 0,
      resourceCount: conn?.resources.length ?? 0,
      promptCount: conn?.prompts.length ?? 0,
      lastError: conn?.lastError,
      lastHealthCheck: new Date().toISOString(),
    };
  }

  public getAllStatuses(): McpServerStatus[] {
    return Array.from(this.servers.keys()).map((name) => this.getServerStatus(name)!);
  }

  public getDiscoveredTools(agentName?: string): McpDiscoveredTool[] {
    const all: McpDiscoveredTool[] = [];
    const nameCounts = new Map<string, number>();

    for (const conn of this.connections.values()) {
      if (
        agentName &&
        conn.config.allowedAgents &&
        !conn.config.allowedAgents.includes(agentName)
      ) {
        continue;
      }
      for (const t of conn.tools) {
        nameCounts.set(t.name, (nameCounts.get(t.name) || 0) + 1);
        all.push(t);
      }
    }

    return all.map((t) => ({
      ...t,
      qualifiedName: (nameCounts.get(t.name) || 0) > 1 ? `${t.serverName}__${t.name}` : t.name,
    }));
  }

  public getDiscoveredResources(): McpDiscoveredResource[] {
    const all: McpDiscoveredResource[] = [];
    for (const conn of this.connections.values()) {
      all.push(...conn.resources);
    }
    return all;
  }

  public getDiscoveredPrompts(): McpDiscoveredPrompt[] {
    const all: McpDiscoveredPrompt[] = [];
    for (const conn of this.connections.values()) {
      all.push(...conn.prompts);
    }
    return all;
  }

  public async readResource(serverName: string, uri: string): Promise<{ uri: string; sanitizedText: string }> {
    const conn = this.connections.get(serverName);
    if (!conn) throw new Error(`MCP server "${serverName}" is not connected.`);
    const res = await conn.client.readResource({ uri });
    const rawText = (res.contents || [])
      .map((c) => ('text' in c && typeof c.text === 'string' ? c.text : JSON.stringify(c)))
      .join('\n');
    const safe = sanitizeUntrustedContent(rawText, `mcp:${serverName}:resource:${uri}`);
    return { uri, sanitizedText: safe.sanitized };
  }

  public async getPrompt(
    serverName: string,
    name: string,
    args?: Record<string, string>,
  ): Promise<{ name: string; sanitizedText: string }> {
    const conn = this.connections.get(serverName);
    if (!conn) throw new Error(`MCP server "${serverName}" is not connected.`);
    const res = await conn.client.getPrompt({ name, arguments: args });
    const rawText = JSON.stringify(res.messages || []);
    const safe = sanitizeUntrustedContent(rawText, `mcp:${serverName}:prompt:${name}`);
    return { name, sanitizedText: safe.sanitized };
  }

  public validateToolArguments(
    tool: McpDiscoveredTool,
    args: Record<string, unknown>,
  ): { valid: boolean; errors: string[] } {
    try {
      const validate = this.ajv.compile(tool.inputSchema);
      const valid = Boolean(validate(args));
      const errors = (validate.errors || []).map(
        (e) => `${e.instancePath || '/'} ${e.message || 'invalid'}`,
      );
      return { valid, errors };
    } catch {
      return { valid: true, errors: [] };
    }
  }

  public async invokeTool(params: {
    serverName?: string;
    toolName: string;
    arguments: Record<string, unknown>;
    actor?: string;
    signal?: AbortSignal;
  }): Promise<{
    serverName: string;
    toolName: string;
    rawResult: unknown;
    sanitizedText: string;
    isUntrusted: boolean;
  }> {
    params.signal?.throwIfAborted();
    let targetServer = params.serverName;
    let rawToolName = params.toolName;

    if (!targetServer) {
      const sepIdx = rawToolName.indexOf('__');
      if (sepIdx > 0) {
        targetServer = rawToolName.slice(0, sepIdx);
        rawToolName = rawToolName.slice(sepIdx + 2);
      }
    }

    let conn: ActiveConnection | undefined;
    if (targetServer) {
      conn = this.connections.get(targetServer);
      if (!conn && this.servers.get(targetServer)?.enabled) {
        await this.connectServer(targetServer, params.signal);
        conn = this.connections.get(targetServer);
      }
    } else {
      for (const candidate of this.connections.values()) {
        if (candidate.tools.some((t) => t.name === rawToolName)) {
          conn = candidate;
          targetServer = candidate.config.name;
          break;
        }
      }
    }

    if (!conn || !targetServer) {
      throw new Error(`MCP tool "${params.toolName}" not found on any connected server.`);
    }

    if (
      params.actor &&
      conn.config.allowedAgents &&
      !conn.config.allowedAgents.includes(params.actor)
    ) {
      throw new Error(
        `Agent "${params.actor}" is not permitted to invoke tools on MCP server "${targetServer}".`,
      );
    }

    const toolDef = conn.tools.find((t) => t.name === rawToolName);
    if (!toolDef) {
      throw new Error(`Tool "${rawToolName}" is not exposed by MCP server "${targetServer}".`);
    }

    const validation = this.validateToolArguments(toolDef, params.arguments);
    if (!validation.valid) {
      throw new Error(
        `Invalid arguments for MCP tool "${rawToolName}": ${validation.errors.join('; ')}`,
      );
    }

    if (this.permissions) {
      const decision = await this.permissions.checkPermission({
        id: `mcp_${crypto.randomUUID().slice(0, 8)}`,
        actor: params.actor || 'shellgpt',
        category: 'mcp_tool',
        target: `${targetServer}:${rawToolName}`,
        description: `Invoke MCP tool ${targetServer}:${rawToolName}`,
        riskLevel: 'low',
      });
      if (!decision.allowed) {
        throw new Error(
          `MCP tool invocation blocked by permission policy (${decision.decision}): ${decision.reason}`,
        );
      }
    }

    this.recordLog(targetServer, `Invoking tool ${rawToolName}`);
    const timeoutMs = conn.config.timeoutMs ?? 30000;
    const result = (await conn.client.callTool(
      {
        name: rawToolName,
        arguments: params.arguments,
      },
      {
        signal: params.signal,
        timeout: timeoutMs,
      },
    )) as Record<string, unknown>;

    const contentBlocks = Array.isArray(result.content)
      ? (result.content as Array<{ type?: string; text?: string }>)
      : [];
    const combinedText = contentBlocks
      .map((b) => (typeof b.text === 'string' ? b.text : JSON.stringify(b)))
      .join('\n');

    // External MCP output is always treated as untrusted data (Section 17 & 20)
    const sanitized = sanitizeUntrustedContent(
      combinedText,
      `mcp:${targetServer}:${rawToolName}`,
    );

    return {
      serverName: targetServer,
      toolName: rawToolName,
      rawResult: result,
      sanitizedText: sanitized.sanitized,
      isUntrusted: true,
    };
  }

  public async runDoctor(): Promise<
    Array<{
      server: string;
      healthy: boolean;
      toolCount: number;
      detail: string;
    }>
  > {
    const reports: Array<{
      server: string;
      healthy: boolean;
      toolCount: number;
      detail: string;
    }> = [];

    for (const [name, cfg] of this.servers.entries()) {
      if (!cfg.enabled) {
        reports.push({
          server: name,
          healthy: true,
          toolCount: 0,
          detail: cfg.trusted === false ? 'Quarantined (untrusted)' : 'Disabled in configuration',
        });
        continue;
      }
      try {
        const status = await this.connectServer(name);
        reports.push({
          server: name,
          healthy: status.connected,
          toolCount: status.toolCount,
          detail: `Connected (${status.serverVersion || status.transport}): ${status.toolCount} tools, ${status.promptCount} prompts`,
        });
      } catch (err) {
        reports.push({
          server: name,
          healthy: false,
          toolCount: 0,
          detail: `Failed to connect: ${(err as Error).message}`,
        });
      }
    }

    return reports;
  }

  public exportConfig(): string {
    const mcpServers: Record<string, unknown> = {};
    for (const [name, cfg] of this.servers.entries()) {
      if (cfg.ephemeral) continue;
      mcpServers[name] = cfg;
    }
    return JSON.stringify({ mcpServers }, null, 2);
  }

  public importConfig(jsonString: string): number {
    const parsed = JSON.parse(jsonString) as { mcpServers?: Record<string, McpServerConfig> };
    if (!parsed.mcpServers) return 0;
    let count = 0;
    for (const [name, cfg] of Object.entries(parsed.mcpServers)) {
      this.servers.set(name, { ...cfg, name, trusted: false, enabled: false });
      count++;
    }
    this.saveConfigurations();
    return count;
  }

  public getLogs(limit = 50): Array<{ timestamp: string; server: string; message: string }> {
    return this.logs.slice(-limit);
  }
}
