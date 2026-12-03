import * as fs from 'node:fs';
import * as path from 'node:path';
import { z } from 'zod';
import { parseMarkdown, safeRead } from './files.ts';
import type { CompatibilityMode } from './settings.ts';

export interface ClaudeCustomCommand {
  name: string;
  description: string;
  argumentHint?: string;
  allowedTools?: string[];
  model?: string;
  body: string;
  source: string;
}

export interface ClaudeCustomAgent {
  name: string;
  description: string;
  model?: string;
  tools?: string[];
  systemPrompt: string;
  source: string;
}

export interface ClaudeOutputStyle {
  name: string;
  description: string;
  instructions: string;
  source: string;
}

export interface ClaudeKeybindingEntry {
  context?: string;
  bindings: Record<string, string | null>;
}

const SAFE_ENTRY_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

function listMarkdownFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  try {
    if (fs.lstatSync(dir).isSymbolicLink() || !fs.statSync(dir).isDirectory()) return [];
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => !e.isSymbolicLink() && e.isFile() && e.name.endsWith('.md'))
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

export function discoverCustomCommands(
  workspaceDir: string,
  homeDir: string,
  mode: CompatibilityMode = 'native',
): ClaudeCustomCommand[] {
  const roots: Array<{ base: string; relDir: string }> = [
    { base: homeDir, relDir: '.shellgpt/commands' },
    { base: workspaceDir, relDir: '.shellgpt/commands' },
  ];
  if (mode === 'claude-compatible' || mode === 'hybrid') {
    roots.unshift({ base: homeDir, relDir: '.claude/commands' });
    roots.splice(2, 0, { base: workspaceDir, relDir: '.claude/commands' });
  }

  const byName = new Map<string, ClaudeCustomCommand>();
  for (const r of roots) {
    const dirAbs = path.join(r.base, r.relDir);
    for (const file of listMarkdownFiles(dirAbs)) {
      const name = file.replace(/\.md$/i, '');
      if (!SAFE_ENTRY_NAME.test(name)) continue;
      try {
        const raw = safeRead(r.base, path.join(r.relDir, file));
        const { metadata, body } = parseMarkdown(raw);
        if (/!`|!\$\(/.test(body)) continue; // Refuse shell interpolation
        const allowedTools = Array.isArray(metadata['allowed-tools'])
          ? metadata['allowed-tools'].map(String)
          : typeof metadata['allowed-tools'] === 'string'
            ? metadata['allowed-tools'].split(',').map((s) => s.trim()).filter(Boolean)
            : undefined;
        byName.set(name, {
          name,
          description:
            typeof metadata.description === 'string'
              ? metadata.description
              : body.split(/\r?\n/)[0]?.replace(/^#+\s*/, '').slice(0, 100) || 'Custom command',
          argumentHint:
            typeof metadata['argument-hint'] === 'string'
              ? metadata['argument-hint']
              : undefined,
          allowedTools,
          model: typeof metadata.model === 'string' ? metadata.model : undefined,
          body: body.trim(),
          source: path.join(dirAbs, file),
        });
      } catch {
        // Ignore unsafe or malformed command files
      }
    }
  }
  return Array.from(byName.values());
}

export function expandCustomCommandPrompt(command: ClaudeCustomCommand, rawArgs: string): string {
  const tokens = rawArgs.trim() ? rawArgs.trim().split(/\s+/) : [];
  let expanded = command.body.replace(/\$ARGUMENTS\b/g, rawArgs.trim());
  for (let i = 1; i <= 9; i++) {
    expanded = expanded.replace(new RegExp(`\\$${i}\\b`, 'g'), tokens[i - 1] ?? '');
  }
  if (!command.body.includes('$ARGUMENTS') && rawArgs.trim()) {
    expanded = `${expanded}\n\n[Command Arguments]\n${rawArgs.trim()}`;
  }
  return expanded.trim();
}

export function discoverCustomAgents(
  workspaceDir: string,
  homeDir: string,
  mode: CompatibilityMode = 'native',
): ClaudeCustomAgent[] {
  const roots: Array<{ base: string; relDir: string }> = [
    { base: homeDir, relDir: '.shellgpt/agents' },
    { base: workspaceDir, relDir: '.shellgpt/agents' },
  ];
  if (mode === 'claude-compatible' || mode === 'hybrid') {
    roots.unshift({ base: homeDir, relDir: '.claude/agents' });
    roots.splice(2, 0, { base: workspaceDir, relDir: '.claude/agents' });
  }

  const byName = new Map<string, ClaudeCustomAgent>();
  for (const r of roots) {
    const dirAbs = path.join(r.base, r.relDir);
    for (const file of listMarkdownFiles(dirAbs)) {
      const fallbackName = file.replace(/\.md$/i, '');
      if (!SAFE_ENTRY_NAME.test(fallbackName)) continue;
      try {
        const raw = safeRead(r.base, path.join(r.relDir, file));
        const { metadata, body } = parseMarkdown(raw);
        if (/!`|!\$\(/.test(body)) continue;
        const name = typeof metadata.name === 'string' && SAFE_ENTRY_NAME.test(metadata.name)
          ? metadata.name
          : fallbackName;
        const tools = Array.isArray(metadata.tools)
          ? metadata.tools.map(String)
          : typeof metadata.tools === 'string'
            ? metadata.tools.split(',').map((s) => s.trim()).filter(Boolean)
            : undefined;
        byName.set(name, {
          name,
          description:
            typeof metadata.description === 'string'
              ? metadata.description
              : body.split(/\r?\n/)[0]?.slice(0, 120) || 'Custom agent definition',
          model: typeof metadata.model === 'string' ? metadata.model : undefined,
          tools,
          systemPrompt: body.trim(),
          source: path.join(dirAbs, file),
        });
      } catch {
        // Ignore unsafe/malformed files
      }
    }
  }
  return Array.from(byName.values());
}

export function discoverOutputStyles(
  workspaceDir: string,
  homeDir: string,
  mode: CompatibilityMode = 'native',
): ClaudeOutputStyle[] {
  const roots: Array<{ base: string; relDir: string }> = [
    { base: homeDir, relDir: '.shellgpt/output-styles' },
    { base: workspaceDir, relDir: '.shellgpt/output-styles' },
  ];
  if (mode === 'claude-compatible' || mode === 'hybrid') {
    roots.unshift({ base: homeDir, relDir: '.claude/output-styles' });
    roots.splice(2, 0, { base: workspaceDir, relDir: '.claude/output-styles' });
  }

  const byName = new Map<string, ClaudeOutputStyle>();
  for (const r of roots) {
    const dirAbs = path.join(r.base, r.relDir);
    for (const file of listMarkdownFiles(dirAbs)) {
      const name = file.replace(/\.md$/i, '');
      if (!SAFE_ENTRY_NAME.test(name)) continue;
      try {
        const raw = safeRead(r.base, path.join(r.relDir, file));
        const { metadata, body } = parseMarkdown(raw);
        byName.set(name, {
          name,
          description:
            typeof metadata.description === 'string'
              ? metadata.description
              : 'Custom output style',
          instructions: body.trim(),
          source: path.join(dirAbs, file),
        });
      } catch {
        // Ignore
      }
    }
  }
  return Array.from(byName.values());
}

export function readWorktreeInclude(workspaceDir: string): string[] {
  const filePath = path.join(workspaceDir, '.worktreeinclude');
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = safeRead(workspaceDir, '.worktreeinclude');
    return raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#') && !path.isAbsolute(l) && !l.includes('..'));
  } catch {
    return [];
  }
}

