export type PaletteCategory =
  | 'Chat'
  | 'Models'
  | 'Providers'
  | 'Agents'
  | 'Teams'
  | 'Projects'
  | 'Sessions'
  | 'Tools'
  | 'MCP'
  | 'Skills'
  | 'Plugins'
  | 'Security'
  | 'Settings'
  | 'Diagnostics';

export const PALETTE_CATEGORIES: readonly PaletteCategory[] = [
  'Chat',
  'Models',
  'Providers',
  'Agents',
  'Teams',
  'Projects',
  'Sessions',
  'Tools',
  'MCP',
  'Skills',
  'Plugins',
  'Security',
  'Settings',
  'Diagnostics',
];

export interface PaletteEntry {
  command: string;
  category: PaletteCategory;
  description: string;
  keywords: string[];
  usage?: string;
}

const DEFAULT_PALETTE_ENTRIES: PaletteEntry[] = [
  // Chat
  { command: '/help', category: 'Chat', description: 'Show command reference and shortcuts', keywords: ['help', 'commands', 'docs'] },
  { command: '/palette', category: 'Chat', description: 'Open searchable command palette', keywords: ['palette', 'fuzzy', 'search'], usage: '/palette [query|category]' },
  { command: '/display', category: 'Chat', description: 'Switch TUI display mode or collapse outputs', keywords: ['compact', 'expanded', 'collapse', 'expand'], usage: '/display <compact|expanded|toggle|collapse|expand>' },
  { command: '/clear', category: 'Chat', description: 'Clear terminal screen and redraw header', keywords: ['clear', 'redraw'] },
  { command: '/exit', category: 'Chat', description: 'Exit interactive session safely', keywords: ['quit', 'exit'] },

  // Models
  { command: '/model', category: 'Models', description: 'List or select active model', keywords: ['model', 'list', 'use'], usage: '/model [list|use <id>|search <q>|info <id>|refresh]' },
  { command: '/route', category: 'Models', description: 'Inspect, explain, or configure adaptive model routing', keywords: ['route', 'adaptive', 'max-quality', 'explain', 'stats', 'reset-learning'], usage: '/route [explain|strategy|priority|history|stats|reset-learning|health]' },

  // Providers
  { command: '/provider', category: 'Providers', description: 'Manage LLM providers and health checks', keywords: ['provider', 'openai', 'anthropic', 'gemini', 'ollama', 'asemprotic'] },
  { command: '/profile', category: 'Providers', description: 'Manage credential profiles, budgets, and key rotation', keywords: ['profile', 'budget', 'revoke', 'rotate', 'key'] },
  { command: '/gateway', category: 'Providers', description: 'Manage local Python / universal gateway bridges', keywords: ['gateway', 'bridge', 'python'] },

  // Agents
  { command: '/brain', category: 'Agents', description: 'Select primary brain or automatic fallback policy', keywords: ['brain', 'antigravity', 'codex', 'hermes', 'auto', 'local'] },
  { command: '/agent', category: 'Agents', description: 'Switch, list, run, or check external coding agents', keywords: ['agent', 'antigravity', 'codex', 'hermes', 'claude', 'run'] },
  { command: '/delegate', category: 'Agents', description: 'Delegate structured subagent task', keywords: ['delegate', 'subagent', 'worker'], usage: '/delegate <target> <objective>' },
  { command: '/runtime', category: 'Agents', description: 'Inspect 12-dimension runtime capability registry', keywords: ['runtime', 'doctor', 'repair', 'check', 'discover'], usage: '/runtime [list|discover|doctor|check <id>|repair <id>]' },

  // Teams
  { command: '/team', category: 'Teams', description: 'Launch or control autonomous engineering team workflow', keywords: ['team', 'solo', 'pair', 'full', 'review', 'redteam', 'pause', 'resume', 'cancel'], usage: '/team [solo|pair|full|review|redteam|auto|status|roles|pause|resume|reprioritize|modify|cancel]' },
  { command: '/workers', category: 'Teams', description: 'Inspect configurable worker roles and assignments', keywords: ['workers', 'roles', 'dag'] },
  { command: '/tasks', category: 'Teams', description: 'List persisted task graph and execution states', keywords: ['tasks', 'queue', 'dag', 'state'] },

  // Projects
  { command: '/index', category: 'Projects', description: 'Build, query, inspect, or clear local repository index', keywords: ['index', 'repo', 'symbols', 'search', 'build', 'refresh'], usage: '/index [build|status|search <q>|refresh|clear]' },
  { command: '/plan', category: 'Projects', description: 'Inspect workspace and build structured task plan', keywords: ['plan', 'roadmap', 'steps'] },
  { command: '/diff', category: 'Projects', description: 'View colorized workspace git diff', keywords: ['diff', 'git', 'changes'] },
  { command: '/review', category: 'Projects', description: 'Run read-only code and merge review', keywords: ['review', 'audit', 'code'] },

  // Sessions
  { command: '/session', category: 'Sessions', description: 'List, create, resume, fork, search, or export SQLite sessions', keywords: ['session', 'resume', 'fork', 'export', 'search'] },
  { command: '/history', category: 'Sessions', description: 'Search persistent prompt history', keywords: ['history', 'search', 'prompts'], usage: '/history [search <query>]' },
  { command: '/context', category: 'Sessions', description: 'Inspect canonical context budget and relevant files', keywords: ['context', 'tokens', 'budget'] },
  { command: '/compact', category: 'Sessions', description: 'Compact older conversation turns while preserving constraints', keywords: ['compact', 'summarize', 'context'] },
  { command: '/checkpoint', category: 'Sessions', description: 'Create file snapshot checkpoint before edits', keywords: ['checkpoint', 'snapshot', 'backup'] },
  { command: '/undo', category: 'Sessions', description: 'Restore files from checkpoint safely', keywords: ['undo', 'rewind', 'rollback', 'restore'] },

  // Tools
  { command: '/toolset', category: 'Tools', description: 'Switch or inspect active Hermes/ShellGPT toolset profile', keywords: ['toolset', 'minimal', 'coding', 'full', 'rea-forensics'] },
  { command: '/schedule', category: 'Tools', description: 'Manage scheduled or recurring agent tasks', keywords: ['schedule', 'cron', 'timer'] },

  // MCP
  { command: '/mcp', category: 'MCP', description: 'Add, remove, enable, test, or diagnose MCP servers', keywords: ['mcp', 'tools', 'resources', 'doctor'] },
  { command: '/rea', category: 'MCP', description: 'Run REA reverse-engineering integration and doctor checks', keywords: ['rea', 'reverse-engineering', 'ghidra', 'rizin'] },
  { command: '/hermes', category: 'MCP', description: 'Inspect Hermes ACP runtime and feature bridge', keywords: ['hermes', 'acp', 'bridge'] },

  // Skills
  { command: '/skills', category: 'Skills', description: 'Discover, run ($ARGUMENTS), propose, review, approve, or delete skills', keywords: ['skills', 'learn', 'review', 'approve', 'reject', 'edit', 'disable', 'delete'] },
  { command: '/memory', category: 'Skills', description: 'Read or manage persistent project memory', keywords: ['memory', 'remember', 'facts'] },

  // Plugins
  { command: '/plugins', category: 'Plugins', description: 'Discover, validate, inspect marketplace, enable, or uninstall plugins', keywords: ['plugins', 'marketplace', 'validate', 'quarantine'] },
  { command: '/hooks', category: 'Plugins', description: 'Inspect trusted lifecycle hooks and SHA-256 verification', keywords: ['hooks', 'trust', 'sha256'] },

  // Security
  { command: '/permissions', category: 'Security', description: 'Inspect or switch active permission mode and audit log', keywords: ['permissions', 'read-only', 'ask', 'workspace-write', 'sandbox'] },
  { command: '/security', category: 'Security', description: 'Inspect security posture, protected paths, and network policy', keywords: ['security', 'redteam', 'secret', 'network'] },
  { command: '/secret', category: 'Security', description: 'List stored secret key names (values always redacted)', keywords: ['secret', 'keys', 'vault'] },

  // Settings
  { command: '/mode', category: 'Settings', description: 'Switch execution mode (ask|plan|edit|agent|review|auto)', keywords: ['mode', 'execution', 'plan', 'agent'] },
  { command: '/config', category: 'Settings', description: 'View or update ShellGPT YAML configuration', keywords: ['config', 'yaml', 'settings'] },
  { command: '/theme', category: 'Settings', description: 'List, preview, switch, import, or export 8 terminal themes', keywords: ['theme', 'ultimate-fusion', 'cyberpunk', 'matrix', 'import', 'export'], usage: '/theme [list|preview <id>|use <id>|import <file>|export [id] [file]]' },
  { command: '/layout', category: 'Settings', description: 'Switch TUI layout immediately without losing conversation', keywords: ['layout', 'minimal', 'balanced', 'dashboard'], usage: '/layout <minimal|balanced|dashboard>' },
  { command: '/logo', category: 'Settings', description: 'Toggle ASCII logo branding in terminal header', keywords: ['logo', 'ascii', 'branding'], usage: '/logo <on|off>' },
  { command: '/output-style', category: 'Settings', description: 'Inspect or switch output formatting style', keywords: ['output-style', 'compact', 'verbose'] },
  { command: '/compat', category: 'Settings', description: 'Check Claude Code compatibility inventory and diagnostics', keywords: ['compat', 'claude', 'import'] },

  // Diagnostics
  { command: '/doctor', category: 'Diagnostics', description: 'Run comprehensive runtime, provider, MCP, and sandbox doctor', keywords: ['doctor', 'health', 'check'] },
  { command: '/setup', category: 'Diagnostics', description: 'Run host-aware setup planner or repair plan', keywords: ['setup', 'install', 'repair'] },
  { command: '/verify', category: 'Diagnostics', description: 'Run lint/typecheck/test/build or live acceptance verification', keywords: ['verify', 'test', 'live', 'acceptance'] },
  { command: '/usage', category: 'Diagnostics', description: 'Show measured and estimated token usage and cost', keywords: ['usage', 'tokens', 'cost', 'budget'] },
  { command: '/logs', category: 'Diagnostics', description: 'Display recent redacted telemetry logs', keywords: ['logs', 'telemetry', 'events'] },
  { command: '/diagnostics', category: 'Diagnostics', description: 'Export redacted diagnostics bundle', keywords: ['diagnostics', 'export', 'bundle'] },
  { command: '/benchmark', category: 'Diagnostics', description: 'Run local startup, routing, or tool benchmarks', keywords: ['benchmark', 'perf', 'latency'] },
];

