import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import YAML from 'yaml';
import { z } from 'zod';
export * from './features.ts';

export interface HermesDiscoveredItem {
  kind: 'config' | 'instructions' | 'skill' | 'mcp' | 'plugin';
  source: string;
  relativePath: string;
  status: 'compatible' | 'quarantined' | 'skipped' | 'invalid';
  reason?: string;
  data?: Record<string, unknown>;
  text?: string;
}

export interface HermesImportReport {
  schemaVersion: 1;
  hermesHome: string;
  dryRun: boolean;
  discovered: HermesDiscoveredItem[];
  operations: Array<{
    source: string;
    destination?: string;
    status: 'planned' | 'imported' | 'quarantined' | 'skipped' | 'conflict';
    reason?: string;
  }>;
  warnings: string[];
}

const MAX_BYTES = 256 * 1024;
const SAFE_SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

function safeReadNoFollow(root: string, relative: string): string {
  const target = path.resolve(root, relative);
  const rel = path.relative(path.resolve(root), target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Path escapes Hermes home scope.');
  }
  let cur = path.resolve(root);
  if (fs.lstatSync(cur).isSymbolicLink()) {
    throw new Error('Refusing symlinked Hermes root directory.');
  }
  for (const part of rel.split(path.sep).filter(Boolean)) {
    cur = path.join(cur, part);
    if (fs.lstatSync(cur).isSymbolicLink()) {
      throw new Error(`Refusing symlinked path inside Hermes directory: ${part}`);
    }
  }
  const fd = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_BYTES) {
      throw new Error('Hermes file must be a regular file <= 256 KiB.');
    }
    return fs.readFileSync(fd, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Strips credential-bearing keys from imported Hermes config.yaml so secrets and
 * private tokens from $HERMES_HOME/.env or api keys are never copied.
 */
function sanitizeHermesConfig(raw: Record<string, unknown>): {
  safeConfig: Record<string, unknown>;
  mcpServers?: Record<string, unknown>;
  strippedFields: string[];
} {
  const safeConfig: Record<string, unknown> = {};
  const strippedFields: string[] = [];
  let mcpServers: Record<string, unknown> | undefined;

  for (const [k, v] of Object.entries(raw)) {
    if (/api[_-]?key|token|secret|password|auth|credential|env/i.test(k)) {
      strippedFields.push(k);
      continue;
    }
    if (k === 'mcp_servers' && v && typeof v === 'object' && !Array.isArray(v)) {
      mcpServers = v as Record<string, unknown>;
      continue;
    }
    if (['model', 'agent', 'terminal', 'memory', 'platform_toolsets', 'compression'].includes(k)) {
      safeConfig[k] = v;
    } else {
      strippedFields.push(k);
    }
  }
  return { safeConfig, mcpServers, strippedFields };
}

/**
 * Hermes Agent compatibility & non-destructive migration bridge (Section 9).
 * Never imports credentials (.env), state.db tokens, cron jobs, or auto-enabled plugins.
 */
export class HermesCompatibilityBridge {
  private readonly workspaceDir: string;
  private readonly hermesHome: string;

  constructor(workspaceDir: string, hermesHome?: string) {
    this.workspaceDir = path.resolve(workspaceDir);
    this.hermesHome = path.resolve(
      hermesHome || process.env.HERMES_HOME || path.join(os.homedir(), '.hermes'),
    );
  }

  public getHermesHome(): string {
    return this.hermesHome;
  }

  public scan(): { items: HermesDiscoveredItem[]; warnings: string[] } {
    const items: HermesDiscoveredItem[] = [];
    const warnings: string[] = [];

    if (!fs.existsSync(this.hermesHome)) {
      warnings.push(`Hermes home directory not found at ${this.hermesHome}.`);
      return { items, warnings };
    }
    if (fs.lstatSync(this.hermesHome).isSymbolicLink()) {
      warnings.push(`Refused symlinked Hermes home directory: ${this.hermesHome}.`);
      return { items, warnings };
    }

    // Never read .env or state.db; warn only if present to clarify security boundary
    if (fs.existsSync(path.join(this.hermesHome, '.env'))) {
      warnings.push('Excluded $HERMES_HOME/.env from import (credentials are never migrated automatically).');
    }

    // 1. config.yaml
    if (fs.existsSync(path.join(this.hermesHome, 'config.yaml'))) {
      try {
        const text = safeReadNoFollow(this.hermesHome, 'config.yaml');
        const parsed = z.record(z.string(), z.unknown()).parse(YAML.parse(text) ?? {});
        const { safeConfig, mcpServers, strippedFields } = sanitizeHermesConfig(parsed);
        items.push({
          kind: 'config',
          source: path.join(this.hermesHome, 'config.yaml'),
          relativePath: 'config.yaml',
          status: 'compatible',
          reason: strippedFields.length
            ? `Validated safe config; stripped non-portable/sensitive keys: ${strippedFields.join(', ')}`
            : 'Validated safe Hermes config.',
          data: safeConfig,
        });
        if (mcpServers) {
          items.push({
            kind: 'mcp',
            source: path.join(this.hermesHome, 'config.yaml#mcp_servers'),
            relativePath: 'mcp_servers',
            status: 'quarantined',
            reason: 'Hermes MCP servers are quarantined disabled until explicitly approved.',
            data: mcpServers,
          });
        }
      } catch (err) {
        items.push({
          kind: 'config',
          source: path.join(this.hermesHome, 'config.yaml'),
          relativePath: 'config.yaml',
          status: 'invalid',
          reason: `Failed to parse Hermes config.yaml: ${(err as Error).message}`,
        });
      }
    }

    // 2. SOUL.md / AGENTS.md
    for (const instr of ['SOUL.md', 'AGENTS.md']) {
      if (fs.existsSync(path.join(this.hermesHome, instr))) {
        try {
          const text = safeReadNoFollow(this.hermesHome, instr);
          items.push({
            kind: 'instructions',
            source: path.join(this.hermesHome, instr),
            relativePath: instr,
            status: 'compatible',
            text,
          });
        } catch (err) {
          items.push({
            kind: 'instructions',
            source: path.join(this.hermesHome, instr),
            relativePath: instr,
            status: 'invalid',
            reason: (err as Error).message,
          });
        }
      }
    }

    // 3. skills/*/SKILL.md
    const skillsDir = path.join(this.hermesHome, 'skills');
    if (fs.existsSync(skillsDir) && !fs.lstatSync(skillsDir).isSymbolicLink()) {
      for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        if (!SAFE_SKILL_NAME.test(entry.name)) continue;
        const rel = path.join('skills', entry.name, 'SKILL.md');
        if (!fs.existsSync(path.join(this.hermesHome, rel))) continue;
        try {
          const text = safeReadNoFollow(this.hermesHome, rel);
          items.push({
            kind: 'skill',
            source: path.join(this.hermesHome, rel),
            relativePath: rel,
            status: 'compatible',
            text,
          });
        } catch (err) {
          items.push({
            kind: 'skill',
            source: path.join(this.hermesHome, rel),
            relativePath: rel,
            status: 'invalid',
            reason: (err as Error).message,
          });
        }
      }
    }

    // 4. plugins/*/plugin.yaml (quarantined only)
    const pluginsDir = path.join(this.hermesHome, 'plugins');
    if (fs.existsSync(pluginsDir) && !fs.lstatSync(pluginsDir).isSymbolicLink()) {
      for (const entry of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        const rel = path.join('plugins', entry.name, 'plugin.yaml');
        if (!fs.existsSync(path.join(this.hermesHome, rel))) continue;
        items.push({
          kind: 'plugin',
          source: path.join(this.hermesHome, rel),
          relativePath: rel,
          status: 'quarantined',
          reason: 'Hermes plugins remain quarantined and disabled until reviewed and approved.',
        });
      }
    }

    return { items, warnings };
  }

  public importHermes(options: { dryRun?: boolean } = {}): HermesImportReport {
    const dryRun = options.dryRun !== false;
    const { items, warnings } = this.scan();
    const destRoot = path.join(this.workspaceDir, '.shellgpt');
    const operations: HermesImportReport['operations'] = [];
    const pendingWrites: Array<{ rel: string; content: string; opIdx: number }> = [];

    for (const item of items) {
      if (item.status === 'invalid' || item.status === 'skipped') {
        operations.push({ source: item.source, status: 'skipped', reason: item.reason });
        continue;
      }
      if (item.kind === 'plugin') {
        operations.push({ source: item.source, status: 'quarantined', reason: item.reason });
        continue;
      }
      let relDest: string | undefined;
      let content: string | undefined;
      if (item.kind === 'config' && item.data) {
        relDest = 'hermes-import/config.yaml';
        content = YAML.stringify(item.data);
      } else if (item.kind === 'mcp' && item.data) {
        relDest = 'hermes-import/mcp.quarantine.json';
        content = JSON.stringify({ quarantined: true, enabled: false, mcpServers: item.data }, null, 2) + '\n';
      } else if (item.kind === 'instructions' && item.text !== undefined) {
        relDest = path.join('rules', `hermes-${item.relativePath.toLowerCase()}`);
        content = item.text;
      } else if (item.kind === 'skill' && item.text !== undefined) {
        const skillName = path.basename(path.dirname(item.relativePath));
        relDest = path.join('skills', skillName, 'SKILL.md');
        content = item.text;
      }

      if (!relDest || content === undefined) {
        operations.push({ source: item.source, status: 'skipped', reason: 'No target mapping.' });
        continue;
      }
      const absDest = path.join(destRoot, relDest);
      if (fs.existsSync(absDest)) {
        operations.push({ source: item.source, destination: absDest, status: 'conflict', reason: 'Destination already exists; preserved.' });
        continue;
      }
      const opIdx = operations.length;
      operations.push({
        source: item.source,
        destination: absDest,
        status: item.kind === 'mcp' ? 'quarantined' : 'planned',
        reason: item.reason,
      });
      pendingWrites.push({ rel: relDest, content, opIdx });
    }

    if (!dryRun) {
      for (const w of pendingWrites) {
        const target = path.resolve(destRoot, w.rel);
        if (!target.startsWith(destRoot + path.sep)) continue;
        fs.mkdirSync(path.dirname(target), { recursive: true });
        try {
          fs.writeFileSync(target, w.content, { flag: 'wx', mode: 0o600 });
          if (operations[w.opIdx].status === 'planned') {
            operations[w.opIdx].status = 'imported';
          }
        } catch {
          operations[w.opIdx].status = 'conflict';
          operations[w.opIdx].reason = 'Failed exclusive write at destination.';
        }
      }
    }

    return {
      schemaVersion: 1,
      hermesHome: this.hermesHome,
      dryRun,
      discovered: items,
      operations,
      warnings,
    };
  }
}