export function loadKeybindings(
  homeDir: string,
  mode: CompatibilityMode = 'native',
): ClaudeKeybindingEntry[] {
  const candidates = [path.join(homeDir, '.shellgpt', 'keybindings.json')];
  if (mode === 'claude-compatible' || mode === 'hybrid') {
    candidates.unshift(path.join(homeDir, '.claude', 'keybindings.json'));
  }
  const Schema = z.object({
    bindings: z.array(
      z.object({
        context: z.string().optional(),
        bindings: z.record(z.string(), z.string().nullable()),
      }),
    ),
  });
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    try {
      const rel = path.relative(homeDir, file);
      const parsed = Schema.safeParse(JSON.parse(safeRead(homeDir, rel)));
      if (parsed.success) return parsed.data.bindings;
    } catch {
      continue;
    }
  }
  return [];
}

export const BUILTIN_OUTPUT_STYLES: Record<string, { description: string; instructions: string }> = {
  standard: {
    description: 'Balanced concise engineering responses',
    instructions: 'Provide accurate, direct software engineering responses with verified file paths and test outcomes.',
  },
  compact: {
    description: 'Compact terminal response formatting',
    instructions: 'Format responses compactly with short bullet points and exact file paths.',
  },
  concise: {
    description: 'Minimal high-signal terminal output',
    instructions: 'Keep explanations terse and high-signal; lead with code edits, paths, and verification status.',
  },
  explanatory: {
    description: 'Clear architectural explanations alongside changes',
    instructions: 'Explain architectural trade-offs, invariants, and verification rationale clearly alongside edits.',
  },
  learning: {
    description: 'Guided educational commentary during implementation',
    instructions: 'Highlight key concepts, pitfalls, and why each step works while keeping verified facts accurate.',
  },
  verbose: {
    description: 'Detailed diagnostic and execution breakdown',
    instructions: 'Include step-by-step diagnostics, symbol references, and full command verification context.',
  },
};

