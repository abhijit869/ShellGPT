import * as fs from 'node:fs';
import * as readline from 'node:readline';
import * as path from 'node:path';
import {
  ShellGPTOrchestrator,
  type RouteDecision,
} from '@shellgpt/core';
import type { ExecutionMode, PermissionMode } from '@shellgpt/config';
import { BUILTIN_WORKER_ROLES, type WorkerRoleName } from '@shellgpt/agents';
import { estimateTokens } from '@shellgpt/memory';
import { ClaudeConfigCompatibilityEngine } from '../../../packages/claude-compat/src/index.ts';

export const SHELLGPT_ASCII_BANNER = [
  '  ____  _          _ _  ____ ____ _____ ',
  ' / ___|| |__   ___| | |/ ___|  _ \\_   _|',
  ' \\___ \\|  _ \\ / _ \\ | | |  _| |_) || |  ',
  '  ___) | | | |  __/ | | |_| |  __/ | |  ',
  ' |____/|_| |_|\\___|_|_|\\____|_|    |_|  ',
].join('\n');

export interface ThemePalette {
  name: 'dark' | 'light' | 'custom' | 'accessible';
  border: string;
  headerBg: string;
  accent: string;
  muted: string;
  success: string;
  warning: string;
  error: string;
  code: string;
  path: string;
  reset: string;
}

export const THEMES: Record<'dark' | 'light' | 'custom' | 'accessible', ThemePalette> = {
  dark: {
    name: 'dark',
    border: '\x1b[38;5;240m',
    headerBg: '\x1b[1;36m',
    accent: '\x1b[38;5;75m',
    muted: '\x1b[38;5;245m',
    success: '\x1b[38;5;82m',
    warning: '\x1b[38;5;214m',
    error: '\x1b[38;5;196m',
    code: '\x1b[38;5;222m',
    path: '\x1b[4;38;5;117m',
    reset: '\x1b[0m',
  },
  light: {
    name: 'light',
    border: '\x1b[38;5;250m',
    headerBg: '\x1b[1;34m',
    accent: '\x1b[38;5;25m',
    muted: '\x1b[38;5;242m',
    success: '\x1b[38;5;28m',
    warning: '\x1b[38;5;166m',
    error: '\x1b[38;5;160m',
    code: '\x1b[38;5;130m',
    path: '\x1b[4;38;5;24m',
    reset: '\x1b[0m',
  },
  custom: {
    name: 'custom',
    border: '\x1b[38;5;99m',
    headerBg: '\x1b[1;35m',
    accent: '\x1b[38;5;141m',
    muted: '\x1b[38;5;246m',
    success: '\x1b[38;5;48m',
    warning: '\x1b[38;5;220m',
    error: '\x1b[38;5;203m',
    code: '\x1b[38;5;183m',
    path: '\x1b[4;38;5;147m',
    reset: '\x1b[0m',
  },
  accessible: {
    name: 'accessible',
    border: '',
    headerBg: '',
    accent: '',
    muted: '',
    success: '',
    warning: '',
    error: '',
    code: '',
    path: '',
    reset: '',
  },
};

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
  '/delegate',
  '/workers',
  '/tasks',
  '/model',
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
  '/skills',
  '/hooks',
  '/plugins',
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
  '/compact',
  '/clear',
  '/status',
  '/doctor',
  '/checkpoint',
  '/undo',
  '/rewind',
  '/rollback',
  '/verify',
  '/usage',
  '/budget',
  '/dashboard',
  '/theme',
  '/help',
  '/exit',
  '/quit',
];

/**
 * Formats markdown, code blocks, and file paths for rich terminal display.
 */
export function renderTerminalMarkdown(text: string, theme: ThemePalette): string {
  const lines = text.split(/\r?\n/);
  let inCodeBlock = false;
  const rendered: string[] = [];

  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      inCodeBlock = !inCodeBlock;
      rendered.push(`${theme.border}${line}${theme.reset}`);
      continue;
    }
    if (inCodeBlock) {
      rendered.push(`  ${theme.code}${line}${theme.reset}`);
      continue;
    }
    if (/^#{1,3}\s+/.test(line)) {
      rendered.push(`${theme.headerBg}${line}${theme.reset}`);
      continue;
    }
    // Highlight file paths
    const withPaths = line.replace(
      /\b((?:\.\/|\/)?[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)+\.(?:ts|js|py|json|yaml|md|sh))\b/g,
      `${theme.path}$1${theme.reset}`,
    );
    rendered.push(withPaths);
  }

  return rendered.join('\n');
}

export class ShellGPTTerminalUI {
  private readonly orchestrator: ShellGPTOrchestrator;
  private theme: ThemePalette;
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