function fuzzySubsequenceScore(haystack: string, needle: string): number {
  let hi = 0;
  let score = 0;
  let consecutive = 0;
  for (let ni = 0; ni < needle.length; ni++) {
    const ch = needle[ni];
    const idx = haystack.indexOf(ch, hi);
    if (idx < 0) return 0;
    consecutive = idx === hi ? consecutive + 1 : 0;
    score += 2 + consecutive * 3;
    hi = idx + 1;
  }
  return score;
}

/**
 * Extensible Command Palette organizing ShellGPT capabilities across 14 categories with fuzzy search.
 */
export class CommandPaletteRegistry {
  private readonly entries: PaletteEntry[] = [...DEFAULT_PALETTE_ENTRIES];

  public register(entry: PaletteEntry): void {
    const idx = this.entries.findIndex((e) => e.command === entry.command);
    if (idx >= 0) {
      this.entries[idx] = entry;
    } else {
      this.entries.push(entry);
    }
  }

  public getCategories(): PaletteCategory[] {
    return [...PALETTE_CATEGORIES];
  }

  public list(category?: PaletteCategory): PaletteEntry[] {
    if (!category) return [...this.entries];
    return this.entries.filter((e) => e.category.toLowerCase() === category.toLowerCase());
  }

  public search(query: string, limit = 20): Array<PaletteEntry & { score: number }> {
    const q = query.trim().toLowerCase();
    if (!q) {
      return this.entries.slice(0, limit).map((e) => ({ ...e, score: 1 }));
    }

    const hits: Array<PaletteEntry & { score: number }> = [];
    for (const entry of this.entries) {
      const cmdLow = entry.command.toLowerCase();
      const catLow = entry.category.toLowerCase();
      const descLow = entry.description.toLowerCase();
      const kwLow = entry.keywords.join(' ').toLowerCase();
      let score = 0;

      if (cmdLow === q || cmdLow === `/${q}`) score += 200;
      else if (cmdLow.startsWith(q) || cmdLow.startsWith(`/${q}`)) score += 130;
      else if (cmdLow.includes(q)) score += 90;
      if (catLow === q) score += 100;
      else if (catLow.includes(q)) score += 45;
      if (entry.keywords.some((k) => k.toLowerCase() === q)) score += 95;
      else if (kwLow.includes(q)) score += 50;
      if (descLow.includes(q)) score += 35;

      if (score === 0) {
        score = fuzzySubsequenceScore(`${cmdLow} ${kwLow} ${descLow}`, q);
      }

      if (score > 0) {
        hits.push({ ...entry, score });
      }
    }

    hits.sort((a, b) => b.score - a.score || a.command.localeCompare(b.command));
    return hits.slice(0, limit);
  }