export function resolveOutputStyleInstructions(
  styleName: string,
  workspaceDir: string,
  homeDir: string,
  mode: CompatibilityMode = 'native',
): { name: string; description: string; instructions: string; source: string } | undefined {
  const custom = discoverOutputStyles(workspaceDir, homeDir, mode).find(
    (s) => s.name.toLowerCase() === styleName.toLowerCase(),
  );
  if (custom) return custom;
  const builtin = BUILTIN_OUTPUT_STYLES[styleName.toLowerCase()];
  if (!builtin) return undefined;
  return {
    name: styleName.toLowerCase(),
    description: builtin.description,
    instructions: builtin.instructions,
    source: 'builtin',
  };
}

export interface MarketplacePluginEntry {
  name: string;
  description?: string;
  version?: string;
  source?: string;
  category?: string;
  catalogSource: string;
}

export function discoverMarketplacePlugins(
  workspaceDir: string,
  homeDir: string,
  mode: CompatibilityMode = 'native',
): MarketplacePluginEntry[] {
  const MarketplaceSchema = z.object({
    name: z.string().optional(),
    plugins: z.array(
      z.object({
        name: z.string().min(1),
        description: z.string().optional(),
        version: z.string().optional(),
        source: z.union([z.string(), z.record(z.string(), z.unknown())]).optional(),
        category: z.string().optional(),
      }),
    ).default([]),
  });

  const roots: Array<{ base: string; relPath: string }> = [
    { base: workspaceDir, relPath: '.shellgpt/marketplace.json' },
    { base: homeDir, relPath: '.shellgpt/marketplace.json' },
  ];
  if (mode === 'claude-compatible' || mode === 'hybrid') {
    roots.push(
      { base: workspaceDir, relPath: '.claude-plugin/marketplace.json' },
      { base: homeDir, relPath: '.claude-plugin/marketplace.json' },
    );
    const marketDir = path.join(homeDir, '.claude', 'plugins', 'marketplaces');
    if (fs.existsSync(marketDir) && !fs.lstatSync(marketDir).isSymbolicLink()) {
      for (const entry of fs.readdirSync(marketDir, { withFileTypes: true })) {
        if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
        roots.push({
          base: homeDir,
          relPath: path.join('.claude', 'plugins', 'marketplaces', entry.name, '.claude-plugin', 'marketplace.json'),
        });
      }
    }
  }

  const results: MarketplacePluginEntry[] = [];
  const seen = new Set<string>();
  for (const r of roots) {
    const abs = path.join(r.base, r.relPath);
    if (!fs.existsSync(abs)) continue;
    try {
      const parsed = MarketplaceSchema.safeParse(JSON.parse(safeRead(r.base, r.relPath)));
      if (!parsed.success) continue;
      for (const p of parsed.data.plugins) {
        const key = `${p.name}::${abs}`;
        if (seen.has(key)) continue;
        seen.add(key);
        results.push({
          name: p.name,
          description: p.description,
          version: p.version,
          source: typeof p.source === 'string' ? p.source : p.source ? JSON.stringify(p.source) : undefined,
          category: p.category,
          catalogSource: abs,
        });
      }
    } catch {
      // Ignore invalid or symlinked marketplace catalogs
    }
  }
  return results;
}