  private resolveTheme(themeName: string): ThemePalette {
    if (process.env.NO_COLOR) return THEMES.accessible;
    if (themeName === 'dark' || themeName === 'light' || themeName === 'custom' || themeName === 'accessible') {
      return THEMES[themeName];
    }
    const customThemePath = path.join(this.orchestrator.configManager.getGlobalConfigDir(), 'themes', `${themeName}.json`);
    try {
      if (fs.existsSync(customThemePath) && !fs.lstatSync(customThemePath).isSymbolicLink()) {
        const parsed = JSON.parse(fs.readFileSync(customThemePath, 'utf8')) as Partial<ThemePalette>;
        return {
          ...THEMES.custom,
          ...parsed,
          name: 'custom',
        };
      }
    } catch {
      // Fallback safely to dark theme on malformed custom theme JSON
    }
    return THEMES.dark;
  }

  private getKeybindingHint(): string {
    const kbPath = path.join(this.orchestrator.configManager.getGlobalConfigDir(), 'keybindings.json');
    try {
      if (fs.existsSync(kbPath) && !fs.lstatSync(kbPath).isSymbolicLink()) {
        const kb = JSON.parse(fs.readFileSync(kbPath, 'utf8')) as Record<string, unknown>;
        const cancelKey = typeof kb.cancel === 'string' ? kb.cancel : 'Ctrl+C';
        return `Shortcuts: /help | /brain | /profile | /diff | /mode | ${cancelKey} cancel | /exit`;
      }
    } catch {
      // Ignore invalid custom keybindings.json
    }
    return 'Shortcuts: /help | /agent <name> | /profile | /diff | /mcp doctor | /mode <mode> | Ctrl+C cancel | /exit';
  }

