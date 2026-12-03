import * as fs from 'node:fs';
import * as readline from 'node:readline';
import * as path from 'node:path';
import {
  ShellGPTOrchestrator,
  runBenchmarks,
  type BenchmarkCategory,
  type TeamExecutionMode,
  type RouteDecision,
} from '@shellgpt/core';
import type { ExecutionMode, PermissionMode } from '@shellgpt/config';
import { BUILTIN_WORKER_ROLES, type WorkerRoleName } from '@shellgpt/agents';
import { RoutingStrategySchema } from '@shellgpt/router';
import { estimateTokens } from '@shellgpt/memory';
import {
  ClaudeConfigCompatibilityEngine,
  discoverCustomCommands,
  expandCustomCommandPrompt,
  discoverCustomAgents,
  discoverOutputStyles,
  discoverMarketplacePlugins,
  BUILTIN_OUTPUT_STYLES,
  loadKeybindings,
} from '../../../packages/claude-compat/src/index.ts';
import { BUILTIN_TOOLSETS, type ToolsetProfileName } from '@shellgpt/hermes-bridge';
import { CommandPaletteRegistry, type PaletteCategory } from './palette.ts';
import {
  THEME_CATALOG,
  DEFAULT_THEME_ID,
  DEFAULT_LAYOUT_MODE,
  CustomThemeFileSchema,
  LayoutModeSchema,
  compileThemePalette,
  detectColorCapability,
  listAvailableThemes,
  renderThemePreview,
  resolveThemeDefinition,
  type ColorCapability,
  type CompiledAnsiTheme,
  type LayoutMode,
  type ThemeDefinition,
} from '@shellgpt/ui-theme';

export const SHELLGPT_ASCII_BANNER = [
  '  ____  _          _ _  ____ ____ _____ ',
  ' / ___|| |__   ___| | |/ ___|  _ \\_   _|',
  ' \\___ \\|  _ \\ / _ \\ | | |  _| |_) || |  ',
  '  ___) | | | |  __/ | | |_| |  __/ | |  ',
  ' |____/|_| |_|\\___|_|_|\\____|_|    |_|  ',
].join('\n');

export type ThemePalette = CompiledAnsiTheme;

export function buildThemesMap(
  capability: ColorCapability = detectColorCapability(),
): Record<string, CompiledAnsiTheme> {
  const map: Record<string, CompiledAnsiTheme> = {};
  for (const [id, def] of Object.entries(THEME_CATALOG)) {
    map[id] = compileThemePalette(def, capability, id);
  }
  const colorFallback: ColorCapability =
    capability === 'no-color' ? 'ansi256' : capability;
  map.dark = compileThemePalette(THEME_CATALOG['ultimate-fusion'], colorFallback, 'dark');
  map.light = compileThemePalette(THEME_CATALOG['minimal-professional'], colorFallback, 'light');
  map.custom = compileThemePalette(
    THEME_CATALOG['universal-provider-model-studio'],
    colorFallback,
    'custom',
  );
  map.accessible = compileThemePalette(THEME_CATALOG['ultimate-fusion'], 'no-color', 'accessible');
  return map;
}

export const THEMES: Record<string, CompiledAnsiTheme> = buildThemesMap();

export const SLASH_COMMANDS = [
  '/brain auto',
  '/brain antigravity',
  '/brain codex',
  '/brain hermes',
  '/brain api',
  '/brain local',
  '/brain status',
  '/brain fallback',
  '/brain reset',
  '/agent antigravity',
  '/agent codex',
  '/agent hermes',
  '/agent auto',
  '/agent custom',
  '/agent local',
  '/agent status',
  '/agent list',
  '/agent route',
  '/agents',
  '/route',
  '/route explain',
  '/route strategy',
  '/route priority',
  '/route history',
  '/route stats',
  '/route reset-learning',
  '/route health',
  '/index build',
  '/index status',
  '/index search',
  '/index refresh',
  '/index clear',
  '/delegate',
  '/workers',
  '/tasks',
  '/model',
  '/model auto',
  '/model search',
  '/model info',
  '/model refresh',
  '/provider',
  '/provider test',
  '/provider priority',
  '/provider fallback',
  '/profile list',
  '/profile add',
  '/profile use',
  '/profile budget',
  '/profile revoke',
  '/profile unrevoke',
  '/profile rotate',
  '/profile remove',
  '/gateway',
  '/mcp list',
  '/mcp add',
  '/mcp remove',
  '/mcp enable',
  '/mcp disable',
  '/mcp test',
  '/mcp tools',
  '/mcp resources',
  '/mcp logs',
  '/mcp doctor',
  '/rea status',
  '/rea doctor',
  '/rea tools',
  '/rea analyze',
  '/rea report',
  '/rea configure',
  '/rea engines',
  '/hermes',
  '/mode',
  '/permissions',
  '/config',
  '/memory',
  '/remember',
  '/output-style',
  '/skills',
  '/skills pending',
  '/skills review',
  '/skills approve',
  '/skills reject',
  '/skills edit',
  '/skills disable',
  '/skills delete',
  '/skills run',
  '/palette',
  '/commands',
  '/display compact',
  '/display expanded',
  '/hooks',
  '/plugins',
  '/plugins marketplace',
  '/plugin',
  '/compat',
  '/import',
  '/upstream status',
  '/upstream check',
  '/secret list',
  '/diff',
  '/review',
  '/security',
  '/redteam',
  '/session list',
  '/session new',
  '/session resume',
  '/session fork',
  '/session rename',
  '/session search',
  '/session export',
  '/session delete',
  '/resume',
  '/plan',
  '/history',
  '/history search',
  '/context',
  '/toolset',
  '/schedule',
  '/team',
  '/team solo',
  '/team pair',
  '/team full',
  '/team review',
  '/team redteam',
  '/team auto',
  '/team status',
  '/team roles',
  '/team pause',
  '/team resume',
  '/team cancel',
  '/compact',
  '/clear',
  '/status',
  '/doctor',
  '/runtime list',
  '/runtime discover',
  '/runtime check',
  '/setup',
  '/checkpoint',
  '/undo',
  '/rewind',
  '/rollback',
  '/verify',
  '/usage',
  '/logs',
  '/diagnostics export',
  '/benchmark',
  '/budget',
  '/dashboard',
  '/theme',
  '/theme list',
  '/theme preview',
  '/theme use',
  '/theme import',
  '/theme export',
  '/layout minimal',
  '/layout balanced',
  '/layout dashboard',
  '/logo on',
  '/logo off',
  '/help',
  '/exit',
  '/quit',
];

/**
 * Formats markdown, code blocks, and file paths for rich terminal display.
 */
export function renderTerminalMarkdown(text: string, theme: ThemePalette): string {
  const effectiveTheme = process.env.NO_COLOR ? THEMES.accessible : theme;
  const lines = text.split(/\r?\n/);
  let inCodeBlock = false;
  let codeLang = '';
  const rendered: string[] = [];

  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      inCodeBlock = !inCodeBlock;
      codeLang = inCodeBlock ? line.trim().slice(3).trim().toLowerCase() : '';
      rendered.push(`${effectiveTheme.border}${line}${effectiveTheme.reset}`);
      continue;
    }
    if (inCodeBlock) {
      if (!effectiveTheme.code) {
        rendered.push(`  ${line}`);
        continue;
      }
      if (codeLang === 'diff') {
        if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git')) {
          rendered.push(`  ${effectiveTheme.tokens.diff.header}${line}${effectiveTheme.reset}`);
        } else if (line.startsWith('@@')) {
          rendered.push(`  ${effectiveTheme.tokens.diff.hunk}${line}${effectiveTheme.reset}`);
        } else if (line.startsWith('+')) {
          rendered.push(`  ${effectiveTheme.tokens.diff.added}${line}${effectiveTheme.reset}`);
        } else if (line.startsWith('-')) {
          rendered.push(`  ${effectiveTheme.tokens.diff.removed}${line}${effectiveTheme.reset}`);
        } else {
          rendered.push(`  ${effectiveTheme.muted}${line}${effectiveTheme.reset}`);
        }
        continue;
      }
      const trimmedCode = line.trimStart();
      if (trimmedCode.startsWith('//') || trimmedCode.startsWith('#')) {
        rendered.push(`  ${effectiveTheme.tokens.syntax.comment}${line}${effectiveTheme.reset}`);
      } else {
        const highlighted = line
          .replace(/('[^']*'|"[^"]*"|`[^`]*`)/g, `${effectiveTheme.tokens.syntax.string}$1${effectiveTheme.code}`)
          .replace(
            /\b(import|export|from|const|let|var|function|async|await|return|if|else|for|while|class|interface|type|def|true|false|null|undefined)\b/g,
            `${effectiveTheme.tokens.syntax.keyword}$1${effectiveTheme.code}`,
          );
        rendered.push(`  ${effectiveTheme.code}${highlighted}${effectiveTheme.reset}`);
      }
      continue;
    }
    if (/^#{1,3}\s+/.test(line)) {
      rendered.push(`${effectiveTheme.headerBg}${line}${effectiveTheme.reset}`);
      continue;
    }
    // Highlight file paths
    const withPaths = line.replace(
      /\b((?:\.\/|\/)?[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)+\.(?:ts|js|py|json|yaml|md|sh))\b/g,
      `${effectiveTheme.path}$1${effectiveTheme.reset}`,
    );
    rendered.push(withPaths);
  }

  return rendered.join('\n');
}

export class ShellGPTTerminalUI {
  private readonly orchestrator: ShellGPTOrchestrator;
  public readonly palette: CommandPaletteRegistry = new CommandPaletteRegistry();
  private theme: ThemePalette;
  private layoutMode: LayoutMode = DEFAULT_LAYOUT_MODE;
  private logoEnabled = true;
  private displayMode: 'compact' | 'expanded' = 'expanded';
  private collapsedToolOutputs = true;
  private activeTurnAbort?: AbortController;
  private agentStates: {
    antigravity: 'idle' | 'running' | 'blocked' | 'disabled' | 'unverified';
    codex: 'idle' | 'running' | 'blocked' | 'disabled' | 'unverified';
    hermes: 'idle' | 'running' | 'blocked' | 'disabled' | 'unverified';
    customApi: 'connected' | 'disconnected';
    mcpServers: 'active' | 'failed' | 'disconnected';
  } = {
    antigravity: 'unverified',
    codex: 'unverified',
    hermes: 'unverified',
    customApi: 'disconnected',
    mcpServers: 'disconnected',
  };

