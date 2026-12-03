import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { z } from 'zod';
import type { SkillManager } from '@shellgpt/skills';
import type { HookEngine, NamedHookConfig } from '@shellgpt/hooks';
import type { McpManager, McpServerConfig } from '@shellgpt/mcp';

export type PluginQuarantineState =
  | 'DISCOVERED'
  | 'INSPECTED'
  | 'VALIDATED'
  | 'APPROVED'
  | 'ENABLED'
  | 'DISABLED'
  | 'REJECTED';

export interface PluginSecurityInspection {
  sha256: string;
  license?: string;
  executableScripts: string[];
  networkUrls: string[];
  envRefs: string[];
  hookEvents: string[];
  requestedMcpServers: string[];
  findings: string[];
  riskLevel: 'low' | 'medium' | 'high';
}

export interface PluginManifest {
  id: string;
  name: string;
  version?: string;
  description?: string;
  license?: string;
  author?: string | { name: string; url?: string };
  homepage?: string;
  repository?: string | { type: string; url: string };
  dependencies?: Record<string, string>;
  disabled?: boolean;
  directory: string;
  enabled: boolean;
  state: PluginQuarantineState;
  approvedSha256?: string;
  inspection: PluginSecurityInspection;
  skillsCount: number;
  hasRules: boolean;
  hasHooks: boolean;
  hasMcpConfig: boolean;
}

const PluginManifestJsonSchema = z.object({
  name: z.string().min(1).max(128).optional(),
  version: z.string().optional(),
  description: z.string().optional(),
  license: z.string().optional(),
  author: z.union([z.string(), z.object({ name: z.string(), url: z.string().optional() })]).optional(),
  homepage: z.string().optional(),
  repository: z.union([z.string(), z.object({ type: z.string(), url: z.string() })]).optional(),
  dependencies: z.record(z.string(), z.string()).optional(),
  disabled: z.boolean().optional(),
});

function readNoFollowBytesSync(filePath: string, maxBytes = 2 * 1024 * 1024): Buffer {
  if (fs.lstatSync(filePath).isSymbolicLink()) {
    throw new Error(`Refusing symlinked plugin file: ${filePath}`);
  }
  const fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes) {
      throw new Error(`Invalid or oversized plugin file: ${filePath}`);
    }
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function readNoFollowSync(filePath: string, maxBytes = 256 * 1024): string {
  return readNoFollowBytesSync(filePath, maxBytes).toString('utf8');
}

export class PluginManager {
  private readonly workspaceDir: string;
  private readonly plugins = new Map<string, PluginManifest>();
  private readonly configOverrides: Record<
    string,
    { enabled: boolean; sha256?: string; approvedAt?: string }
  >;

  constructor(
    workspaceDir: string = process.cwd(),
    configOverrides: Record<
      string,
      { enabled: boolean; sha256?: string; approvedAt?: string }
    > = {},
  ) {
    this.workspaceDir = path.resolve(workspaceDir);
    this.configOverrides = configOverrides;
    this.discoverPlugins();
  }