  constructor(orchestrator: ShellGPTOrchestrator) {
    this.orchestrator = orchestrator;
    const cfgTheme = orchestrator.configManager.get().general.theme;
    this.theme = this.resolveTheme(cfgTheme);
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

    const t = this.theme;
    const width = Math.max(76, Math.min(110, process.stdout.columns || 90));
    const hr = `${t.border}${'─'.repeat(width)}${t.reset}`;

    const costDisplay =
      dash.measuredCostUsd > 0
        ? `$${dash.measuredCostUsd.toFixed(4)} (measured)`
        : dash.estimatedCostUsd > 0
          ? `~$${dash.estimatedCostUsd.toFixed(4)} (estimated)`
          : 'unavailable';

    const header = [
      hr,
      `${t.accent}${SHELLGPT_ASCII_BANNER}${t.reset}`,
      `${t.headerBg} SHELLGPT — Autonomous AI Coding Environment (v1.0.0) ${t.reset}`,
      ` Workspace: ${t.path}${path.basename(this.orchestrator.workspaceDir) || this.orchestrator.workspaceDir}${t.reset} ${t.muted}|${t.reset} Brain: ${t.accent}${activeRoute.primaryBrain}${t.reset} (${activeRoute.mode}) ${t.muted}|${t.reset} Subagent: ${t.accent}${activeRoute.supportingAgents.join(', ') || 'none'}${t.reset}`,
      ` Provider : ${t.accent}${cfg.routing.enableAutomaticFallback ? 'Auto fallback' : 'Pinned'}${t.reset} (Model: ${t.accent}${activeRoute.activeModel}${t.reset}) ${t.muted}|${t.reset} MCP: ${connectedMcp} connected${anyMcpFailed ? ' (errors)' : ''}`,
      hr,
    ].join('\n');

    const agentPanel = [
      `${t.headerBg} [AGENT & RUNTIME PANEL] ${t.reset}`,
      `  • Antigravity : ${this.formatState(this.agentStates.antigravity)}`,
      `  • OpenAI Codex: ${this.formatState(this.agentStates.codex)}`,
      `  • Hermes Agent: ${this.formatState(this.agentStates.hermes)}`,
      `  • Custom API  : ${this.formatState(this.agentStates.customApi)}`,
      `  • MCP Servers : ${this.formatState(this.agentStates.mcpServers)} (${mcpStatuses.filter((s) => s.enabled).length} configured)`,
      `  • Active Tasks: ${dash.activeTasks} running / ${dash.totalTasks} total`,
      hr,
    ].join('\n');

    const footer = [
      ` Mode: ${t.accent}${cfg.general.executionMode}${t.reset} ${t.muted}|${t.reset} Permissions: ${t.warning}${this.orchestrator.permissions.getMode()}${t.reset} ${t.muted}|${t.reset} Context: ${contextTokens}/${cfg.memory.maxContextTokens} tok ${t.muted}|${t.reset} Cost: ${costDisplay}`,
      ` ${t.muted}${this.getKeybindingHint()}${t.reset}`,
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
          `- **/profile [list | add | use | budget | revoke | unrevoke]** — Manage multi-key credential profiles`,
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
          `- **/config | /memory | /status | /doctor | /clear | /compact** — Configuration, SQLite memory, health diagnostics`,
          `- **/checkpoint [label] | /undo | /rewind | /rollback [checkpoint-id]** — Create or restore file checkpoints`,
          `- **/verify [command]** — Run verification pipeline`,
          `- **/dashboard | /usage | /budget** — Show observability, token usage, and credential budgets`,
          `- **/theme <dark|light|custom|accessible>** — Switch TUI theme (NO_COLOR uses accessible)`,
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
            ``,
            exp.providerExplanation.summary,
          ].join('\n'),
        };
      }
      const route = await this.orchestrator.resolveRoute();
      return { handled: true, output: JSON.stringify(route, null, 2) };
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
      if (sub) {
        const sess = this.orchestrator.memory.getSession(parts[1]);
        if (!sess) return { handled: true, output: `Session "${parts[1]}" not found.` };
        this.orchestrator.setActiveSession(sess);
        return { handled: true, output: `Resumed session ${sess.id} ("${sess.title}").` };
      }
      const sessions = this.orchestrator.memory.listSessions();
      return {
        handled: true,
        output: sessions.map((s) => `- **${s.id}** | ${s.title} (${s.updatedAt})`).join('\n') || 'No sessions found.',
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
      return {
        handled: true,
        output: caps
          .map(
            (c) =>
              `- **${c.name}** (\`${c.id}\`): installed=${c.installed}, authenticated=${c.authenticated}, healthy=${c.healthy}\n  Runtime: ${c.runtime}\n  Diagnostic: ${c.diagnostic}`,
          )
          .join('\n'),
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
          return { handled: true, output: 'Usage: /profile add <id> <providerId> <secretRef> [priority] [budgetUsd]' };
        }
        const priority = parts[5] ? Number(parts[5]) : 100;
        const budgetLimitUsd = parts[6] ? Number(parts[6]) : undefined;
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
          allowFailover: parts.includes('--failover'),
        });
        return { handled: true, output: `Added credential profile "${id}" for provider "${providerId}" (secretRef=${secretRef}).` };
      }
      if (sub === 'use' && parts[2]) {
        const profile = cfg.credentialProfiles[parts[2]];
        if (!profile) return { handled: true, output: `Credential profile "${parts[2]}" not found.` };
        if (profile.revoked) return { handled: true, output: `Credential profile "${parts[2]}" is revoked.` };
        this.orchestrator.configManager.update((c) => {
          if (c.providers[profile.providerId]) {
            c.providers[profile.providerId].activeCredentialProfileId = profile.id;
          }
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
      return { handled: true, output: 'Usage: /profile <list|add|use|budget|revoke|unrevoke>' };
    }

    if (cmd === '/model') {
      if (sub) {
        this.orchestrator.configManager.update((cfg) => {
          cfg.routing.activeModel = parts[1];
        });
        return {
          handled: true,
          output: `Active model set to "${parts[1]}".`,
        };
      }
      const route = await this.orchestrator.resolveRoute();
      return {
        handled: true,
        output: `Active model: ${route.activeModel} (Primary brain: ${route.primaryBrain})`,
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

    if (cmd === '/memory') {
      if (sub === 'purge') {
        const purged = this.orchestrator.memory.purgeExpiredSessions(
          this.orchestrator.configManager.get().memory.retentionDays,
        );
        return { handled: true, output: `Purged ${purged} expired session(s).` };
      }
      const stats = this.orchestrator.memory.getMemoryStats();
      return { handled: true, output: JSON.stringify(stats, null, 2) };
    }

    if (cmd === '/skills') {
      const skills = this.orchestrator.skills.listSkills();
      return {
        handled: true,
        output: `Loaded ${skills.length} skills:\n` +
          skills.map((s) => `- **${s.name}** (${s.namespace}): ${s.description}`).join('\n'),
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

    if (cmd === '/theme') {
      if (!sub) {
        return {
          handled: true,
          output: `Current theme: "${this.theme.name}" (NO_COLOR=${Boolean(process.env.NO_COLOR)}). Options: dark, light, custom, accessible (or custom file in ~/.shellgpt/themes/<name>.json).`,
        };
      }
      if (sub === 'dark' || sub === 'light' || sub === 'custom' || sub === 'accessible') {
        this.theme = this.resolveTheme(sub);
        this.orchestrator.configManager.update((cfg) => {
          cfg.general.theme = sub;
        });
        return { handled: true, output: `Switched TUI theme to "${sub}".` };
      }
      const loadedCustom = this.resolveTheme(sub);
      if (loadedCustom !== THEMES.dark || fs.existsSync(path.join(this.orchestrator.configManager.getGlobalConfigDir(), 'themes', `${sub}.json`))) {
        this.theme = loadedCustom;
        return { handled: true, output: `Loaded custom TUI theme "${sub}" from ~/.shellgpt/themes/${sub}.json.` };
      }
      return { handled: true, output: `Unknown theme "${sub}". Options: dark, light, custom, accessible.` };
    }

    return {
      handled: true,
      output: `Unknown slash command "${cmd}". Type /help for available commands.`,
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
      prompt: `${this.theme.accent}shellgpt>${this.theme.reset} `,
      completer: (line: string) => {
        const hits = SLASH_COMMANDS.filter((c) => c.startsWith(line));
        return [hits.length ? hits : SLASH_COMMANDS, line];
      },
    });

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
          this.activeTurnAbort = undefined;
          this.agentStates.antigravity = 'idle';
          this.agentStates.codex = 'idle';
          this.agentStates.hermes = 'idle';
        }
        rl.prompt();
      }
    } finally {
      this.orchestrator.permissions.setApprovalCallback(undefined);
      await this.orchestrator.shutdown();
    }
  }
}