  private loadCustomThemesMap(): Record<string, ThemeDefinition> {
    const out: Record<string, ThemeDefinition> = {};
    const themesDir = path.join(this.orchestrator.configManager.getGlobalConfigDir(), 'themes');
    try {
      if (!fs.existsSync(themesDir) || fs.lstatSync(themesDir).isSymbolicLink()) return out;
      for (const entry of fs.readdirSync(themesDir, { withFileTypes: true })) {
        if (!entry.isFile() || entry.isSymbolicLink() || !entry.name.endsWith('.json')) continue;
        const p = path.join(themesDir, entry.name);
        if (fs.lstatSync(p).isSymbolicLink()) continue;
        const fd = fs.openSync(p, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
        try {
          const parsed = CustomThemeFileSchema.safeParse(JSON.parse(fs.readFileSync(fd, 'utf8')));
          if (parsed.success) {
            out[parsed.data.id] = parsed.data;
          }
        } finally {
          fs.closeSync(fd);
        }
      }
    } catch {
      // Ignore unreadable custom theme directory
    }
    return out;
  }

  private resolveTheme(themeName: string): ThemePalette {
    const cap = detectColorCapability();
    if (cap === 'no-color' || themeName === 'accessible') {
      return compileThemePalette(THEME_CATALOG[DEFAULT_THEME_ID], 'no-color', 'accessible');
    }
    const customMap = this.loadCustomThemesMap();
    const def = resolveThemeDefinition(themeName, customMap);
    return compileThemePalette(def, cap, def.id);
  }

  private getKeybindingHint(): string {
    const mode = this.orchestrator.configManager.get().compatibility.mode;
    const kbList = loadKeybindings(this.orchestrator.configManager.getGlobalConfigDir().replace(/\/\.shellgpt$/, ''), mode);
    if (kbList.length > 0) {
      return `Shortcuts (${kbList.length} custom bindings loaded): /help | /brain | /theme | /layout | /diff | Ctrl+C cancel | /exit`;
    }
    const kbPath = path.join(this.orchestrator.configManager.getGlobalConfigDir(), 'keybindings.json');
    try {
      if (fs.existsSync(kbPath) && !fs.lstatSync(kbPath).isSymbolicLink()) {
        const kb = JSON.parse(fs.readFileSync(kbPath, 'utf8')) as Record<string, unknown>;
        const cancelKey = typeof kb.cancel === 'string' ? kb.cancel : 'Ctrl+C';
        return `Shortcuts: /help | /agent <name> | /theme | /layout | /diff | ${cancelKey} cancel | /exit`;
      }
    } catch {
      // Ignore invalid custom keybindings.json
    }
    return 'Shortcuts: /help | /palette | /theme | /layout | /diff | /mode | Ctrl+C cancel | /exit';
  }

  constructor(orchestrator: ShellGPTOrchestrator) {
    this.orchestrator = orchestrator;
    const general = orchestrator.configManager.get().general;
    this.theme = this.resolveTheme(general.theme || DEFAULT_THEME_ID);
    this.layoutMode = general.layout || DEFAULT_LAYOUT_MODE;
    this.logoEnabled = general.asciiLogo ?? true;
    this.displayMode = general.displayMode || 'expanded';
    this.collapsedToolOutputs = this.displayMode === 'compact';
  }

  private getActiveTheme(): ThemePalette {
    return detectColorCapability() === 'no-color' ? THEMES.accessible : this.theme;
  }

  public getTheme(): ThemePalette {
    return this.getActiveTheme();
  }

  public getLayoutMode(): LayoutMode {
    return this.layoutMode;
  }

  public setLayoutMode(layout: LayoutMode): void {
    this.layoutMode = layout;
    this.orchestrator.configManager.update((cfg) => {
      cfg.general.layout = layout;
    });
  }

  public isLogoEnabled(): boolean {
    return this.logoEnabled;
  }

  public setLogoEnabled(enabled: boolean): void {
    this.logoEnabled = enabled;
    this.orchestrator.configManager.update((cfg) => {
      cfg.general.asciiLogo = enabled;
    });
  }

  public getDisplayMode(): 'compact' | 'expanded' {
    return this.displayMode;
  }

  public setDisplayMode(mode: 'compact' | 'expanded'): void {
    this.displayMode = mode;
    this.collapsedToolOutputs = mode === 'compact';
    this.orchestrator.configManager.update((cfg) => {
      cfg.general.displayMode = mode;
    });
  }

  public getCompletions(line: string): [string[], string] {
    const atMatch = /(^|\s)@([^\s]*)$/.exec(line);
    if (atMatch) {
      const partial = atMatch[2].toLowerCase();
      const files = this.orchestrator.toolkit
        .searchFiles()
        .filter((f) => f.toLowerCase().includes(partial))
        .slice(0, 20)
        .map((f) => `${line.slice(0, line.length - partial.length)}${f}`);
      return [files, line];
    }
    const hits = SLASH_COMMANDS.filter((c) => c.startsWith(line));
    return [hits.length ? hits : SLASH_COMMANDS, line];
  }

  public formatToolOutputPreview(toolName: string, output: string): string {
    const lines = output.split(/\r?\n/);
    if (this.displayMode === 'expanded' && !this.collapsedToolOutputs) {
      return `[Tool ${toolName}]\n${output}`;
    }
    if (lines.length <= 6 && output.length <= 420) {
      return `[Tool ${toolName}] ${output.trim()}`;
    }
    const preview = lines.slice(0, 4).join('\n').slice(0, 280);
    return `[Tool ${toolName}] (${lines.length} lines, collapsed — use \`/display expanded\` to expand)\n${preview}\n...`;
  }

  public dispatchTerminalKey(keySequence: string): { action: string; output?: string } {
    const key = keySequence.trim().toLowerCase();
    if (key === 'ctrl+c') {
      if (this.activeTurnAbort) {
        this.activeTurnAbort.abort(new Error('Cancelled by user (SIGINT)'));
        return { action: 'cancel_active_turn', output: 'Cancellation requested for active task.' };
      }
      return { action: 'prompt_exit', output: 'No active turn running; press Ctrl+C again or /exit.' };
    }
    if (key === 'ctrl+t') {
      this.displayMode = this.displayMode === 'expanded' ? 'compact' : 'expanded';
      this.collapsedToolOutputs = this.displayMode === 'compact';
      return { action: 'toggle_display_mode', output: `Display mode switched to "${this.displayMode}".` };
    }
    if (key === 'ctrl+p') {
      return { action: 'open_palette', output: this.palette.formatMarkdown() };
    }
    if (key === 'ctrl+l') {
      return { action: 'clear_screen', output: '\x1b[2J\x1b[H' };
    }
    if (key === 'ctrl+r') {
      const recent = this.orchestrator.memory.getMessages(this.orchestrator.getActiveSession().id, 5);
      return {
        action: 'history_search',
        output: `Recent turns (${recent.length}); use \`/history search <query>\` to filter.`,
      };
    }
    return { action: 'noop' };
  }

  public async renderDashboardFrame(route?: RouteDecision): Promise<string> {
    const activeRoute = route || (await this.orchestrator.resolveRoute());
    const cfg = this.orchestrator.configManager.get();
    const session = this.orchestrator.getActiveSession();
    const messages = this.orchestrator.memory.getMessages(session.id);
    const contextTokens = messages.reduce((sum, m) => sum + m.tokenEstimate, 0) + estimateTokens(session.summary);
    const dash = this.orchestrator.telemetry.getDashboardSummary();
    const mcpStatuses = this.orchestrator.mcp.getAllStatuses();
    const anyMcpFailed = mcpStatuses.some((s) => s.enabled && Boolean(s.lastError));

    this.agentStates.customApi =
      activeRoute.mode === 'MODE_A_CUSTOM_API' ? 'connected' : 'disconnected';
    const connectedMcp = mcpStatuses.filter(s => s.connected).length;
    this.agentStates.mcpServers = anyMcpFailed ? 'failed' : connectedMcp > 0 ? 'active' : 'disconnected';
    if (!cfg.agents.antigravity.enabled) this.agentStates.antigravity = 'disabled';
    if (!cfg.agents.codex.enabled) this.agentStates.codex = 'disabled';
    if (!cfg.agents.hermes.enabled) this.agentStates.hermes = 'disabled';

    const t = this.getActiveTheme();
    const cols = process.stdout.columns || 90;
    const width = Math.max(36, Math.min(110, cols));
    const hr = `${t.border}${'─'.repeat(width)}${t.reset}`;

    const costDisplay =
      dash.measuredCostUsd > 0
        ? `$${dash.measuredCostUsd.toFixed(4)} (measured)`
        : dash.estimatedCostUsd > 0
          ? `~$${dash.estimatedCostUsd.toFixed(4)} (estimated)`
          : 'unavailable';

    if (this.displayMode === 'compact' || cols < 64) {
      return [
        hr,
        `${t.headerBg} SHELLGPT (${this.displayMode}) [${this.layoutMode}] ${t.reset} Brain=${t.accent}${activeRoute.primaryBrain}${t.reset} Model=${t.accent}${activeRoute.activeModel}${t.reset}`,
        `Theme=${t.accent}${t.name}${t.reset} | Mode=${t.accent}${cfg.general.executionMode}${t.reset} | Perms=${t.warning}${this.orchestrator.permissions.getMode()}${t.reset} | Ctx=${contextTokens}/${cfg.memory.maxContextTokens} | Cost=${costDisplay}`,
        hr,
      ].join('\n');
    }

    if (this.layoutMode === 'minimal') {
      return [
        hr,
        `${t.headerBg} SHELLGPT [${t.displayName}] ${t.reset} Brain=${t.accent}${activeRoute.primaryBrain}${t.reset} (${activeRoute.activeModel}) | Tasks=${dash.activeTasks} running`,
        `Mode=${t.accent}${cfg.general.executionMode}${t.reset} | Perms=${t.warning}${this.orchestrator.permissions.getMode()}${t.reset} | Ctx=${contextTokens}/${cfg.memory.maxContextTokens} tok | Cost=${costDisplay}`,
        hr,
      ].join('\n');
    }

    const logoBlock = this.logoEnabled ? [`${t.accent}${SHELLGPT_ASCII_BANNER}${t.reset}`] : [];
    const header = [
      hr,
      ...logoBlock,
      `${t.headerBg} SHELLGPT — ${t.displayName} [${this.layoutMode}] (v1.0.0) ${t.reset}`,
      ` Workspace: ${t.path}${path.basename(this.orchestrator.workspaceDir) || this.orchestrator.workspaceDir}${t.reset} ${t.muted}|${t.reset} Brain: ${t.accent}${activeRoute.primaryBrain}${t.reset} (${activeRoute.mode}) ${t.muted}|${t.reset} Workers: ${t.accent}${activeRoute.supportingAgents.join(', ') || 'none'}${t.reset}`,
      ` Provider : ${t.accent}${cfg.routing.enableAutomaticFallback ? 'Auto fallback' : 'Pinned'}${t.reset} (Model: ${t.accent}${activeRoute.activeModel}${t.reset}) ${t.muted}|${t.reset} MCP: ${connectedMcp} connected${anyMcpFailed ? ' (errors)' : ''} ${t.muted}|${t.reset} Tasks: ${dash.activeTasks} active`,
      hr,
    ].join('\n');

    if (this.layoutMode === 'balanced') {
      const balancedAgents = [
        ` Agents   : ${t.tokens.agents.antigravity}Antigravity : ${this.formatState(this.agentStates.antigravity)}${t.reset} | ${t.tokens.agents.codex}OpenAI Codex: ${this.formatState(this.agentStates.codex)}${t.reset} | ${t.tokens.agents.hermes}Hermes Agent: ${this.formatState(this.agentStates.hermes)}${t.reset}`,
        ` Telemetry: ${t.tokens.agents.custom}Custom API : ${this.formatState(this.agentStates.customApi)}${t.reset} | MCP Servers : ${this.formatState(this.agentStates.mcpServers)} (${mcpStatuses.filter((s) => s.enabled).length} configured)`,
      ].join('\n');
      const footer = [
        balancedAgents,
        ` Mode: ${t.accent}${cfg.general.executionMode}${t.reset} ${t.muted}|${t.reset} Permissions: ${t.warning}${this.orchestrator.permissions.getMode()}${t.reset} ${t.muted}|${t.reset} Context: ${contextTokens}/${cfg.memory.maxContextTokens} tok ${t.muted}|${t.reset} Cost: ${costDisplay}`,
        ` ${t.muted}${this.getKeybindingHint()} | theme=${t.name} (${t.capability}) | layout=${this.layoutMode}${t.reset}`,
        hr,
      ].join('\n');
      return `${header}\n${footer}`;
    }

    const teamStatus = this.orchestrator.getTeamStatus();
    const teamSummary = teamStatus.active
      ? `active=true, mode=${teamStatus.teamMode || 'auto'}, planned=${teamStatus.plannedTasks.length}, paused=${teamStatus.dispatchPaused}`
      : 'idle';
    const gitState = this.orchestrator.toolkit.gitStatus();
    const agentPanel = [
      `${t.headerBg} [AGENT, DAG & VERIFICATION PANEL] ${t.reset}`,
      `  • ${t.tokens.agents.antigravity}Antigravity${t.reset} : ${this.formatState(this.agentStates.antigravity)}`,
      `  • ${t.tokens.agents.codex}OpenAI Codex${t.reset}: ${this.formatState(this.agentStates.codex)}`,
      `  • ${t.tokens.agents.hermes}Hermes Agent${t.reset}: ${this.formatState(this.agentStates.hermes)}`,
      `  • ${t.tokens.agents.custom}Custom API${t.reset}  : ${this.formatState(this.agentStates.customApi)}`,
      `  • MCP Servers : ${this.formatState(this.agentStates.mcpServers)} (${mcpStatuses.filter((s) => s.enabled).length} configured)`,
      `  • Team DAG    : ${teamSummary} (${dash.activeTasks} running / ${dash.totalTasks} total)`,
      `  • Git Branch  : ${gitState.branch} (${gitState.modified.length} modified, ${gitState.untracked.length} untracked)`,
      hr,
    ].join('\n');

    const footer = [
      ` Mode: ${t.accent}${cfg.general.executionMode}${t.reset} ${t.muted}|${t.reset} Permissions: ${t.warning}${this.orchestrator.permissions.getMode()}${t.reset} ${t.muted}|${t.reset} Context: ${contextTokens}/${cfg.memory.maxContextTokens} tok ${t.muted}|${t.reset} Cost: ${costDisplay}`,
      ` ${t.muted}${this.getKeybindingHint()} | theme=${t.name} | layout=${this.layoutMode} | /display ${this.displayMode}${t.reset}`,
      hr,
    ].join('\n');

    return `${header}\n${agentPanel}\n${footer}`;
  }

  private formatState(state: string): string {
    const t = this.theme;
    if (state === 'running' || state === 'connected' || state === 'active') {
      return `${t.success}${state}${t.reset}`;
    }
    if (state === 'blocked' || state === 'failed') {
      return `${t.error}${state}${t.reset}`;
    }
    return `${t.muted}${state}${t.reset}`;
  }

  /**
   * Executes an interactive slash command and returns a formatted output string.
   */
  public async handleSlashCommand(rawInput: string): Promise<{
    handled: boolean;
    shouldExit?: boolean;
    output: string;
  }> {
    const trimmed = rawInput.trim();
    if (!trimmed.startsWith('/')) {
      return { handled: false, output: '' };
    }

    const parts = trimmed.split(/\s+/);
    const cmd = parts[0].toLowerCase();
    const sub = parts[1]?.toLowerCase();
    const arg2 = parts[2];

    if (cmd === '/exit' || cmd === '/quit') {
      return { handled: true, shouldExit: true, output: 'Exiting ShellGPT. Session saved.' };
    }

    if (cmd === '/palette' || cmd === '/commands') {
      const q = parts.slice(1).join(' ').trim();
      return {
        handled: true,
        output: this.palette.formatMarkdown(q || undefined),
      };
    }

    if (cmd === '/display' || cmd === '/expand' || cmd === '/collapse') {
      if (cmd === '/expand') {
        this.collapsedToolOutputs = false;
        this.displayMode = 'expanded';
        return { handled: true, output: 'Switched to expanded display with full tool outputs.' };
      }
      if (cmd === '/collapse') {
        this.collapsedToolOutputs = true;
        return { handled: true, output: 'Tool outputs set to collapsible preview mode.' };
      }
      if (!sub) {
        return {
          handled: true,
          output: `Display mode: ${this.displayMode} (collapsedToolOutputs=${this.collapsedToolOutputs}). Options: compact | expanded | toggle | collapse | expand`,
        };
      }
      if (sub === 'compact' || sub === 'expanded') {
        this.setDisplayMode(sub);
        return { handled: true, output: `Switched display mode to "${this.displayMode}".` };
      }
      if (sub === 'toggle') {
        this.setDisplayMode(this.displayMode === 'expanded' ? 'compact' : 'expanded');
        return { handled: true, output: `Switched display mode to "${this.displayMode}".` };
      }
      if (sub === 'collapse') {
        this.collapsedToolOutputs = true;
        return { handled: true, output: 'Tool outputs set to collapsible preview mode.' };
      }
      if (sub === 'expand') {
        this.collapsedToolOutputs = false;
        return { handled: true, output: 'Tool outputs set to expanded mode.' };
      }
    }

    if (cmd === '/help') {
      return {
        handled: true,
        output: [
          `# ShellGPT Interactive Slash Commands`,
          `- **/brain auto | antigravity | codex | hermes | api | local | status | fallback | reset** — Unified Brain Selector`,
          `- **/agent | /agents [antigravity | codex | hermes | auto | custom | local | status | list | route]** — Switch or inspect agents`,
          `- **/route [explain]** — Show or explain active model and agent routing`,
          `- **/delegate <agent> <objective>** — Dispatch bounded subagent delegation`,
          `- **/workers** — List built-in autonomous worker roles`,
          `- **/tasks** — List persisted tasks in active session`,
          `- **/model [model-id]** — View or switch active model`,
          `- **/provider | /gateway [list | test | priority | fallback]** — Manage Universal Provider Gateway`,
          `- **/profile [list | add | use | budget | revoke | unrevoke | rotate | remove]** — Manage multi-key credential profiles`,
          `- **/diff [file] | /review [target]** — Show workspace diff or static code/security review`,
          `- **/upstream [status | check] | /secret list** — Inspect pinned upstream snapshot & secret key names`,
          `- **/mcp list | add | remove | enable | disable | test | tools | resources | logs | doctor** — Manage MCP servers`,
          `- **/rea status | doctor | tools | analyze | report | configure | engines** — REA Reverse Engineering commands`,
          `- **/hermes** — Inspect Hermes ACP adapter and bridge inventory`,
          `- **/session | /resume [list | new | resume | fork | rename | search | export | delete]** — Manage SQLite conversations`,
          `- **/plan <prompt>** — Generate read-only architectural/task plan`,
          `- **/mode <ask|plan|edit|agent|review|auto>** — Change execution mode`,
          `- **/permissions <read-only|ask|workspace-write|trusted-automation|sandbox>** — Change permission policy`,
          `- **/skills | /hooks [trust|untrust|enable|disable <name>] | /plugins | /plugin [inspect|validate|approve|enable|disable|uninstall|install <arg>]**`,
          `- **/compat [scan|validate|diff] | /import <claude|hermes>** — Compatibility diagnostics & dry-run import`,
          `- **/security | /redteam** — Inspect security kernel boundaries, hook trust hashes, and quarantined plugins`,
          `- **/config | /memory [list|save|delete|purge] | /remember <key> <text> | /output-style [name]** — Memory & styles`,
          `- **/checkpoint [label] | /undo | /rewind | /rollback [checkpoint-id]** — Create or restore file checkpoints`,
          `- **/verify [command]** — Run verification pipeline`,
          `- **/dashboard | /usage | /budget** — Show observability, token usage, and credential budgets`,
          `- **/theme [list|preview <id>|use <id>|import <file>|export <id> [file]]** — Manage 8+ terminal themes`,
          `- **/layout <minimal|balanced|dashboard> | /logo <on|off> | /display <compact|expanded>** — Configure TUI layout`,
          `- **/exit | /quit** — Save session and exit`,
        ].join('\n'),
      };
    }

    if (cmd === '/clear') {
      return {
        handled: true,
        output: `\x1b[2J\x1b[H${await this.renderDashboardFrame()}`,
      };
    }

    if (cmd === '/status') {
      return {
        handled: true,
        output: await this.renderDashboardFrame(),
      };
    }

    if (cmd === '/doctor') {
      const [caps, providerHealth, mcpDoctor, reaDoctor, hermesStatus, route] = await Promise.all([
        this.orchestrator.getAgentCapabilities(),
        this.orchestrator.providers.checkAllHealth(),
        this.orchestrator.mcp.runDoctor(),
        this.orchestrator.rea.runDoctor(),
        this.orchestrator.hermes.getStatus(),
        this.orchestrator.resolveRoute(),
      ]);
      return {
        handled: true,
        output: [
          `# ShellGPT Doctor`,
          `- Route: ${route.primaryBrain} (${route.mode}, model=${route.activeModel})`,
          ...caps.map((c) => `- Agent ${c.id}: installed=${c.installed}, auth=${c.authenticated}, healthy=${c.healthy}`),
          `- Hermes ACP: ${hermesStatus.diagnostic}`,
          `- Providers healthy: ${providerHealth.filter((p) => p.healthy).length}/${providerHealth.length}`,
          `- MCP servers: ${mcpDoctor.map((m) => `${m.server}=${m.healthy}`).join(', ') || 'none'}`,
          `- REA: ${reaDoctor.diagnostic}`,
        ].join('\n'),
      };
    }

    if (cmd === '/brain') {
      const validBrainCmds = [
        'auto',
        'antigravity',
        'codex',
        'hermes',
        'api',
        'local',
        'status',
        'fallback',
        'reset',
      ] as const;
      const brainSub = (sub || 'status') as (typeof validBrainCmds)[number];
      if (!validBrainCmds.includes(brainSub)) {
        return {
          handled: true,
          output: `Invalid /brain command "${sub}". Choose one of: ${validBrainCmds.join(', ')}`,
        };
      }
      const res = await this.orchestrator.selectBrain(brainSub, arg2);
      return {
        handled: true,
        output: res.output,
      };
    }

    if (cmd === '/route') {
      if (sub === 'explain') {
        const exp = await this.orchestrator.explainRoute();
        return {
          handled: true,
          output: [
            `# Routing Explanation`,
            `- Selected Mode: ${exp.decision.mode} (${exp.decision.primaryBrain}, model=${exp.decision.activeModel})`,
            `- Reason: ${exp.decision.reason}`,
            `- Pipeline: ${(exp.providerExplanation.pipelineStages || []).join(' -> ')}`,
            ``,
            exp.providerExplanation.summary,
          ].join('\n'),
        };
      }
      if (sub === 'strategy') {
        if (!arg2) {
          return {
            handled: true,
            output: `Current routing strategy: ${this.orchestrator.configManager.get().routing.modelStrategy}\nAvailable: ${RoutingStrategySchema.options.join(', ')}`,
          };
        }
        const parsed = RoutingStrategySchema.safeParse(parts[2]);
        if (!parsed.success) {
          return {
            handled: true,
            output: `Invalid strategy "${parts[2]}". Choose one of: ${RoutingStrategySchema.options.join(', ')}`,
          };
        }
        this.orchestrator.configManager.update((cfg) => {
          cfg.routing.modelStrategy = parsed.data;
        });
        return { handled: true, output: `Routing strategy set to "${parsed.data}".` };
      }
      if (sub === 'priority') {
        if (!arg2) {
          return {
            handled: true,
            output: `Current provider priority: ${this.orchestrator.configManager.get().routing.providerPriority.join(' -> ')}`,
          };
        }
        const nextOrder = parts.slice(2).join(' ').split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
        this.orchestrator.configManager.update((cfg) => {
          cfg.routing.providerPriority = nextOrder;
        });
        return { handled: true, output: `Updated provider priority: ${nextOrder.join(' -> ')}` };
      }
      if (sub === 'history') {
        const persisted = this.orchestrator.memory.getRoutingOutcomes(25);
        const hist =
          persisted.length > 0
            ? persisted.map(
                (h) =>
                  `- [${h.timestamp}] ${h.providerId}/${h.model} (task=${h.taskType}, ${h.strategy}): ok=${h.success}, verified=${h.verified}, latency=${h.latencyMs}ms${h.error ? `, error=${h.error}` : ''}`,
              )
            : this.orchestrator.providers
                .getRouteHistory(20)
                .map(
                  (h) =>
                    `- [${h.timestamp}] ${h.providerId}/${h.model} (${h.strategy}): ok=${h.success}, verified=${Boolean(h.verified)}, latency=${h.latencyMs}ms${h.error ? `, error=${h.error}` : ''}`,
                );
        return {
          handled: true,
          output:
            hist.length > 0
              ? hist.join('\n')
              : 'No live route outcome history recorded in this workspace yet.',
        };
      }
      if (sub === 'stats') {
        const sqlStats = this.orchestrator.memory.getRoutingStats();
        const memStats = this.orchestrator.providers.getRoutingStats();
        return {
          handled: true,
          output: [
            `# Adaptive Routing Statistics`,
            ...(sqlStats.length > 0
              ? sqlStats.map(
                  (s) =>
                    `- **${s.providerId}/${s.model}** [task=${s.taskType}]: total=${s.totalCount}, ok=${s.successCount}, verified=${s.verifiedCount} (${Math.round(s.verifiedRate * 100)}%), avgLatency=${s.avgLatencyMs}ms`,
                )
              : memStats.length > 0
                ? memStats.map(
                    (s) =>
                      `- **${s.key}**: ok=${s.successCount}, fail=${s.failureCount}, verified=${s.verifiedCount}, ewmaLatency=${s.ewmaLatencyMs ?? 'n/a'}ms`,
                  )
                : ['- No routing outcome statistics recorded yet.']),
          ].join('\n'),
        };
      }
      if (sub === 'reset-learning') {
        const res = this.orchestrator.resetRoutingLearning();
        return {
          handled: true,
          output: `Cleared adaptive routing learning (${res.removedRows} persisted SQLite outcome(s) removed).`,
        };
      }
      if (sub === 'health') {
        const stats = this.orchestrator.providers.getCandidateHealth();
        const providerHealth = await this.orchestrator.providers.checkAllHealth();
        return {
          handled: true,
          output: [
            `# Candidate Routing Health`,
            ...(stats.length > 0
              ? stats.map((s) => `- **${s.key}**: ok=${s.successCount}, fail=${s.failureCount}, ewmaLatency=${s.ewmaLatencyMs ?? 'unavailable'}ms`)
              : ['- No runtime EWMA call metrics recorded yet; displaying endpoint health:']),
            ...providerHealth.map((p) => `- **${p.providerId}**: healthy=${p.healthy}, auth=${p.authenticated}, latency=${p.latencyMs ?? 'unavailable'}ms — ${p.diagnostic}`),
          ].join('\n'),
        };
      }
      const route = await this.orchestrator.resolveRoute();
      return { handled: true, output: JSON.stringify(route, null, 2) };
    }

    if (cmd === '/index') {
      if (!sub || sub === 'status') {
        const st = this.orchestrator.repoIndex.status();
        return {
          handled: true,
          output: st.exists
            ? `# Repository Index Status\n- Path: ${st.indexPath}\n- Built At: ${st.builtAt}\n- Files: ${st.fileCount} (stale=${st.staleCount})\n- Languages: ${Object.entries(st.languages).map(([k, v]) => `${k}=${v}`).join(', ')}`
            : `Repository index not built yet. Run \`/index build\` or \`shellgpt index build\`.`,
        };
      }
      if (sub === 'build' || sub === 'refresh') {
        const summary = this.orchestrator.repoIndex.build({ force: arg2 === '--force' });
        return {
          handled: true,
          output: `Repository index updated (${summary.fileCount} files: ${summary.indexedCount} indexed, ${summary.reusedCount} reused, ${summary.removedCount} removed in ${summary.durationMs}ms).`,
        };
      }
      if (sub === 'search') {
        const query = parts.slice(2).join(' ').trim();
        if (!query) return { handled: true, output: 'Usage: /index search <query>' };
        const hits = this.orchestrator.repoIndex.search(query, 10);
        return {
          handled: true,
          output:
            hits.length > 0
              ? hits
                  .map(
                    (h) =>
                      `- **${h.path}** (score=${h.score}, lang=${h.language}${h.matchedSymbols.length ? `, symbols=${h.matchedSymbols.join(', ')}` : ''})`,
                  )
                  .join('\n')
              : `No indexed files matched "${query}".`,
        };
      }
      if (sub === 'clear') {
        const removed = this.orchestrator.repoIndex.clear();
        return {
          handled: true,
          output: removed ? 'Cleared local repository index.' : 'No repository index existed.',
        };
      }
    }

    if (cmd === '/plan') {
      const prompt = parts.slice(1).join(' ');
      if (!prompt) return { handled: true, output: 'Usage: /plan <prompt>' };
      const res = await this.orchestrator.processUserRequest({ prompt, mode: 'plan' });
      return { handled: true, output: res.responseText };
    }

    if (cmd === '/delegate') {
      const target = parts[1];
      const objective = parts.slice(2).join(' ');
      if (!target || !objective) {
        return { handled: true, output: 'Usage: /delegate <antigravity|codex|hermes|custom-api:id> <objective>' };
      }
      const env = this.orchestrator.instructions.createDelegationEnvelope({
        parentSessionId: this.orchestrator.getActiveSession().id,
        requestedBy: 'shellgpt-tui',
        assignedTo: target,
        role: (target === 'antigravity' ? 'Architect' : 'Backend Engineer') as WorkerRoleName,
        objective,
        scope: 'Interactive delegation',
        allowedPaths: ['.'],
        permissions: this.orchestrator.permissions.getMode(),
      });
      const out = await this.orchestrator.executeDelegatedEnvelope(env);
      return {
        handled: true,
        output: `Delegated ${out.task_id} -> ${out.assigned_to}: status=${out.status}\n${out.summary}`,
      };
    }

    if (cmd === '/workers') {
      return {
        handled: true,
        output: Object.values(BUILTIN_WORKER_ROLES)
          .map((r) => `- **${r.role}** (${r.preferredAgent}): ${r.description}`)
          .join('\n'),
      };
    }

    if (cmd === '/tasks') {
      const tasks = this.orchestrator.memory.listSessionTasks(this.orchestrator.getActiveSession().id);
      return {
        handled: true,
        output:
          tasks.length > 0
            ? tasks
                .map((t) => `- **${t.taskId}** [${t.state}] agent=${t.agentId}: ${t.objective.slice(0, 80)}`)
                .join('\n')
            : 'No persisted tasks in active session.',
      };
    }

    if (cmd === '/resume') {
      const sessions = this.orchestrator.memory.listSessions();
      if (sub) {
        const numericIdx = /^\d+$/.test(parts[1]) ? Number(parts[1]) - 1 : -1;
        const matched =
          numericIdx >= 0 && numericIdx < sessions.length
            ? sessions[numericIdx]
            : this.orchestrator.memory.getSession(parts[1]);
        if (!matched) return { handled: true, output: `Session "${parts[1]}" not found.` };
        this.orchestrator.setActiveSession(matched);
        return { handled: true, output: `Resumed session ${matched.id} ("${matched.title}").` };
      }
      return {
        handled: true,
        output:
          sessions
            .map(
              (s, idx) =>
                `[${idx + 1}] **${s.id}** | ${s.title} | brain=\`${s.primaryAgent}\` (${s.updatedAt})`,
            )
            .join('\n') || 'No sessions found.',
      };
    }

    if (cmd === '/session') {
      if (!sub || sub === 'list') {
        const sessions = this.orchestrator.memory.listSessions();
        return {
          handled: true,
          output:
            sessions
              .map(
                (s) =>
                  `- **${s.id}** | ${s.title} | brain=\`${s.primaryAgent}\` | updated=${s.updatedAt}`,
              )
              .join('\n') || 'No sessions found.',
        };
      }
      if (sub === 'new') {
        const title = parts.slice(2).join(' ') || 'New ShellGPT Session';
        const created = this.orchestrator.memory.createSession({ title });
        this.orchestrator.setActiveSession(created);
        return {
          handled: true,
          output: `Created and activated session ${created.id} ("${created.title}").`,
        };
      }
      if (sub === 'resume' && arg2) {
        const sess = this.orchestrator.memory.getSession(arg2);
        if (!sess) return { handled: true, output: `Session "${arg2}" not found.` };
        this.orchestrator.setActiveSession(sess);
        return {
          handled: true,
          output: `Resumed session ${sess.id} ("${sess.title}").`,
        };
      }
      if (sub === 'fork') {
        const targetId = arg2 || this.orchestrator.getActiveSession().id;
        const forked = this.orchestrator.memory.forkSession(targetId, parts.slice(3).join(' ') || undefined);
        if (!forked) return { handled: true, output: `Session "${targetId}" not found.` };
        return {
          handled: true,
          output: `Forked session -> ${forked.id} ("${forked.title}").`,
        };
      }
      if (sub === 'rename' && arg2 && parts[3]) {
        const newTitle = parts.slice(3).join(' ');
        const ok = this.orchestrator.memory.renameSession(arg2, newTitle);
        return {
          handled: true,
          output: ok
            ? `Renamed session ${arg2} to "${newTitle}".`
            : `Session "${arg2}" not found.`,
        };
      }
      if (sub === 'search' && arg2) {
        const query = parts.slice(2).join(' ');
        const hits = this.orchestrator.memory.searchHistory(query);
        return {
          handled: true,
          output:
            hits.length > 0
              ? `Found ${hits.length} message(s) matching "${query}":\n` +
                hits
                  .slice(0, 15)
                  .map(
                    (m) =>
                      `- [${m.sessionId}] (${m.role}): ${m.content.replace(/\s+/g, ' ').slice(0, 140)}`,
                  )
                  .join('\n')
              : `No messages matched "${query}".`,
        };
      }
      if (sub === 'export') {
        const targetId = arg2 || this.orchestrator.getActiveSession().id;
        const fmt = parts[3] || 'md';
        const out =
          fmt === 'json'
            ? this.orchestrator.memory.exportSessionJson(targetId)
            : this.orchestrator.memory.exportSessionMarkdown(targetId);
        return { handled: true, output: out };
      }
      if (sub === 'delete' && arg2) {
        const ok = this.orchestrator.memory.deleteSession(arg2);
        return {
          handled: true,
          output: ok ? `Deleted session ${arg2}.` : `Session "${arg2}" not found.`,
        };
      }
    }

    if (cmd === '/agent' || cmd === '/agents') {
      const compatMode = this.orchestrator.configManager.get().compatibility.mode;
      const homeDir = path.dirname(this.orchestrator.configManager.getGlobalConfigDir());
      const customAgents = discoverCustomAgents(this.orchestrator.workspaceDir, homeDir, compatMode);

      if (sub === 'run' && arg2) {
        const promptText = parts.slice(3).join(' ').trim();
        if (!promptText) {
          return { handled: true, output: `Usage: /agent run <name> <prompt>` };
        }
        const customDef = customAgents.find((a) => a.name.toLowerCase() === arg2.toLowerCase());
        if (customDef) {
          const res = await this.orchestrator.processUserRequest({
            prompt: promptText,
            overrideModel: customDef.model,
            customSystemInstructions: customDef.systemPrompt,
          });
          return {
            handled: true,
            output: `[Custom Agent: ${customDef.name}]\n${res.responseText}`,
          };
        }
        const res = await this.orchestrator.processUserRequest({
          prompt: promptText,
          overrideAgent: arg2.toLowerCase(),
        });
        return { handled: true, output: res.responseText };
      }

      const targetArg = sub === 'use' && arg2 ? arg2.toLowerCase() : sub;
      const modelArg = sub === 'use' && arg2 ? parts[3] : arg2;
      if (
        targetArg === 'antigravity' ||
        targetArg === 'codex' ||
        targetArg === 'hermes' ||
        targetArg === 'auto' ||
        targetArg === 'custom' ||
        targetArg === 'local'
      ) {
        const switched = await this.orchestrator.switchAgent(targetArg, modelArg);
        return {
          handled: true,
          output: [
            `Switched primary brain from "${switched.previousAgent}" to "${switched.newRoute.primaryBrain}" (Mode: ${switched.newRoute.mode}, Model: ${switched.newRoute.activeModel}).`,
            `Context transfer summary preserved (${switched.transferSummary.recentConversation.length} recent turns, ${switched.transferSummary.modifiedFiles.length} modified files).`,
          ].join('\n'),
        };
      }

      if (sub === 'route') {
        const route = await this.orchestrator.resolveRoute();
        return {
          handled: true,
          output: JSON.stringify(route, null, 2),
        };
      }

      const caps = await this.orchestrator.getAgentCapabilities();
      const lines = caps.map(
        (c) =>
          `- **${c.name}** (\`${c.id}\`): installed=${c.installed}, authenticated=${c.authenticated}, healthy=${c.healthy}\n  Runtime: ${c.runtime}\n  Diagnostic: ${c.diagnostic}`,
      );
      if (customAgents.length > 0) {
        lines.push('', '### Custom Agents (.claude/agents & .shellgpt/agents)');
        for (const ca of customAgents) {
          lines.push(`- **${ca.name}**${ca.model ? ` (model=${ca.model})` : ''}: ${ca.description}`);
        }
      }
      return {
        handled: true,
        output: lines.join('\n'),
      };
    }

    if (cmd === '/profile') {
      const cfg = this.orchestrator.configManager.get();
      if (!sub || sub === 'list') {
        const profiles = Object.values(cfg.credentialProfiles);
        return {
          handled: true,
          output: profiles.length > 0
            ? profiles.map((p) =>
                `- **${p.id}** (${p.providerId}): enabled=${p.enabled}, revoked=${p.revoked}, priority=${p.priority}, spent=$${p.spentUsd.toFixed(4)}/${p.budgetLimitUsd !== undefined ? `$${p.budgetLimitUsd}` : 'unlimited'}, secretRef=${p.secretRef}`
              ).join('\n')
            : 'No named credential profiles configured. Use `/profile add <id> <providerId> <secretRef> [priority] [budgetUsd]`.',
        };
      }
      if (sub === 'add') {
        const id = parts[2];
        const providerId = parts[3];
        const secretRef = parts[4];
        if (!id || !providerId || !secretRef) {
          return {
            handled: true,
            output: 'Usage: /profile add <id> <providerId> <secretRef> [priority] [budgetUsd] [--expires <iso>] [--failover]',
          };
        }
        const rest = parts.slice(5);
        const numericArgs: string[] = [];
        let expiresAt: string | undefined;
        let allowFailover = false;
        for (let i = 0; i < rest.length; i++) {
          const tok = rest[i];
          if (tok === '--failover') {
            allowFailover = true;
          } else if (tok === '--expires') {
            expiresAt = rest[i + 1];
            i++;
          } else {
            numericArgs.push(tok);
          }
        }
        if (expiresAt !== undefined && (!expiresAt || !Number.isFinite(Date.parse(expiresAt)))) {
          return { handled: true, output: 'Invalid --expires timestamp; expected valid ISO-8601 date.' };
        }
        const priority = numericArgs[0] ? Number(numericArgs[0]) : 100;
        const budgetLimitUsd = numericArgs[1] ? Number(numericArgs[1]) : undefined;
        if (!Number.isFinite(priority) || (budgetLimitUsd !== undefined && !Number.isFinite(budgetLimitUsd))) {
          return { handled: true, output: 'Priority and optional budget must be finite numbers.' };
        }
        this.orchestrator.configManager.addCredentialProfile({
          id,
          providerId,
          label: id,
          secretRef,
          enabled: true,
          revoked: false,
          priority,
          spentUsd: 0,
          budgetLimitUsd,
          expiresAt,
          allowFailover,
        });
        return {
          handled: true,
          output: `Added credential profile "${id}" for provider "${providerId}" (secretRef=${secretRef}${expiresAt ? `, expiresAt=${expiresAt}` : ''}).`,
        };
      }
      if (sub === 'use' && parts[2]) {
        const profile = cfg.credentialProfiles[parts[2]];
        if (!profile) return { handled: true, output: `Credential profile "${parts[2]}" not found.` };
        if (profile.revoked) return { handled: true, output: `Credential profile "${parts[2]}" is revoked.` };
        this.orchestrator.configManager.update((c) => {
          if (c.providers[profile.providerId]) {
            c.providers[profile.providerId].activeCredentialProfileId = profile.id;
          }
          c.routing.activeCredentialProfileId = profile.id;
          c.routing.activeProviderId = profile.providerId;
        });
        return { handled: true, output: `Activated credential profile "${profile.id}" for provider "${profile.providerId}".` };
      }
      if (sub === 'budget' && parts[2] && parts[3]) {
        const usd = Number(parts[3]);
        if (!Number.isFinite(usd) || usd < 0) return { handled: true, output: 'Budget must be a non-negative number.' };
        if (!cfg.credentialProfiles[parts[2]]) return { handled: true, output: `Credential profile "${parts[2]}" not found.` };
        this.orchestrator.configManager.update((c) => {
          c.credentialProfiles[parts[2]].budgetLimitUsd = usd;
        });
        return { handled: true, output: `Updated budget limit for "${parts[2]}" to $${usd.toFixed(2)}.` };
      }
      if (sub === 'revoke' && parts[2]) {
        const ok = this.orchestrator.configManager.revokeCredentialProfile(parts[2]);
        return { handled: true, output: ok ? `Revoked credential profile "${parts[2]}".` : `Credential profile "${parts[2]}" not found.` };
      }
      if (sub === 'unrevoke' && parts[2]) {
        if (!cfg.credentialProfiles[parts[2]]) return { handled: true, output: `Credential profile "${parts[2]}" not found.` };
        this.orchestrator.configManager.update((c) => {
          c.credentialProfiles[parts[2]].revoked = false;
          c.credentialProfiles[parts[2]].enabled = true;
        });
        return { handled: true, output: `Restored credential profile "${parts[2]}".` };
      }
      if ((sub === 'remove' || sub === 'rm') && parts[2]) {
        const ok = this.orchestrator.configManager.removeCredentialProfile(parts[2]);
        return { handled: true, output: ok ? `Removed credential profile "${parts[2]}".` : `Credential profile "${parts[2]}" not found.` };
      }
      if (sub === 'rotate' && parts[2] && parts[3]) {
        const ok = this.orchestrator.configManager.rotateCredentialProfileSecret(parts[2], parts[3], parts[4]);
        return {
          handled: true,
          output: ok
            ? `Rotated secret for credential profile "${parts[2]}".`
            : `Cannot rotate profile "${parts[2]}" (not found or revoked).`,
        };
      }
      return { handled: true, output: 'Usage: /profile <list|add|use|budget|revoke|unrevoke|rotate|remove>' };
    }

    if (cmd === '/model') {
      if (sub === 'auto') {
        this.orchestrator.configManager.update((cfg) => {
          cfg.routing.activeModel = undefined;
        });
        return { handled: true, output: 'Cleared manual model pin; automatic model routing enabled.' };
      }
      if (sub === 'refresh') {
        const entries = await this.orchestrator.providers.registry.listModels({ refresh: true });
        return {
          handled: true,
          output:
            entries.length > 0
              ? `Refreshed ${entries.length} model catalog entries:\n` +
                entries.slice(0, 30).map((m) => `- ${m.providerId}/${m.modelId} [${m.verificationStatus}]`).join('\n')
              : 'No configured or reachable models discovered across providers.',
        };
      }
      if (sub === 'search' && arg2) {
        await this.orchestrator.providers.registry.listModels();
        const hits = this.orchestrator.providers.registry.search(parts.slice(2).join(' '));
        return {
          handled: true,
          output:
            hits.length > 0
              ? hits.map((m) => `- **${m.providerId}/${m.modelId}** (${m.verificationStatus}): ctx=${m.contextCapacity ?? 'unknown'}, tools=${m.supportsToolCalling}`).join('\n')
              : `No models matched "${parts.slice(2).join(' ')}".`,
        };
      }
      if (sub === 'info' && arg2) {
        await this.orchestrator.providers.registry.listModels();
        const info = this.orchestrator.providers.registry.getInfo(parts[2]);
        return {
          handled: true,
          output: info ? JSON.stringify(info, null, 2) : `Model "${parts[2]}" not found in registry.`,
        };
      }
      if (sub && sub !== 'list') {
        const chosen = sub === 'use' && parts[2] ? parts[2] : parts[1];
        this.orchestrator.configManager.update((cfg) => {
          cfg.routing.activeModel = chosen;
        });
        return {
          handled: true,
          output: `Active model set to "${chosen}".`,
        };
      }
      const [route, catalog] = await Promise.all([
        this.orchestrator.resolveRoute(),
        this.orchestrator.providers.registry.listModels(),
      ]);
      return {
        handled: true,
        output: [
          `Active model: ${route.activeModel} (Primary brain: ${route.primaryBrain})`,
          ...(catalog.length > 0
            ? ['', `Catalog (${catalog.length} entries):`, ...catalog.slice(0, 20).map((m) => `- ${m.providerId}/${m.modelId} [${m.verificationStatus}]`)]
            : []),
        ].join('\n'),
      };
    }

    if (cmd === '/provider' || cmd === '/gateway') {
      if (sub === 'test') {
        const healths = await this.orchestrator.providers.checkAllHealth();
        return {
          handled: true,
          output: healths
            .map(
              (h) =>
                `- **${h.providerId}**: healthy=${h.healthy}, auth=${h.authenticated} — ${h.diagnostic}`,
            )
            .join('\n'),
        };
      }
      if (sub === 'priority') {
        const prio = this.orchestrator.configManager.get().routing.providerPriority;
        return {
          handled: true,
          output: `Provider routing priority: ${prio.join(' -> ')}`,
        };
      }
      if (sub === 'fallback') {
        const r = this.orchestrator.configManager.get().routing;
        return {
          handled: true,
          output: `Fallback policy: preferAntigravityWhenNoApi=${r.preferAntigravityWhenNoApi}, fallbackToCodex=${r.fallbackToCodex}, allowLocalModelRecovery=${r.allowLocalModelRecovery}, allowBillableFallback=${r.allowBillableFallback}`,
        };
      }
      const list = this.orchestrator.providers.listProviders();
      return {
        handled: true,
        output: list
          .map(
            (p) =>
              `- **${p.id}** (${p.profile.name}): format=${p.profile.apiFormat}, baseUrl=${p.profile.baseUrl || '(unset)'}, defaultModel=${p.profile.defaultModel || '(unset)'}`,
          )
          .join('\n'),
      };
    }

    if (cmd === '/mcp') {
      if (sub === 'doctor' || sub === 'test') {
        const reports = await this.orchestrator.mcp.runDoctor();
        return {
          handled: true,
          output: reports
            .map(
              (r) =>
                `- **${r.server}**: healthy=${r.healthy}, tools=${r.toolCount} — ${r.detail}`,
            )
            .join('\n'),
        };
      }
      if (sub === 'tools') {
        await this.orchestrator.mcp.runDoctor();
        const tools = this.orchestrator.mcp.getDiscoveredTools();
        return {
          handled: true,
          output: `Discovered ${tools.length} MCP tools:\n` +
            tools.slice(0, 30).map((t) => `- \`${t.qualifiedName}\`: ${t.description || ''}`).join('\n') +
            (tools.length > 30 ? `\n...and ${tools.length - 30} more.` : ''),
        };
      }
      if (sub === 'resources') {
        const res = this.orchestrator.mcp.getDiscoveredResources();
        return {
          handled: true,
          output: `Discovered ${res.length} MCP resources.`,
        };
      }
      if (sub === 'logs') {
        const logs = this.orchestrator.mcp.getLogs(20);
        return {
          handled: true,
          output: logs.map((l) => `[${l.timestamp}] [${l.server}] ${l.message}`).join('\n') || 'No MCP logs.',
        };
      }
      if (sub === 'enable' && arg2) {
        const ok = this.orchestrator.mcp.setServerEnabled(arg2, true);
        return { handled: true, output: ok ? `Enabled MCP server "${arg2}".` : `Server "${arg2}" not found.` };
      }
      if (sub === 'disable' && arg2) {
        const ok = this.orchestrator.mcp.setServerEnabled(arg2, false);
        return { handled: true, output: ok ? `Disabled MCP server "${arg2}".` : `Server "${arg2}" not found.` };
      }
      if (sub === 'remove' && arg2) {
        const ok = this.orchestrator.mcp.removeServer(arg2);
        return { handled: true, output: ok ? `Removed MCP server "${arg2}".` : `Server "${arg2}" not found.` };
      }
      if (sub === 'add' && arg2 && parts[3]) {
        const isUrl = /^https?:\/\//i.test(parts[3]);
        this.orchestrator.mcp.addServer({
          name: arg2,
          transport: isUrl ? 'streamable-http' : 'stdio',
          command: isUrl ? undefined : parts[3],
          args: isUrl ? undefined : parts.slice(4),
          url: isUrl ? parts[3] : undefined,
          enabled: true,
        });
        return { handled: true, output: `Added MCP server "${arg2}".` };
      }
      const statuses = this.orchestrator.mcp.getAllStatuses();
      return {
        handled: true,
        output: statuses
          .map(
            (s) =>
              `- **${s.name}** (${s.transport}): enabled=${s.enabled}, connected=${s.connected}, tools=${s.toolCount}`,
          )
          .join('\n') || 'No MCP servers configured.',
      };
    }

    if (cmd === '/rea') {
      if (sub === 'doctor' || sub === 'status') {
        const doc = await this.orchestrator.rea.runDoctor();
        return {
          handled: true,
          output: [
            `# REA MCP Status`,
            `- **Installed**: ${doc.installed} (${doc.version || 'N/A'})`,
            `- **Binary**: \`${doc.binaryPath || 'N/A'}\``,
            `- **MCP Healthy**: ${doc.mcpHealthy}`,
            `- **Verified Tools**: ${doc.observedTools}`,
            `- **Verified Prompts**: ${doc.observedPrompts}`,
            `- **Request Flow OK**: ${doc.requestFlowOk}`,
            `- **Diagnostic**: ${doc.diagnostic}`,
          ].join('\n'),
        };
      }
      if (sub === 'engines') {
        const engines = this.orchestrator.rea.detectEngines();
        return {
          handled: true,
          output: engines
            .map(
              (e) =>
                `- **${e.name}**: available=${e.available} (${e.pathOrDetail})\n  Capabilities: ${e.capabilities.join(', ')}`,
            )
            .join('\n'),
        };
      }
      if (sub === 'tools') {
        const tools = await this.orchestrator.rea.discoverLiveReaTools();
        return {
          handled: true,
          output: `REA exposes ${tools.length} verified MCP tools:\n` +
            tools.slice(0, 35).map((t) => `- \`${t.name}\`: ${t.description || ''}`).join('\n') +
            (tools.length > 35 ? `\n...and ${tools.length - 35} more.` : ''),
        };
      }
      if (sub === 'analyze' || sub === 'report') {
        const ev = await this.orchestrator.rea.analyzeTarget({
          targetPath: arg2,
          explicitAuthorization: true,
        });
        return {
          handled: true,
          output: this.orchestrator.rea.generateReport([ev]),
        };
      }
      if (sub === 'configure') {
        this.orchestrator.rea.ensureRegisteredInMcp();
        return {
          handled: true,
          output: 'REA MCP server configuration verified and registered in ShellGPT.',
        };
      }
      const doc = await this.orchestrator.rea.runDoctor();
      return { handled: true, output: doc.diagnostic };
    }

    if (cmd === '/mode') {
      const validModes: ExecutionMode[] = ['ask', 'plan', 'edit', 'agent', 'review', 'auto'];
      if (!sub) {
        return {
          handled: true,
          output: `Current execution mode: "${this.orchestrator.configManager.get().general.executionMode}". Available: ${validModes.join(', ')}`,
        };
      }
      if (validModes.includes(sub as ExecutionMode)) {
        this.orchestrator.configManager.update((cfg) => {
          cfg.general.executionMode = sub as ExecutionMode;
        });
        return { handled: true, output: `Execution mode set to "${sub}".` };
      }
      return { handled: true, output: `Invalid mode. Choose one of: ${validModes.join(', ')}` };
    }

    if (cmd === '/permissions') {
      const validPerms: PermissionMode[] = [
        'read-only',
        'ask',
        'workspace-write',
        'trusted-automation',
        'sandbox',
      ];
      if (!sub) {
        return {
          handled: true,
          output: `Current permission mode: "${this.orchestrator.permissions.getMode()}". Available: ${validPerms.join(', ')}`,
        };
      }
      if (validPerms.includes(sub as PermissionMode)) {
        this.orchestrator.permissions.setMode(sub as PermissionMode);
        this.orchestrator.configManager.update((cfg) => {
          cfg.general.defaultPermissionMode = sub as PermissionMode;
        });
        return { handled: true, output: `Permission mode updated to "${sub}".` };
      }
      return { handled: true, output: `Invalid permission mode. Choose: ${validPerms.join(', ')}` };
    }

    if (cmd === '/hermes') {
      const [status, bridgeScan] = await Promise.all([
        this.orchestrator.hermes.getStatus(),
        Promise.resolve(this.orchestrator.hermesBridge.scan()),
      ]);
      return {
        handled: true,
        output: [
          `# Hermes Integration Status`,
          `- **Installed**: ${status.installed}, authenticated=${status.authenticated}, transport=${status.transport}`,
          `- **Diagnostic**: ${status.diagnostic}`,
          `- **Hermes Home**: ${this.orchestrator.hermesBridge.getHermesHome()} (${bridgeScan.items.length} discovered item(s))`,
        ].join('\n'),
      };
    }

    if (cmd === '/compat') {
      const engine = new ClaudeConfigCompatibilityEngine(this.orchestrator.workspaceDir);
      if (sub === 'diff') {
        return { handled: true, output: JSON.stringify(engine.diff(), null, 2) };
      }
      const res = engine.resolve();
      return {
        handled: true,
        output: JSON.stringify(
          { mode: res.mode, sources: res.sources, effective: res.effective, diagnostics: res.diagnostics },
          null,
          2,
        ),
      };
    }

    if (cmd === '/import') {
      if (sub === 'hermes') {
        const report = this.orchestrator.hermesBridge.importHermes({
          dryRun: !parts.includes('--apply'),
        });
        return { handled: true, output: JSON.stringify(report, null, 2) };
      }
      if (sub === 'claude') {
        const engine = new ClaudeConfigCompatibilityEngine(this.orchestrator.workspaceDir);
        const report = engine.import({ dryRun: !parts.includes('--apply'), project: true });
        return { handled: true, output: JSON.stringify(report, null, 2) };
      }
      return { handled: true, output: 'Usage: /import <claude|hermes> [--apply]' };
    }

    if (cmd === '/security' || cmd === '/redteam') {
      const cfg = this.orchestrator.configManager.get();
      const hooks = this.orchestrator.hooks.listHooks();
      const plugins = this.orchestrator.plugins.listPlugins();
      return {
        handled: true,
        output: [
          `# ShellGPT Security Posture`,
          `- **Permission Mode**: ${this.orchestrator.permissions.getMode()}`,
          `- **Network Policy**: ${cfg.general.networkPolicy} (allowlist=${cfg.general.allowedNetworkHosts.join(', ') || 'none'})`,
          `- **Trusted Hooks**: ${hooks.filter((h) => h.trusted).length}/${hooks.length}`,
          `- **Approved Plugins**: ${plugins.filter((p) => p.enabled).length}/${plugins.length}`,
          `- **Secrets Stored**: ${this.orchestrator.configManager.secrets.listSecretKeys().length} encrypted key(s)`,
        ].join('\n'),
      };
    }

    if (cmd === '/config') {
      return {
        handled: true,
        output: JSON.stringify(this.orchestrator.configManager.getEffectiveRedacted(), null, 2),
      };
    }

    if (cmd === '/remember') {
      const rest = parts.slice(1).join(' ').trim();
      if (!rest) {
        return { handled: true, output: 'Usage: /remember <key> <fact> OR /remember <fact>' };
      }
      const key =
        parts.length >= 3 && /^[a-zA-Z0-9._:-]+$/.test(parts[1])
          ? parts[1]
          : `mem_${rest.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32)}`;
      const content = parts.length >= 3 && key === parts[1] ? parts.slice(2).join(' ') : rest;
      this.orchestrator.memory.saveProjectMemory(key, content, ['remember']);
      return { handled: true, output: `Remembered project memory "${key}": ${content}` };
    }

    if (cmd === '/output-style') {
      const compatMode = this.orchestrator.configManager.get().compatibility.mode;
      const homeDir = path.dirname(this.orchestrator.configManager.getGlobalConfigDir());
      const customStyles = discoverOutputStyles(this.orchestrator.workspaceDir, homeDir, compatMode);
      const targetStyle = sub === 'use' ? arg2 : sub;
      if (targetStyle && targetStyle !== 'list') {
        const existsBuiltin = Boolean(BUILTIN_OUTPUT_STYLES[targetStyle.toLowerCase()]);
        const existsCustom = customStyles.some((s) => s.name.toLowerCase() === targetStyle.toLowerCase());
        if (!existsBuiltin && !existsCustom) {
          return { handled: true, output: `Output style "${targetStyle}" not found.` };
        }
        this.orchestrator.configManager.update((cfg) => {
          cfg.general.outputStyle = targetStyle.toLowerCase();
        });
        return { handled: true, output: `Active output style set to "${targetStyle.toLowerCase()}".` };
      }
      const active = this.orchestrator.configManager.get().general.outputStyle;
      const builtinLines = Object.entries(BUILTIN_OUTPUT_STYLES).map(
        ([name, meta]) => `- **${name}**${name === active ? ' (active)' : ''}: ${meta.description}`,
      );
      const customLines = customStyles.map(
        (s) => `- **${s.name}**${s.name === active ? ' (active)' : ''} [custom]: ${s.description}`,
      );
      return { handled: true, output: [...builtinLines, ...customLines].join('\n') };
    }

    if (cmd === '/memory') {
      if (sub === 'purge') {
        const purged = this.orchestrator.memory.purgeExpiredSessions(
          this.orchestrator.configManager.get().memory.retentionDays,
        );
        return { handled: true, output: `Purged ${purged} expired session(s).` };
      }
      if (sub === 'list') {
        const entries = this.orchestrator.memory.getProjectMemories();
        return {
          handled: true,
          output: entries.length > 0
            ? entries.map((m) => `- **${m.key}**: ${m.content} (${m.updatedAt})`).join('\n')
            : 'No persistent project memories saved.',
        };
      }
      if (sub === 'save' && arg2 && parts.length >= 4) {
        const content = parts.slice(3).join(' ');
        this.orchestrator.memory.saveProjectMemory(parts[2], content, ['manual']);
        return { handled: true, output: `Saved project memory "${parts[2]}".` };
      }
      if ((sub === 'delete' || sub === 'rm') && arg2) {
        const ok = this.orchestrator.memory.deleteProjectMemory(parts[2]);
        return {
          handled: true,
          output: ok ? `Deleted project memory "${parts[2]}".` : `Project memory "${parts[2]}" not found.`,
        };
      }
      const stats = this.orchestrator.memory.getMemoryStats();
      return {
        handled: true,
        output: JSON.stringify(
          { ...stats, projectMemoriesCount: this.orchestrator.memory.getProjectMemories().length },
          null,
          2,
        ),
      };
    }

    if (cmd === '/skills' || cmd === '/skill') {
      if (sub === 'pending') {
        const pending = this.orchestrator.skills.listPendingLearnedSkills();
        return {
          handled: true,
          output: pending.length > 0
            ? pending
                .map(
                  (p) =>
                    `- **${p.name}** [${p.status}, security=${p.securityReviewStatus}] (${p.filePath})`,
                )
                .join('\n')
            : 'No pending learned skills awaiting review.',
        };
      }
      if (sub === 'review' && arg2) {
        const notes = parts.slice(3).join(' ') || undefined;
        const rev = this.orchestrator.skills.reviewLearnedSkill(parts[2], notes);
        return {
          handled: true,
          output: rev
            ? `Reviewed learned skill "${rev.name}" (status=${rev.status}, security=${rev.securityReviewStatus}). Approve with \`/skills approve ${rev.name}\`.`
            : `Pending skill "${parts[2]}" not found.`,
        };
      }
      if (sub === 'edit' && arg2) {
        const instr = parts.slice(3).join(' ').trim();
        if (!instr) return { handled: true, output: 'Usage: /skills edit <name> <new-instructions>' };
        const edited = this.orchestrator.skills.editLearnedSkill(parts[2], { instructions: instr });
        return {
          handled: true,
          output: edited
            ? `Updated pending skill "${edited.name}" (reset to status=${edited.status}, review required).`
            : `Pending skill "${parts[2]}" not found.`,
        };
      }
      if (sub === 'reject' && arg2) {
        const reason = parts.slice(3).join(' ') || 'Rejected';
        const ok = this.orchestrator.skills.rejectLearnedSkill(parts[2], reason);
        return {
          handled: true,
          output: ok
            ? `Rejected and removed pending skill "${parts[2]}".`
            : `Pending skill "${parts[2]}" not found.`,
        };
      }
      if (sub === 'approve' && arg2) {
        const def = this.orchestrator.skills.approveLearnedSkill(parts[2]);
        return {
          handled: true,
          output: def ? `Approved and enabled learned skill "${def.name}".` : `Pending skill "${parts[2]}" not found.`,
        };
      }
      if (sub === 'disable' && arg2) {
        const ok = this.orchestrator.skills.disableLearnedSkill(parts[2]);
        return {
          handled: true,
          output: ok ? `Disabled skill "${parts[2]}".` : `Skill "${parts[2]}" not found.`,
        };
      }
      if (sub === 'delete' && arg2) {
        const ok = this.orchestrator.skills.deleteLearnedSkill(parts[2]);
        return {
          handled: true,
          output: ok ? `Deleted learned skill "${parts[2]}".` : `Learned skill "${parts[2]}" not found.`,
        };
      }
      if (sub === 'run' && arg2) {
        const rawArgs = parts.slice(3).join(' ');
        const loaded = this.orchestrator.skills.loadSkillContent(parts[2], rawArgs);
        return {
          handled: true,
          output: loaded
            ? `# Skill: ${loaded.skill.name}\n\n${loaded.renderedContent}`
            : `Skill "${parts[2]}" not found or disabled.`,
        };
      }
      if ((sub === 'create' || sub === 'learn') && arg2) {
        const rest = parts.slice(2).join(' ');
        const [namePart, ...bodyParts] = rest.split('|');
        const name = namePart.trim();
        const body = bodyParts.join('|').trim() || `Perform ${name} workflow carefully.`;
        if (sub === 'learn') {
          const prop = this.orchestrator.skills.proposeLearnedSkill({
            name,
            description: `Learned skill: ${name}`,
            instructions: body,
            sourceTask: 'tui-skill-learn',
          });
          return {
            handled: true,
            output: `Proposed reviewable skill "${prop.name}" at ${prop.pendingPath} (status=${prop.status}). Review with \`/skills review ${prop.name}\` or approve with \`/skills approve ${prop.name}\`.`,
          };
        }
        const created = this.orchestrator.skills.installLocalSkill({
          name,
          description: `Workspace skill: ${name}`,
          instructions: body,
        });
        return { handled: true, output: `Created workspace skill "${created.name}" at ${created.filePath}.` };
      }
      const skills = this.orchestrator.skills.listSkills();
      return {
        handled: true,
        output: `Loaded ${skills.length} skills:\n` +
          skills.map((s) => `- **${s.name}** (${s.namespace}): ${s.description}`).join('\n'),
      };
    }

    if (cmd === '/history') {
      const q = sub === 'search' ? parts.slice(2).join(' ') : parts.slice(1).join(' ');
      const items = q
        ? this.orchestrator.memory.searchHistory(q)
        : this.orchestrator.memory.getMessages(this.orchestrator.getActiveSession().id, 20);
      return {
        handled: true,
        output: items.length > 0
          ? items.map((m) => `- [${m.createdAt}] (${m.role}) ${m.content.replace(/\s+/g, ' ').slice(0, 140)}`).join('\n')
          : 'No matching prompt history found.',
      };
    }

    if (cmd === '/context') {
      const cfg = this.orchestrator.configManager.get();
      const env = this.orchestrator.contextEngine.buildEnvelope({
        sessionId: this.orchestrator.getActiveSession().id,
        objective: 'Inspect active context budget',
        maxContextTokens: cfg.memory.maxContextTokens,
      });
      return {
        handled: true,
        output: JSON.stringify({
          sessionId: env.sessionId,
          estimatedTokens: env.tokenBudget.estimatedTokens,
          maxTokens: env.tokenBudget.maxTokens,
          truncatedSections: env.tokenBudget.truncatedSections,
          relevantFiles: env.relevantFiles.map((f) => f.path),
          projectMemories: env.projectMemories.length,
          gitBranch: env.gitState.branch,
        }, null, 2),
      };
    }

    if (cmd === '/toolset') {
      if (!sub) {
        return {
          handled: true,
          output: `Active toolset: ${this.orchestrator.getActiveToolset()}\nAvailable: ${Object.values(BUILTIN_TOOLSETS).map((t) => `${t.name} (${t.tools.length} tools)`).join(', ')}`,
        };
      }
      if (!(sub in BUILTIN_TOOLSETS)) {
        return {
          handled: true,
          output: `Unknown toolset "${sub}". Choose: ${Object.keys(BUILTIN_TOOLSETS).join(', ')}`,
        };
      }
      this.orchestrator.setActiveToolset(sub as ToolsetProfileName);
      return { handled: true, output: `Active toolset set to "${sub}".` };
    }

    if (cmd === '/schedule') {
      if (sub === 'create' && arg2 && parts[3]) {
        const name = parts[2];
        const cron = parts[3];
        const promptText = parts.slice(4).join(' ') || 'Run scheduled workspace check';
        const created = this.orchestrator.schedules.createTask({ name, cron, prompt: promptText });
        return {
          handled: true,
          output: `Created disabled schedule ${created.id} (${created.name}, cron="${created.cron}"). Approve explicitly via \`/schedule approve ${created.id}\`.`,
        };
      }
      if (sub === 'approve' && arg2) {
        const ok = this.orchestrator.schedules.approveAndEnable(parts[2]);
        return { handled: true, output: ok ? `Approved and enabled schedule ${parts[2]}.` : `Schedule "${parts[2]}" not found.` };
      }
      if (sub === 'disable' && arg2) {
        const ok = this.orchestrator.schedules.disable(parts[2]);
        return { handled: true, output: ok ? `Disabled schedule ${parts[2]}.` : `Schedule "${parts[2]}" not found.` };
      }
      const list = this.orchestrator.schedules.listTasks();
      return {
        handled: true,
        output: list.length > 0
          ? list.map((s) => `- **${s.id}** (${s.name}): cron="${s.cron}", enabled=${s.enabled}, approved=${s.approved}`).join('\n')
          : 'No scheduled tasks configured (scheduler disabled by default until approved tasks exist).',
      };
    }

    if (cmd === '/team') {
      if (sub === 'status') {
        return { handled: true, output: JSON.stringify(this.orchestrator.getTeamStatus(), null, 2) };
      }
      if (sub === 'roles') {
        return { handled: true, output: JSON.stringify(this.orchestrator.listTeamRoles(), null, 2) };
      }
      if (sub === 'pause') {
        return { handled: true, output: JSON.stringify(this.orchestrator.pauseTeamDispatch(), null, 2) };
      }
      if (sub === 'resume') {
        return { handled: true, output: JSON.stringify(this.orchestrator.resumeTeamDispatch(), null, 2) };
      }
      if (sub === 'cancel') {
        const cancelled = this.orchestrator.cancelTeamRun();
        return {
          handled: true,
          output: cancelled ? 'Cancelled active autonomous team workflow.' : 'No active team workflow running.',
        };
      }
      if (sub === 'reprioritize' && arg2 && parts[3]) {
        const prio = Number(parts[3]);
        const ok = Number.isFinite(prio) && this.orchestrator.reprioritizeTeamTask(parts[2], prio);
        return {
          handled: true,
          output: ok
            ? `Updated priority of pending task ${parts[2]} to ${prio}.`
            : `Unable to reprioritize task ${parts[2]} (must be pending and priority numeric).`,
        };
      }
      if (sub === 'modify' && arg2 && parts[3]) {
        const nextObj = parts.slice(3).join(' ').trim();
        const ok = this.orchestrator.modifyTeamTask(parts[2], nextObj);
        return {
          handled: true,
          output: ok
            ? `Updated objective of pending task ${parts[2]}.`
            : `Unable to modify pending task ${parts[2]}.`,
        };
      }
      const modeCandidates: TeamExecutionMode[] = ['solo', 'pair', 'full', 'review', 'redteam', 'auto'];
      const hasExplicitMode = sub && modeCandidates.includes(sub as TeamExecutionMode);
      const teamMode = hasExplicitMode ? (sub as TeamExecutionMode) : 'auto';
      const objective = (hasExplicitMode ? parts.slice(2) : parts.slice(1)).join(' ').trim();
      if (!objective) {
        return {
          handled: true,
          output: 'Usage: /team [solo|pair|full|review|redteam|auto] <objective> | /team <status|roles|pause|resume|reprioritize|modify|cancel>',
        };
      }
      const teamRes = await this.orchestrator.runAutonomousTeam(objective, { teamMode });
      return {
        handled: true,
        output: JSON.stringify(teamRes, null, 2),
      };
    }

    if (cmd === '/hooks') {
      if (sub === 'trust' && arg2) {
        const ok = this.orchestrator.hooks.trustHook(parts[2]);
        const sha = ok ? this.orchestrator.hooks.getHookDigest(parts[2]) : undefined;
        if (ok && sha) {
          this.orchestrator.configManager.update((cfg) => {
            cfg.trustedHooks[parts[2]] = { sha256: sha, approvedAt: new Date().toISOString() };
          });
        }
        return { handled: true, output: ok ? `Trusted hook "${parts[2]}" (sha256=${sha?.slice(0, 12)}).` : `Hook "${parts[2]}" not found.` };
      }
      if (sub === 'untrust' && arg2) {
        this.orchestrator.hooks.untrustHook(parts[2]);
        this.orchestrator.configManager.update((cfg) => {
          delete cfg.trustedHooks[parts[2]];
        });
        return { handled: true, output: `Revoked trust for hook "${parts[2]}".` };
      }
      if (sub === 'enable' && arg2) {
        const ok = this.orchestrator.hooks.setHookEnabled(parts[2], true);
        return { handled: true, output: ok ? `Enabled hook "${parts[2]}".` : `Hook "${parts[2]}" not found.` };
      }
      if (sub === 'disable' && arg2) {
        const ok = this.orchestrator.hooks.setHookEnabled(parts[2], false);
        return { handled: true, output: ok ? `Disabled hook "${parts[2]}".` : `Hook "${parts[2]}" not found.` };
      }
      const hooks = this.orchestrator.hooks.listHooks();
      return {
        handled: true,
        output: hooks.length > 0
          ? hooks.map((h) => `- **${h.name}**: enabled=${h.enabled}, trusted=${h.trusted}, sha256=${h.sha256.slice(0, 12)}, events=[${h.events.join(', ')}]`).join('\n')
          : 'No lifecycle hooks registered.',
      };
    }

    if (cmd === '/plugins' || cmd === '/plugin') {
      if (sub === 'marketplace') {
        const compatMode = this.orchestrator.configManager.get().compatibility.mode;
        const homeDir = path.dirname(this.orchestrator.configManager.getGlobalConfigDir());
        const entries = discoverMarketplacePlugins(this.orchestrator.workspaceDir, homeDir, compatMode);
        return {
          handled: true,
          output: entries.length > 0
            ? entries.map((e) => `- **${e.name}**${e.version ? ` v${e.version}` : ''}${e.category ? ` [${e.category}]` : ''}: ${e.description || 'No description'} (${e.catalogSource})`).join('\n')
            : 'No marketplace plugins found.',
        };
      }
      if (sub === 'inspect' && arg2) {
        const p = this.orchestrator.plugins.inspectPlugin(parts[2]);
        return { handled: true, output: p ? JSON.stringify(p, null, 2) : `Plugin "${parts[2]}" not found.` };
      }
      if (sub === 'validate' && arg2) {
        return { handled: true, output: JSON.stringify(this.orchestrator.plugins.validatePlugin(parts[2]), null, 2) };
      }
      if (sub === 'approve' && arg2) {
        const res = this.orchestrator.plugins.approveAndEnablePlugin(parts[2]);
        if (res.ok) {
          this.orchestrator.plugins.ingestActivePlugins({
            skills: this.orchestrator.skills,
            hooks: this.orchestrator.hooks,
            mcp: this.orchestrator.mcp,
          });
        }
        return { handled: true, output: res.ok ? `Approved & enabled plugin "${parts[2]}".` : `Failed: ${res.reason}` };
      }
      if (sub === 'enable' && arg2) {
        const ok = this.orchestrator.plugins.setPluginEnabled(parts[2], true);
        return { handled: true, output: ok ? `Enabled plugin "${parts[2]}".` : `Cannot enable plugin "${parts[2]}" (inspect/validate first).` };
      }
      if (sub === 'disable' && arg2) {
        const ok = this.orchestrator.plugins.setPluginEnabled(parts[2], false);
        return { handled: true, output: ok ? `Disabled plugin "${parts[2]}".` : `Plugin "${parts[2]}" not found.` };
      }
      if (sub === 'uninstall' && arg2) {
        const ok = this.orchestrator.plugins.uninstallPlugin(parts[2]);
        return { handled: true, output: ok ? `Uninstalled plugin "${parts[2]}".` : `Plugin "${parts[2]}" not found.` };
      }
      const plugins = this.orchestrator.plugins.listPlugins();
      return {
        handled: true,
        output: plugins.length > 0
          ? plugins.map((p) => `- **${p.name}** (${p.id}): state=${p.state}, enabled=${p.enabled}, approved=${Boolean(p.approvedSha256)}, skills=${p.skillsCount}`).join('\n')
          : 'No plugins installed.',
      };
    }

    if (cmd === '/verify') {
      const testCmd = parts.slice(1).join(' ') || undefined;
      const res = await this.orchestrator.toolkit.runVerificationPipeline({
        sessionId: this.orchestrator.getActiveSession().id,
        testCommand: testCmd,
      });
      return { handled: true, output: JSON.stringify(res, null, 2) };
    }

    if (cmd === '/compact') {
      const session = this.orchestrator.getActiveSession();
      const res = this.orchestrator.memory.compactSessionContext(session.id, 100, 2);
      return {
        handled: true,
        output: `Context compaction complete: compacted=${res.compacted} (${res.tokensBefore} -> ${res.tokensAfter} tokens).`,
      };
    }

    if (cmd === '/checkpoint') {
      const session = this.orchestrator.getActiveSession();
      const files = this.orchestrator.toolkit.gitStatus().modified;
      const cp = this.orchestrator.memory.createCheckpoint(
        session.id,
        parts.slice(1).join(' ') || 'Manual checkpoint',
        files,
      );
      return {
        handled: true,
        output: `Created checkpoint ${cp.id} (${Object.keys(cp.filesSnapshot).length} files snapshotted).`,
      };
    }

    if (cmd === '/undo' || cmd === '/rewind' || cmd === '/rollback') {
      const session = this.orchestrator.getActiveSession();
      const cps = this.orchestrator.memory.listCheckpoints(session.id);
      const targetId = parts[1] || cps[0]?.id;
      if (!targetId) {
        return { handled: true, output: 'No checkpoints found for active session.' };
      }
      const restored = this.orchestrator.memory.restoreCheckpoint(targetId);
      return {
        handled: true,
        output: `Restored checkpoint ${targetId}: ${restored.restoredFiles.length} file(s) restored, ${restored.deletedFiles.length} file(s) removed.`,
      };
    }

    if (cmd === '/diff') {
      const diff = this.orchestrator.toolkit.gitDiff(parts[1]);
      return {
        handled: true,
        output: diff ? `\`\`\`diff\n${diff}\n\`\`\`` : '(no workspace git diff)',
      };
    }

    if (cmd === '/review') {
      const status = this.orchestrator.toolkit.gitStatus();
      const mergeCheck = this.orchestrator.toolkit.gitValidateMerge();
      const diffText = this.orchestrator.toolkit.gitDiff(parts[1]);
      const changedFiles = Array.from(new Set([...status.modified, ...status.staged, ...status.untracked]));
      return {
        handled: true,
        output: [
          `# Workspace Code Review`,
          `- **Branch**: \`${status.branch}\` (${status.headCommit || 'HEAD'})`,
          `- **Changed Files**: ${changedFiles.join(', ') || 'none'}`,
          `- **Diff Size**: ${diffText.length} bytes`,
          `- **Merge Conflicts**: ${mergeCheck.hasConflictMarkers ? mergeCheck.diagnostic : 'none'}`,
        ].join('\n'),
      };
    }

    if (cmd === '/secret') {
      const keys = this.orchestrator.configManager.secrets.listSecretKeys();
      return {
        handled: true,
        output: keys.length > 0 ? `Stored secret keys (values omitted):\n${keys.map((k) => `- ${k}`).join('\n')}` : 'No stored secrets.',
      };
    }

    if (cmd === '/upstream') {
      try {
        const lock = new URL('../../../docs/upstream/commits.lock.json', import.meta.url);
        const parsed = JSON.parse(fs.readFileSync(lock, 'utf8')) as {
          repositories?: Record<string, { commitSha?: string; license?: string }>;
        };
        const entries = Object.entries(parsed.repositories || {});
        return {
          handled: true,
          output: entries.map(([name, m]) => `- **${name}**: sha=\`${m.commitSha?.slice(0, 12)}\`, license=${m.license}`).join('\n'),
        };
      } catch {
        return { handled: true, output: 'Upstream provenance lock not found.' };
      }
    }

    if (cmd === '/logs') {
      const filter = sub && sub !== 'all' ? sub : undefined;
      const entries = this.orchestrator.telemetry.getRecentLogs(50, filter);
      return {
        handled: true,
        output:
          entries.length > 0
            ? entries.map((l) => `[${l.timestamp}] [${l.level}] [${l.component}] ${l.message}`).join('\n')
            : `No telemetry logs found${filter ? ` for component "${filter}"` : ''}.`,
      };
    }

    if (cmd === '/diagnostics') {
      if (!sub || sub === 'export') {
        const exp = await this.orchestrator.exportRedactedDiagnostics(arg2);
        return {
          handled: true,
          output: `Exported redacted diagnostics bundle to ${exp.outPath} (excluded sensitive patterns: ${exp.excludedSensitiveArtifacts.join(', ')}).`,
        };
      }
      return { handled: true, output: 'Usage: /diagnostics export [outPath]' };
    }

    if (cmd === '/benchmark') {
      const cat = (sub || 'all') as BenchmarkCategory;
      const report = await runBenchmarks({ category: ['all', 'startup', 'routing', 'tools'].includes(cat) ? cat : 'all' });
      return {
        handled: true,
        output: report.metrics
          .map((m) => `- **${m.name}** (${m.category}): avg=${m.avgMs}ms, min=${m.minMs}ms, max=${m.maxMs}ms`)
          .join('\n'),
      };
    }

    if (cmd === '/dashboard' || cmd === '/usage' || cmd === '/budget') {
      if (cmd === '/budget' && sub === 'set' && parts[2] && parts[3]) {
        return this.handleSlashCommand(`/profile budget ${parts[2]} ${parts[3]}`);
      }
      const summary = this.orchestrator.telemetry.getDashboardSummary();
      const cfg = this.orchestrator.configManager.get();
      const budgets = Object.values(cfg.credentialProfiles).map((c) => ({
        id: c.id,
        providerId: c.providerId,
        revoked: c.revoked,
        spentUsd: c.spentUsd,
        budgetLimitUsd: c.budgetLimitUsd,
      }));
      return {
        handled: true,
        output: JSON.stringify({ ...summary, credentialBudgets: budgets }, null, 2),
      };
    }

    if (cmd === '/layout') {
      if (!sub) {
        return {
          handled: true,
          output: `Current layout: "${this.layoutMode}". Options: minimal | balanced | dashboard`,
        };
      }
      const parsed = LayoutModeSchema.safeParse(sub);
      if (!parsed.success) {
        return {
          handled: true,
          output: `Invalid layout "${sub}". Choose: minimal | balanced | dashboard`,
        };
      }
      this.setLayoutMode(parsed.data);
      return {
        handled: true,
        output: `Switched layout to "${parsed.data}" without altering conversation history.\n${await this.renderDashboardFrame()}`,
      };
    }

    if (cmd === '/logo') {
      if (!sub) {
        return {
          handled: true,
          output: `ASCII logo is currently ${this.logoEnabled ? 'ON' : 'OFF'}. Use \`/logo on\` or \`/logo off\`.`,
        };
      }
      if (sub === 'on' || sub === 'off') {
        this.setLogoEnabled(sub === 'on');
        return { handled: true, output: `ASCII logo turned ${sub.toUpperCase()}.` };
      }
      return { handled: true, output: 'Usage: /logo on | off' };
    }

    if (cmd === '/theme') {
      const cap = detectColorCapability();
      const customThemesMap = this.loadCustomThemesMap();
      const customList = Object.values(customThemesMap);
      if (!sub) {
        return {
          handled: true,
          output: `Current theme: "${this.theme.displayName}" (${this.theme.name}) | capability=${cap} | layout=${this.layoutMode} | logo=${this.logoEnabled ? 'on' : 'off'}. Use \`/theme list\`, \`/theme preview <id>\`, \`/theme use <id>\`, \`/theme import <file>\`, or \`/theme export <id> [file]\`.`,
        };
      }
      if (sub === 'list') {
        const all = listAvailableThemes(customList);
        return {
          handled: true,
          output: [
            `# ShellGPT Terminal Themes (${all.length} available, color=${cap})`,
            ...all.map(
              (th) =>
                `- **${th.id}** (${th.displayName})${th.isDefault ? ' [default]' : ''}${th.id === this.theme.name ? ' [active]' : ''} — ${th.description}`,
            ),
          ].join('\n'),
        };
      }
      if (sub === 'preview') {
        const target = parts[2] || this.theme.name;
        const def = resolveThemeDefinition(target, customThemesMap);
        return { handled: true, output: renderThemePreview(def, cap) };
      }
      if (sub === 'import' && arg2) {
        const src = path.resolve(this.orchestrator.workspaceDir, parts[2]);
        if (!this.orchestrator.permissions.canReadPath(src) || !fs.existsSync(src)) {
          return {
            handled: true,
            output: `Cannot read theme file "${parts[2]}" within workspace.`,
          };
        }
        try {
          const raw = this.orchestrator.permissions.safeReadFileSync(src, 256 * 1024).toString('utf8');
          const parsed = CustomThemeFileSchema.parse(JSON.parse(raw));
          const themesDir = path.join(this.orchestrator.configManager.getGlobalConfigDir(), 'themes');
          fs.mkdirSync(themesDir, { recursive: true, mode: 0o700 });
          const dest = path.join(themesDir, `${parsed.id}.json`);
          if (fs.existsSync(dest) && fs.lstatSync(dest).isSymbolicLink()) {
            throw new Error('Refusing symlinked theme destination.');
          }
          const fd = fs.openSync(
            dest,
            fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | (fs.constants.O_NOFOLLOW ?? 0),
            0o600,
          );
          try {
            fs.writeFileSync(fd, JSON.stringify(parsed, null, 2), 'utf8');
          } finally {
            fs.closeSync(fd);
          }
          this.theme = compileThemePalette(parsed, cap, parsed.id);
          this.orchestrator.configManager.update((cfg) => {
            cfg.general.theme = parsed.id;
          });
          return {
            handled: true,
            output: `Imported and activated theme "${parsed.displayName}" (${parsed.id}).`,
          };
        } catch (err) {
          return {
            handled: true,
            output: `Failed to import theme: ${(err as Error).message}`,
          };
        }
      }
      if (sub === 'export') {
        const targetName = parts[2] || this.theme.name;
        const def = resolveThemeDefinition(targetName, customThemesMap);
        const outRel = parts[3] || `${def.id}.theme.json`;
        const absOut = path.resolve(this.orchestrator.workspaceDir, outRel);
        if (!this.orchestrator.permissions.isPathWithinWorkspace(absOut) || this.orchestrator.permissions.isPathProtected(absOut)) {
          return {
            handled: true,
            output: `Refusing theme export outside workspace or to protected path "${outRel}".`,
          };
        }
        this.orchestrator.permissions.safeWriteFileSync(absOut, JSON.stringify(def, null, 2) + '\n');
        return {
          handled: true,
          output: `Exported theme "${def.displayName}" (${def.id}) to ${path.relative(this.orchestrator.workspaceDir, absOut)}.`,
        };
      }
      const targetName = sub === 'use' && arg2 ? parts[2] : parts[1];
      const normalized = targetName.toLowerCase();
      const existsInCatalog =
        normalized in THEME_CATALOG ||
        normalized === 'dark' ||
        normalized === 'light' ||
        normalized === 'custom' ||
        normalized === 'accessible' ||
        normalized in customThemesMap;
      if (!existsInCatalog) {
        return {
          handled: true,
          output: `Unknown theme "${targetName}". Run \`/theme list\` to inspect built-in and imported themes.`,
        };
      }
      this.theme = this.resolveTheme(normalized);
      this.orchestrator.configManager.update((cfg) => {
        cfg.general.theme = normalized;
      });
      return {
        handled: true,
        output: `Switched TUI theme to "${this.theme.displayName}" (${this.theme.name}, color=${this.theme.capability}).`,
      };
    }

    // Custom Markdown slash commands from .shellgpt/commands/*.md or .claude/commands/*.md
    const compatMode = this.orchestrator.configManager.get().compatibility.mode;
    const homeDir = path.dirname(this.orchestrator.configManager.getGlobalConfigDir());
    const customCmdName = cmd.slice(1);
    const customCmd = discoverCustomCommands(
      this.orchestrator.workspaceDir,
      homeDir,
      compatMode,
    ).find((c) => c.name.toLowerCase() === customCmdName);
    if (customCmd) {
      const expanded = expandCustomCommandPrompt(customCmd, parts.slice(1).join(' '));
      const res = await this.orchestrator.processUserRequest({
        prompt: expanded,
        overrideModel: customCmd.model,
      });
      return { handled: true, output: res.responseText };
    }

    const stylesCount = discoverOutputStyles(this.orchestrator.workspaceDir, homeDir, compatMode).length;
    const customAgentsCount = discoverCustomAgents(this.orchestrator.workspaceDir, homeDir, compatMode).length;
    return {
      handled: true,
      output: `Unknown slash command "${cmd}". Type /help for available commands (custom agents=${customAgentsCount}, styles=${stylesCount}).`,
    };
  }

  private async expandFileReferences(prompt: string): Promise<string> {
    const refs = Array.from(prompt.matchAll(/(?:^|\s)@([A-Za-z0-9_./-]+)/g))
      .map((m) => m[1])
      .slice(0, 5);
    if (refs.length === 0) return prompt;
    const blocks: string[] = [];
    for (const ref of refs) {
      try {
        const read = await this.orchestrator.toolkit.readFile(ref, {
          startLine: 1,
          endLine: 200,
          actor: 'tui-reference',
        });
        blocks.push(`[Referenced File: ${read.path}]\n${read.content}`);
      } catch {
        // Ignore non-existent or protected @references
      }
    }
    return blocks.length > 0 ? `${prompt}\n\n${blocks.join('\n\n')}` : prompt;
  }

  /**
   * Launches the interactive Terminal UI loop with multiline input, @file references,
   * interactive ask prompts, streaming deltas, and Ctrl+C active-task cancellation.
   */
  public async startInteractiveLoop(): Promise<void> {
    console.log(await this.renderDashboardFrame());
    console.log(
      `${this.theme.muted}Type a prompt (end line with \\ or use <<<...>>> for multiline, @path for files, /help for commands, Ctrl+C to cancel).${this.theme.reset}`,
    );

    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      prompt: `${this.getActiveTheme().accent}shellgpt>${this.getActiveTheme().reset} `,
      completer: (line: string) => this.getCompletions(line),
    });