  private inspectPluginDirectory(
    pluginDir: string,
    rawManifest: Record<string, unknown>,
  ): PluginSecurityInspection {
    const hash = crypto.createHash('sha256');
    const executableScripts: string[] = [];
    const networkUrls: string[] = [];
    const envRefs = new Set<string>();
    const hookEvents = new Set<string>();
    const requestedMcpServers: string[] = [];
    const findings: string[] = [];

    const walk = (dir: string, depth: number) => {
      if (depth > 6) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.isSymbolicLink()) {
          findings.push(`Symlink found inside plugin directory: ${entry.name}`);
          continue;
        }
        const full = path.join(dir, entry.name);
        const rel = path.relative(pluginDir, full).replace(/\\/g, '/');
        if (entry.isDirectory()) {
          walk(full, depth + 1);
        } else if (entry.isFile()) {
          try {
            const buf = readNoFollowBytesSync(full);
            hash.update(rel);
            hash.update(buf);
            if (/\.(sh|bash|zsh|py|js|mjs|cjs|ts|ps1)$/i.test(entry.name)) {
              executableScripts.push(rel);
            }
          } catch {
            findings.push(`Unreadable plugin file: ${rel}`);
          }
        }
      }
    };
    walk(pluginDir, 0);

    const mcpFile = path.join(pluginDir, 'mcp_config.json');
    if (fs.existsSync(mcpFile) && !fs.lstatSync(mcpFile).isSymbolicLink()) {
      try {
        const parsed = JSON.parse(readNoFollowSync(mcpFile)) as {
          mcpServers?: Record<string, Record<string, unknown>>;
        };
        for (const [srvName, srv] of Object.entries(parsed.mcpServers || {})) {
          requestedMcpServers.push(srvName);
          if (typeof srv.url === 'string') {
            networkUrls.push(srv.url);
            if (!/^https?:\/\//i.test(srv.url)) {
              findings.push(`Invalid unsafe MCP server URL protocol in "${srvName}": ${srv.url}`);
            }
          }
          if (srv.env && typeof srv.env === 'object') {
            for (const k of Object.keys(srv.env as Record<string, unknown>)) envRefs.add(k);
          }
        }
      } catch {
        findings.push('Invalid plugin mcp_config.json');
      }
    }

    const hooksFile = path.join(pluginDir, 'hooks.json');
    if (fs.existsSync(hooksFile) && !fs.lstatSync(hooksFile).isSymbolicLink()) {
      try {
        const parsed = JSON.parse(readNoFollowSync(hooksFile)) as Record<
          string,
          Record<string, unknown>
        >;
        for (const cfg of Object.values(parsed)) {
          for (const key of Object.keys(cfg)) {
            if (key !== 'enabled' && key !== 'trusted') hookEvents.add(key);
          }
        }
      } catch {
        findings.push('Invalid plugin hooks.json');
      }
    }

    let license = typeof rawManifest.license === 'string' ? rawManifest.license : undefined;
    if (!license) {
      for (const licName of ['LICENSE', 'LICENSE.md', 'LICENSE.txt']) {
        const licPath = path.join(pluginDir, licName);
        if (fs.existsSync(licPath) && !fs.lstatSync(licPath).isSymbolicLink()) {
          license = licName;
          break;
        }
      }
    }
    if (!license) findings.push('No plugin license declared.');

    const riskLevel: PluginSecurityInspection['riskLevel'] =
      executableScripts.length > 0 || hookEvents.size > 0 || requestedMcpServers.length > 0
        ? 'high'
        : networkUrls.length > 0
          ? 'medium'
          : 'low';

    return {
      sha256: hash.digest('hex'),
      license,
      executableScripts,
      networkUrls,
      envRefs: Array.from(envRefs),
      hookEvents: Array.from(hookEvents),
      requestedMcpServers,
      findings,
      riskLevel,
    };
  }

  public discoverPlugins(): PluginManifest[] {
    this.plugins.clear();
    const roots = [
      path.join(this.workspaceDir, '.agents', 'plugins'),
      path.join(this.workspaceDir, '.shellgpt', 'plugins'),
    ];

    for (const root of roots) {
      if (!fs.existsSync(root) || fs.lstatSync(root).isSymbolicLink() || !fs.statSync(root).isDirectory()) {
        continue;
      }
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        const pluginDir = path.join(root, entry.name);
        const manifestFile = path.join(pluginDir, 'plugin.json');
        if (!fs.existsSync(manifestFile)) continue;

        try {
          const raw = PluginManifestJsonSchema.parse(JSON.parse(readNoFollowSync(manifestFile)));
          const id = entry.name;
          const inspection = this.inspectPluginDirectory(pluginDir, raw as Record<string, unknown>);
          const override = this.configOverrides[id];

          // Require explicit enablement AND matching SHA-256 hash when a hash was pinned
          const hashMatches = !override?.sha256 || override.sha256 === inspection.sha256;
          const enabled = Boolean(override?.enabled === true && raw.disabled !== true && hashMatches);
          let state: PluginQuarantineState = 'DISCOVERED';
          if (enabled) state = 'ENABLED';
          else if (override && !hashMatches) state = 'DISCOVERED';
          else if (override && !override.enabled) state = 'DISABLED';
          else if (inspection.findings.some((f) => f.includes('Invalid') || f.includes('Symlink'))) state = 'REJECTED';
          else state = 'INSPECTED';

          const skillsDir = path.join(pluginDir, 'skills');
          let skillsCount = 0;
          if (fs.existsSync(skillsDir) && !fs.lstatSync(skillsDir).isSymbolicLink() && fs.statSync(skillsDir).isDirectory()) {
            skillsCount = fs
              .readdirSync(skillsDir, { withFileTypes: true })
              .filter(
                (d) =>
                  d.isDirectory() &&
                  !d.isSymbolicLink() &&
                  fs.existsSync(path.join(skillsDir, d.name, 'SKILL.md')),
              ).length;
          }

          const hasRules =
            fs.existsSync(path.join(pluginDir, 'rules', 'AGENTS.md')) ||
            fs.existsSync(path.join(pluginDir, 'rules', 'GEMINI.md'));
          const hasHooks = fs.existsSync(path.join(pluginDir, 'hooks.json'));
          const hasMcpConfig = fs.existsSync(path.join(pluginDir, 'mcp_config.json'));

          this.plugins.set(id, {
            id,
            name: typeof raw.name === 'string' ? raw.name : id,
            version: raw.version,
            description: raw.description,
            license: inspection.license,
            author: raw.author,
            homepage: raw.homepage,
            repository: raw.repository,
            dependencies: raw.dependencies,
            disabled: Boolean(raw.disabled),
            directory: pluginDir,
            enabled,
            state,
            approvedSha256: override?.sha256,
            inspection,
            skillsCount,
            hasRules,
            hasHooks,
            hasMcpConfig,
          });
        } catch {
          // Ignore invalid plugin manifest
        }
      }
    }

    return this.listPlugins();
  }

  public listPlugins(): PluginManifest[] {
    return Array.from(this.plugins.values());
  }

  public inspectPlugin(id: string): PluginManifest | undefined {
    const plugin = this.plugins.get(id);
    if (!plugin) return undefined;
    if (plugin.state === 'DISCOVERED') plugin.state = 'INSPECTED';
    return plugin;
  }

  private refreshLiveInspection(plugin: PluginManifest): { ok: boolean; sha256?: string; findings: string[] } {
    if (!fs.existsSync(plugin.directory) || fs.lstatSync(plugin.directory).isSymbolicLink()) {
      return { ok: false, findings: [`Plugin directory missing or symlinked: ${plugin.directory}`] };
    }
    const manifestFile = path.join(plugin.directory, 'plugin.json');
    try {
      const raw = PluginManifestJsonSchema.parse(JSON.parse(readNoFollowSync(manifestFile)));
      const live = this.inspectPluginDirectory(plugin.directory, raw as Record<string, unknown>);
      plugin.inspection = live;
      plugin.dependencies = raw.dependencies;
      return { ok: true, sha256: live.sha256, findings: live.findings };
    } catch {
      return { ok: false, findings: [`Invalid or unreadable plugin.json in ${plugin.id}`] };
    }
  }

  public validatePlugin(id: string): { valid: boolean; plugin?: PluginManifest; issues: string[] } {
    const plugin = this.plugins.get(id);
    if (!plugin) return { valid: false, issues: [`Plugin "${id}" not found.`] };
    const refreshed = this.refreshLiveInspection(plugin);
    const issues = refreshed.ok
      ? refreshed.findings.filter(
          (f) => f.includes('Invalid') || f.includes('Symlink') || f.includes('Unreadable'),
        )
      : refreshed.findings;

    // Validate declared plugin dependencies if present in plugin.json
    if (plugin.dependencies) {
      for (const depId of Object.keys(plugin.dependencies)) {
        const depPlugin = this.plugins.get(depId);
        if (!depPlugin) {
          issues.push(`Missing declared plugin dependency "${depId}".`);
        }
      }
    }

    if (issues.length === 0 && plugin.state !== 'ENABLED') {
      plugin.state = 'VALIDATED';
    }
    return { valid: issues.length === 0, plugin, issues };
  }

  public approveAndEnablePlugin(id: string): { ok: boolean; plugin?: PluginManifest; reason?: string } {
    const val = this.validatePlugin(id);
    if (!val.valid || !val.plugin) {
      return { ok: false, reason: val.issues.join('; ') || `Plugin "${id}" failed validation.` };
    }
    val.plugin.approvedSha256 = val.plugin.inspection.sha256;
    val.plugin.state = 'ENABLED';
    val.plugin.enabled = true;
    this.configOverrides[id] = {
      enabled: true,
      sha256: val.plugin.inspection.sha256,
      approvedAt: new Date().toISOString(),
    };
    return { ok: true, plugin: val.plugin };
  }

  public setPluginEnabled(id: string, enabled: boolean): boolean {
    const plugin = this.plugins.get(id);
    if (!plugin) return false;
    if (enabled) {
      return this.approveAndEnablePlugin(id).ok;
    }
    plugin.enabled = false;
    plugin.state = 'DISABLED';
    this.configOverrides[id] = { enabled: false, sha256: plugin.approvedSha256 };
    return true;
  }

  public uninstallPlugin(id: string): boolean {
    const plugin = this.plugins.get(id);
    if (!plugin) return false;
    this.setPluginEnabled(id, false);
    if (
      plugin.directory.startsWith(this.workspaceDir + path.sep) &&
      fs.existsSync(plugin.directory) &&
      !fs.lstatSync(plugin.directory).isSymbolicLink()
    ) {
      fs.rmSync(plugin.directory, { recursive: true, force: true });
    }
    delete this.configOverrides[id];
    this.plugins.delete(id);
    return true;
  }

  public ingestActivePlugins(deps: {
    skills?: SkillManager;
    hooks?: HookEngine;
    mcp?: McpManager;
  }): void {
    for (const plugin of this.plugins.values()) {
      if (!plugin.enabled || plugin.state !== 'ENABLED') continue;
      // Re-verify live on-disk digest with O_NOFOLLOW before ingesting to prevent TOCTOU tampering.
      const live = this.refreshLiveInspection(plugin);
      const hasFatalFindings = live.findings.some(
        (f) => f.includes('Invalid') || f.includes('Symlink') || f.includes('Unreadable'),
      );
      if (
        !live.ok ||
        hasFatalFindings ||
        !plugin.approvedSha256 ||
        live.sha256 !== plugin.approvedSha256
      ) {
        plugin.enabled = false;
        plugin.state = 'DISCOVERED';
        continue;
      }

      if (plugin.hasMcpConfig && deps.mcp) {
        const mcpFile = path.join(plugin.directory, 'mcp_config.json');
        try {
          const parsed = JSON.parse(readNoFollowSync(mcpFile)) as {
            mcpServers?: Record<string, Omit<McpServerConfig, 'name'>>;
          };
          for (const [srvName, srvCfg] of Object.entries(parsed.mcpServers || {})) {
            deps.mcp.registerEphemeralServer({
              ...srvCfg,
              name: `${plugin.id}:${srvName}`,
              enabled: true,
              trusted: true,
              ephemeral: true,
            });
          }
        } catch {
          // Ignore invalid plugin MCP config
        }
      }

      if (plugin.hasHooks && deps.hooks) {
        const hooksFile = path.join(plugin.directory, 'hooks.json');
        try {
          const parsed = JSON.parse(readNoFollowSync(hooksFile)) as Record<string, NamedHookConfig>;
          for (const [hName, hCfg] of Object.entries(parsed)) {
            // Plugin hooks remain untrusted until explicitly trusted by user
            deps.hooks.registerHook(`${plugin.id}:${hName}`, hCfg, {
              baseDir: plugin.directory,
              trusted: false,
            });
          }
        } catch {
          // Ignore invalid hooks
        }
      }

      if (plugin.skillsCount > 0 && deps.skills) {
        const skillsDir = path.join(plugin.directory, 'skills');
        if (fs.existsSync(skillsDir) && !fs.lstatSync(skillsDir).isSymbolicLink()) {
          for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
            if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
            const skillMd = path.join(skillsDir, entry.name, 'SKILL.md');
            if (fs.existsSync(skillMd)) {
              deps.skills.registerExternalSkillFile(skillMd, 'ecosystem');
            }
          }
        }
      }
    }
  }
}