  public formatMarkdown(queryOrCategory?: string): string {
    const trimmed = queryOrCategory?.trim() || '';
    const catMatch = PALETTE_CATEGORIES.find((c) => c.toLowerCase() === trimmed.toLowerCase());
    if (!trimmed) {
      const sections: string[] = ['# Command Palette (14 Categories)'];
      for (const cat of PALETTE_CATEGORIES) {
        const items = this.list(cat);
        sections.push(`\n## ${cat} (${items.length})`);
        for (const item of items) {
          sections.push(`- **${item.command}** — ${item.description}`);
        }
      }
      return sections.join('\n');
    }
    if (catMatch) {
      const items = this.list(catMatch);
      return [
        `# Command Palette — ${catMatch}`,
        ...items.map((item) => `- **${item.command}**${item.usage ? ` (\`${item.usage}\`)` : ''} — ${item.description}`),
      ].join('\n');
    }
    const results = this.search(trimmed, 15);
    if (results.length === 0) {
      return `No command palette entries matched "${trimmed}". Try \`/palette\` to view all 14 categories.`;
    }
    return [
      `# Command Palette Matches for "${trimmed}"`,
      ...results.map((r) => `- **[${r.category}] ${r.command}** — ${r.description}`),
    ].join('\n');
  }
}