    const onResize = () => {
      if (process.stdout.isTTY) {
        rl.prompt(true);
      }
    };
    process.stdout.on('resize', onResize);

    if (process.stdin.isTTY) {
      this.orchestrator.permissions.setApprovalCallback(async (req) => {
        const answer = await new Promise<string>((resolve) => {
          rl.question(
            `\n${this.theme.warning}[Permission ${req.riskLevel}] Allow ${req.category} on "${req.target}"? (y/N): ${this.theme.reset}`,
            resolve,
          );
        });
        return { approved: /^y(?:es)?$/i.test(answer.trim()) };
      });
    }

    let pendingExit = false;
    rl.on('SIGINT', () => {
      if (this.activeTurnAbort) {
        this.activeTurnAbort.abort(new Error('Cancelled by user (SIGINT)'));
        console.log(`\n${this.theme.warning}Cancellation requested...${this.theme.reset}`);
        return;
      }
      if (!pendingExit) {
        pendingExit = true;
        console.log(`\n${this.theme.muted}Press Ctrl+C again or type /exit to quit.${this.theme.reset}`);
        rl.prompt();
        return;
      }
      rl.close();
    });

    const multilineBuffer: string[] = [];
    let inFence = false;

    rl.prompt();

    try {
      for await (const rawLine of rl) {
        pendingExit = false;
        const line = rawLine;

        if (!inFence && line.trim() === '<<<') {
          inFence = true;
          rl.setPrompt(`${this.theme.muted}...>${this.theme.reset} `);
          rl.prompt();
          continue;
        }
        if (inFence) {
          if (line.trim() === '>>>') {
            inFence = false;
            rl.setPrompt(`${this.theme.accent}shellgpt>${this.theme.reset} `);
          } else {
            multilineBuffer.push(line);
            rl.prompt();
            continue;
          }
        } else if (line.endsWith('\\')) {
          multilineBuffer.push(line.slice(0, -1));
          rl.setPrompt(`${this.theme.muted}...>${this.theme.reset} `);
          rl.prompt();
          continue;
        } else {
          multilineBuffer.push(line);
          rl.setPrompt(`${this.theme.accent}shellgpt>${this.theme.reset} `);
        }

        const trimmed = multilineBuffer.splice(0, multilineBuffer.length).join('\n').trim();
        if (!trimmed) {
          rl.prompt();
          continue;
        }

        if (trimmed.startsWith('/')) {
          const res = await this.handleSlashCommand(trimmed);
          console.log(renderTerminalMarkdown(res.output, this.theme));
          if (res.shouldExit) {
            rl.close();
            break;
          }
          rl.prompt();
          continue;
        }

        const expandedPrompt = await this.expandFileReferences(trimmed);
        this.activeTurnAbort = new AbortController();
        const activeRoute = await this.orchestrator.resolveRoute();
        if (activeRoute.primaryBrain === 'codex') this.agentStates.codex = 'running';
        else if (activeRoute.primaryBrain === 'hermes') this.agentStates.hermes = 'running';
        else this.agentStates.antigravity = 'running';

        let streamed = false;
        const onLiveAgentEvent = (ev: { type?: string; agentId?: string; subagentId?: string; toolName?: string }) => {
          if (ev.type === 'agent.tool.started' && ev.toolName) {
            process.stdout.write(`\n${this.theme.muted}  [tool] Running ${ev.toolName}...${this.theme.reset}\n`);
          } else if (ev.type === 'agent.subagent.dispatched' && ev.subagentId) {
            process.stdout.write(`\n${this.theme.accent}  [delegate] Dispatched subtask to ${ev.subagentId}${this.theme.reset}\n`);
          } else if (ev.type === 'agent.subagent.completed' && ev.subagentId) {
            process.stdout.write(`${this.theme.success}  [delegate] Subagent ${ev.subagentId} completed${this.theme.reset}\n`);
          }
        };
        this.orchestrator.on('agent.event', onLiveAgentEvent);
        try {
          const turnRes = await this.orchestrator.processUserRequest({
            prompt: expandedPrompt,
            signal: this.activeTurnAbort.signal,
            onStage: (stage, detail) => {
              console.log(`${this.theme.muted}  [${stage}] ${detail}${this.theme.reset}`);
            },
            onStreamChunk: (chunk) => {
              if (!streamed) {
                streamed = true;
                process.stdout.write('\n');
              }
              process.stdout.write(chunk);
            },
          });
          if (streamed) {
            process.stdout.write('\n\n');
          } else {
            console.log('\n' + renderTerminalMarkdown(turnRes.responseText, this.theme) + '\n');
          }
        } finally {
          this.orchestrator.off('agent.event', onLiveAgentEvent);
          this.activeTurnAbort = undefined;
          this.agentStates.antigravity = 'idle';
          this.agentStates.codex = 'idle';
          this.agentStates.hermes = 'idle';
        }
        rl.prompt();
      }
    } finally {
      process.stdout.off('resize', onResize);
      this.orchestrator.permissions.setApprovalCallback(undefined);
      await this.orchestrator.shutdown();
    }
  }
}
