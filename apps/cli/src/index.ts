#!/usr/bin/env node
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { EntryKind } from '../../../packages/claude-compat/src/index.ts';
import type { BenchmarkCategory } from '@shellgpt/core';
import type { ExecutionMode, PermissionMode, ApiFormat } from '@shellgpt/config';
import type { SupportedRuntimeId, WorkerRoleName } from '@shellgpt/agents';

export const SHELLGPT_VERSION = '1.0.0';

export interface CliResult {
  exitCode: number;
  stdout: string;
  stderr?: string;
}

export function getCliHelpText(): string {
  return `ShellGPT v${SHELLGPT_VERSION} — Multi-Agent AI Coding CLI (Antigravity + Codex + REA MCP + Universal Provider Gateway)

USAGE:
  shellgpt [options] [command] [args...]

CORE COMMANDS:
  shellgpt                       Launch interactive Terminal UI (or run prompt with -p)
  shellgpt init                  Initialize .shellgpt/ configuration and workspace instructions
  shellgpt chat                  Start interactive multi-agent terminal chat
  shellgpt ask <prompt>          Ask a read-only question without modifying files
  shellgpt run <prompt>          Execute an autonomous multi-step engineering task
  shellgpt exec <prompt>         Headless execution with optional --json output
  shellgpt version               Show ShellGPT and integrated runtime versions
  shellgpt help                  Display this command reference
  shellgpt doctor                Run comprehensive health diagnostics on all runtimes, providers, and MCP
  shellgpt runtime list|discover|doctor|check <id>|repair <id> [--dry-run] [--yes]
                                 Inspect 12-dimension readiness & safe repair plans for runtimes
  shellgpt setup [runtime]       Run host-aware setup planner/wizard (--dry-run | --yes | --report)

PROVIDER COMMANDS:
  shellgpt provider list         List all configured LLM providers and endpoints
  shellgpt provider add <id> <baseUrl> [format] [model]
  shellgpt provider remove <id>  Remove a custom provider profile
  shellgpt provider test [id]    Test connectivity and authentication for providers
  shellgpt provider use <id>     Select active primary API provider
  shellgpt profile list          List named multi-key credential profiles and budgets
  shellgpt profile add <id> <providerId> <secretRef> [priority] [budgetUsd]
  shellgpt profile use <id>      Activate a credential profile for its provider
  shellgpt profile budget <id> <usd>
  shellgpt profile revoke|unrevoke <id>
  shellgpt model list|refresh|test|search|info [id]
                                 Discover, refresh, search, or test provider and agent models
  shellgpt model use <model>     Set active model override

AGENT & BRAIN COMMANDS:
  shellgpt brain <cmd>           Unified brain selector (auto | antigravity | codex | hermes | api | local | status | fallback | reset)
  shellgpt route [explain|strategy|priority|history|stats|reset-learning|health]
                                 Inspect, configure, or explain brain and model routing
  shellgpt index [build|status|search|refresh|clear]
                                 Build, query, inspect, or clear local incremental repository index
  shellgpt agent list            List registered coding agents and worker roles
  shellgpt agent use <agent>     Pin primary brain (antigravity | codex | hermes | auto | custom | local)
  shellgpt agent status          Show detailed installation and authentication status
  shellgpt agent run <agent> <prompt>
  shellgpt agent delegate <from> <to> <objective>
  shellgpt agent cancel <taskId> Cancel an active or tracked agent task
  shellgpt agent logs            Display recent agent execution logs
  shellgpt team <objective>      Execute a dependency-aware autonomous agent team workflow

MCP, HERMES & REA COMMANDS:
  shellgpt mcp list              List configured MCP servers
  shellgpt mcp server            Run ShellGPT stdio MCP server (delegate_to_agent)
  shellgpt mcp add <name> <commandOrUrl> [args...]
  shellgpt mcp remove <name>     Remove an MCP server
  shellgpt mcp test [name]       Connect and verify MCP server tool discovery
  shellgpt mcp doctor            Run full diagnostics across all configured MCP servers
  shellgpt hermes                Inspect Hermes ACP runtime and compatibility bridge
  shellgpt rea status            Check REA (rea-agents) installation and MCP readiness
  shellgpt rea doctor            Run REA MCP doctor check (tools, prompts, catalog digest)
  shellgpt rea tools             List real discovered REA reverse-engineering tools
  shellgpt rea analyze [target]  Run authorized reverse-engineering analysis via REA MCP
  shellgpt rea report [target]   Generate structured markdown REA evidence report
  shellgpt rea engines           Inspect available reverse-engineering engines (Ghidra, Rizin, Babel, etc.)

SESSION COMMANDS:
  shellgpt session list          List persistent SQLite sessions for this workspace
  shellgpt session new [title]   Create and activate a new persistent session
  shellgpt session resume <id>   Resume an existing session
  shellgpt session fork <id>     Fork an existing session into a new branch
  shellgpt session rename <id> <title>
  shellgpt session search <query>
  shellgpt session export <id> [json|md]
  shellgpt session delete <id>   Delete a session and its associated history

DEVELOPMENT COMMANDS:
  shellgpt plan <prompt>         Inspect repository and generate a structured task plan
  shellgpt edit <file> <target> <replacement>
  shellgpt diff [file]           Show workspace git diff
  shellgpt review [target]       Run read-only code and security review
  shellgpt test [command]        Execute workspace test suite
  shellgpt build [command]       Execute workspace build
  shellgpt fix <error>           Classify and diagnose a build/test error using self-healing engine
  shellgpt undo [checkpointId]   Restore files from the most recent checkpoint

MANAGEMENT COMMANDS:
  shellgpt import claude [--dry-run] [--project|--global] [--settings|--skills|--agents|--commands|--rules|--mcp]
  shellgpt import hermes [--dry-run] [--hermes-home <dir>]
  shellgpt compat scan|status|validate|report|diff
  shellgpt upstream status|check  Show or verify the pinned upstream snapshot metadata
  shellgpt config sources|inspect|validate|effective [--compat native|claude-compatible|hybrid|migration]
  shellgpt config explain <key>  Explain compatible settings provenance
  shellgpt config                Show redacted workspace configuration
  shellgpt skills                List discovered workspace, bundled, and ecosystem skills
  shellgpt plugins [subcmd]      Manage or approve/enable/inspect/uninstall plugins
  shellgpt hooks [trust|untrust] Manage and approve SHA-pinned lifecycle hooks
  shellgpt secret <set|list|delete> Manage encrypted credentials without printing secrets
  shellgpt memory [stats|purge]  Inspect or purge SQLite session storage
  shellgpt security | redteam    Inspect active security kernel and isolation controls
  shellgpt verify [command]      Run lint/typecheck/test verification pipeline
  shellgpt verify live [opts]    Run user-approved live acceptance checks (--dry-run | --yes)
  shellgpt permissions [mode]    View or update permission mode (read-only|ask|workspace-write|trusted-automation|sandbox)
  shellgpt logs [agent|mcp]      View redacted JSONL telemetry logs (optionally filtered)
  shellgpt diagnostics export [path] Export redacted diagnostics bundle
  shellgpt palette [query]       Browse or fuzzy-search the 14-category command palette
  shellgpt benchmark [startup|routing|tools] Run real reproducible latency benchmarks
  shellgpt usage                 Display observability and cost/token dashboard
  shellgpt update                Inspect local repository & runtime installation status

GLOBAL OPTIONS:
  -p, --prompt <text>            Run a single prompt non-interactively
  --json                         Format output as structured JSON
  --workspace <dir>              Target workspace directory (defaults to CWD)
  --mode <mode>                  Execution mode override (ask|plan|edit|agent|review|auto)
  --permissions <mode>           Permission mode override (read-only|ask|workspace-write|trusted-automation|sandbox)
  --agent <agent>                Agent override (antigravity|codex|hermes|auto|custom|local)
  --model <model>                Model override
  shellgpt service [start|status|token] Manage authenticated local IPC/HTTP service
`;
}

export async function runCli(
  argv: string[],
  options: { workspaceDir?: string; customConfigPath?: string } = {},
): Promise<CliResult> {
  const args = [...argv];
  let workspaceDir = options.workspaceDir || process.cwd();
  let customConfigPath = options.customConfigPath;
  let jsonOutput = false;
  let promptFlag: string | undefined;
  let modeOverride: ExecutionMode | undefined;
  let permissionsOverride: PermissionMode | undefined;
  let agentOverride: string | undefined;
  let modelOverride: string | undefined;

  // Extract global flags
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--json') {
      jsonOutput = true;
    } else if (a === '--workspace' && args[i + 1]) {
      workspaceDir = path.resolve(args[++i]);
    } else if (a === '--config' && args[i + 1]) {
      customConfigPath = path.resolve(args[++i]);
    } else if ((a === '-p' || a === '--prompt') && args[i + 1]) {
      promptFlag = args[++i];
    } else if (a === '--mode' && args[i + 1]) {
      modeOverride = args[++i] as ExecutionMode;
    } else if (a === '--permissions' && args[i + 1]) {
      permissionsOverride = args[++i] as PermissionMode;
    } else if (a === '--agent' && args[i + 1]) {
      agentOverride = args[++i];
    } else if (a === '--model' && args[i + 1]) {
      modelOverride = args[++i];
    } else if (a === '-h' || a === '--help') {
      return { exitCode: 0, stdout: getCliHelpText() };
    } else if (a === '-v' || a === '--version') {
      return { exitCode: 0, stdout: `ShellGPT v${SHELLGPT_VERSION}` };
    } else {
      positional.push(a);
    }
  }

  // Configuration inspection/import must not create sessions, discover runtimes or run hooks.
  let earlyCommand = positional[0];
  if (earlyCommand === 'upstream') {
    if (positional.length !== 2 || (positional[1] !== 'status' && positional[1] !== 'check')) {
      return { exitCode: 1, stdout: '', stderr: 'Usage: shellgpt upstream status|check' };
    }
    try {
      const lock = new URL('../../../docs/upstream/commits.lock.json', import.meta.url);
      const rawLock = fs.readFileSync(lock, 'utf8').trimEnd();
      if (positional[1] === 'status') {
        return { exitCode: 0, stdout: rawLock };
      }
      const parsed = JSON.parse(rawLock) as { repositories?: Record<string, { commitSha?: string; license?: string }> };
      const repos = Object.entries(parsed.repositories || {});
      const missingSha = repos.filter(([, meta]) => !meta.commitSha || meta.commitSha.length < 7).map(([name]) => name);
      return {
        exitCode: missingSha.length === 0 && repos.length >= 4 ? 0 : 1,
        stdout: JSON.stringify({
          verifiedRepositories: repos.map(([name, meta]) => ({
            name,
            commitSha: meta.commitSha,
            license: meta.license,
          })),
          missingSha,
        }, null, 2),
      };
    } catch {
      return { exitCode: 1, stdout: '', stderr: 'The upstream snapshot lock is unavailable in this installation.' };
    }
  }
  if (earlyCommand === 'compat') {
    const { ClaudeConfigCompatibilityEngine } = await import('../../../packages/claude-compat/src/index.ts');
    if (positional[1] === 'diff') {
      const engine = new ClaudeConfigCompatibilityEngine(workspaceDir);
      const diff = engine.diff();
      return { exitCode: 0, stdout: JSON.stringify(diff, null, 2) };
    }
    const actions = new Map([
      ['scan', 'inspect'],
      ['status', 'effective'],
      ['validate', 'validate'],
      ['report', 'inspect'],
    ]);
    const action = actions.get(positional[1] ?? '');
    const flags = positional.slice(2);
    if (!action || (flags.length !== 0 && (flags.length !== 2 || flags[0] !== '--compat'))) {
      return { exitCode: 1, stdout: '', stderr: 'Usage: shellgpt compat scan|status|validate|report|diff [--compat <mode>]' };
    }
    earlyCommand = 'config';
    positional[1] = action;
  }
  if (earlyCommand === 'import' || (earlyCommand === 'config' && positional[1])) {
    try {
      if (earlyCommand === 'import' && positional[1] === 'hermes') {
        const { HermesCompatibilityBridge } = await import('@shellgpt/hermes-bridge');
        const flags = positional.slice(2);
        const dryRun = flags.includes('--dry-run');
        const homeFlagIdx = flags.indexOf('--hermes-home');
        const hermesHome = homeFlagIdx >= 0 ? flags[homeFlagIdx + 1] : undefined;
        const bridge = new HermesCompatibilityBridge(workspaceDir, hermesHome);
        const report = bridge.importHermes({ dryRun });
        const hasConflicts = report.operations.some((o) => o.status === 'conflict');
        return { exitCode: hasConflicts ? 1 : 0, stdout: JSON.stringify(report, null, 2) };
      }
      const { ClaudeConfigCompatibilityEngine, CompatibilityModeSchema } = await import(
        '../../../packages/claude-compat/src/index.ts'
      );
      const engine = new ClaudeConfigCompatibilityEngine(workspaceDir);
      if (earlyCommand === 'import') {
        if (positional[1] !== 'claude') throw new Error('Usage: shellgpt import <claude|hermes> [--dry-run] [--project|--global] [--skills|--settings|--agents|--commands|--rules|--mcp]');
        const flags = positional.slice(2);
        const valid = ['--dry-run', '--project', '--global', '--skills', '--agents', '--mcp', '--commands', '--settings', '--rules'];
        if (flags.some(f => !valid.includes(f)) || (flags.includes('--project') && flags.includes('--global'))) throw new Error('Invalid or conflicting import flags.');
        const kinds = flags.filter(f => !['--dry-run', '--project', '--global'].includes(f)).map(f => f.slice(2)) as EntryKind[];
        const result = engine.import({ dryRun: flags.includes('--dry-run'), global: flags.includes('--global'), kinds });
        return { exitCode: result.operations.some(o => o.status === 'conflict') || result.diagnostics.length ? 1 : 0, stdout: JSON.stringify(result, null, 2) };
      }
      const action = positional[1];
      if (!['sources', 'inspect', 'validate', 'effective', 'explain'].includes(action)) throw new Error('Unknown config action. Use sources, inspect, validate, effective or explain <key>.');
      const modeIndex = positional.indexOf('--compat');
      const mode = modeIndex >= 0 ? CompatibilityModeSchema.parse(positional[modeIndex + 1]) : undefined;
      const resolved = engine.resolve({ mode });
      const value = action === 'sources' ? resolved.sources.map(({ path, scope }) => ({ path, scope }))
        : action === 'effective' ? { mode: resolved.mode, effective: resolved.effective, diagnostics: resolved.diagnostics }
        : action === 'validate' ? { valid: resolved.diagnostics.length === 0, diagnostics: resolved.diagnostics }
        : action === 'explain' ? { key: positional[2], value: resolved.effective[positional[2]], history: resolved.provenance[positional[2]] ?? [], diagnostics: resolved.diagnostics }
        : { mode: resolved.mode, sources: resolved.sources, effective: resolved.effective, diagnostics: resolved.diagnostics, entries: resolved.entries.map(({ text, data, ...entry }) => entry) };
      if (action === 'explain' && (!positional[2] || positional[2].startsWith('--'))) throw new Error('Usage: shellgpt config explain <key>');
      return { exitCode: resolved.diagnostics.length ? 1 : 0, stdout: JSON.stringify(value, null, 2) };
    } catch (error) { return { exitCode: 1, stdout: '', stderr: error instanceof Error ? error.message : 'Configuration command failed.' }; }
  }

  const [
    { ShellGPTOrchestrator, classifyExecutionError, runBenchmarks, runLiveAcceptance },
    { ShellGPTTerminalUI },
    { BUILTIN_WORKER_ROLES },
    { RoutingStrategySchema },
    { runInteractiveSetupWizard },
  ] = await Promise.all([
    import('@shellgpt/core'),
    import('./tui.ts'),
    import('@shellgpt/agents'),
    import('@shellgpt/router'),
    import('./setup-wizard.ts'),
  ]);

  const orchestrator = new ShellGPTOrchestrator(
    workspaceDir,
    customConfigPath,
  );
  if (permissionsOverride) {
    orchestrator.permissions.setMode(permissionsOverride);
  }
  const tui = new ShellGPTTerminalUI(orchestrator);

  try {
    if (promptFlag) {
      const res = await orchestrator.processUserRequest({
        prompt: promptFlag,
        mode: modeOverride,
        overrideAgent: agentOverride,
        overrideModel: modelOverride,
      });
      await orchestrator.mcp.disconnectAll();
      return {
        exitCode: 0,
        stdout: jsonOutput ? JSON.stringify(res, null, 2) : res.responseText,
      };
    }

    const cmd = positional[0]?.toLowerCase();
    const sub = positional[1]?.toLowerCase();

    if (!cmd || cmd === 'chat') {
      if (!process.stdin.isTTY) {
        const frame = await tui.renderDashboardFrame();
        await orchestrator.mcp.disconnectAll();
        return { exitCode: 0, stdout: frame };
      }
      await tui.startInteractiveLoop();
      return { exitCode: 0, stdout: '' };
    }

    if (cmd === 'help') {
      return { exitCode: 0, stdout: getCliHelpText() };
    }

    if (cmd === 'version') {
      const [agy, codex, hermes] = await Promise.all([
        orchestrator.antigravity.getStatus(),
        orchestrator.codex.getStatus(),
        orchestrator.hermes.getStatus(),
      ]);
      const rea = orchestrator.rea.detectBinary();
      const info = {
        shellgpt: SHELLGPT_VERSION,
        node: process.version,
        platform: process.platform,
        antigravity: agy.version || (agy.installed ? 'installed' : 'not-installed'),
        codex: codex.version || (codex.symlinkPresent ? 'broken-symlink' : codex.installed ? 'installed' : 'not-installed'),
        hermes: hermes.version || (hermes.installed ? 'installed' : 'not-installed'),
        rea: rea.version || 'not-installed',
      };
      return {
        exitCode: 0,
        stdout: jsonOutput
          ? JSON.stringify(info, null, 2)
          : `ShellGPT v${info.shellgpt} (Node ${info.node} on ${info.platform})\n- Antigravity: ${info.antigravity}\n- OpenAI Codex: ${info.codex}\n- Hermes Agent: ${info.hermes}\n- REA MCP: ${info.rea}`,
      };
    }

    if (cmd === 'init') {
      orchestrator.configManager.save();
      orchestrator.configManager.ensureProjectScaffold();
      const instrPath = path.join(workspaceDir, '.shellgpt', 'instructions.md');
      if (!fs.existsSync(instrPath)) {
        fs.writeFileSync(
          instrPath,
          `# ShellGPT Project Instructions\n\n- Follow workspace safety and verification rules.\n`,
          'utf8',
        );
      }
      return {
        exitCode: 0,
        stdout: `Initialized ShellGPT workspace in ${path.join(workspaceDir, '.shellgpt')} (config, instructions, rules, agents, commands, skills, workflows, hooks, plugins).`,
      };
    }

    if (cmd === 'runtime') {
      const validIds: SupportedRuntimeId[] = ['antigravity', 'codex', 'hermes', 'claude', 'rea'];
      const refresh = positional.includes('--refresh');
      if (!sub || sub === 'list' || sub === 'discover' || sub === 'doctor') {
        const report = await orchestrator.runtimeRegistry.discover({
          refresh: sub === 'discover' || refresh,
          probeNetwork: sub === 'discover' || sub === 'doctor',
        });
        if (jsonOutput) {
          return { exitCode: 0, stdout: JSON.stringify(report, null, 2) };
        }
        const lines = [
          `# ShellGPT Runtime Discovery (${report.cached ? 'cached' : 'fresh'} @ ${report.checkedAt})`,
          `- **Environment**: platform=${report.sandbox.platform} (${report.sandbox.arch}), container=${report.sandbox.isContainer}, wsl=${report.sandbox.isWsl}, bwrap=${report.sandbox.bwrapOperational}, unshare_net=${report.sandbox.unshareNetOperational}`,
          `- **Outbound Network**: ${report.networkAvailable ? 'available' : 'blocked/offline'}`,
          '',
          ...report.runtimes.map((r) => {
            const d = r.dimensions;
            return [
              `## ${r.displayName} (\`${r.runtimeId}\`) — **${r.state}**`,
              `- Binary: discovered=${d.binaryDiscovered}, executable=${d.binaryExecutable}, version=${d.versionDetected ?? 'none'}, path=${r.binaryPath ?? 'none'}`,
              `- Readiness: protocol=${d.protocolCompatible}, config=${d.configurationAvailable}, auth=${d.authenticationConfirmed}, sandbox=${d.sandboxCompatible}, network=${d.networkAvailable}`,
              `- Live Verification: session=${d.sessionCreationVerified}, inference=${d.liveInferenceVerified}, tools=${d.toolInvocationVerified}, delegation=${d.delegationVerified}`,
              `- Diagnostic: ${r.diagnostic}`,
              ...(r.remediation.length > 0 ? [`- Remediation: ${r.remediation.join(' | ')}`] : []),
            ].join('\n');
          }),
        ];
        return { exitCode: 0, stdout: lines.join('\n') };
      }
      if (sub === 'check') {
        const target = positional[2] as SupportedRuntimeId | undefined;
        if (!target || !validIds.includes(target)) {
          return {
            exitCode: 1,
            stdout: '',
            stderr: `Usage: shellgpt runtime check <${validIds.join('|')}>`,
          };
        }
        const rec = await orchestrator.runtimeRegistry.checkRuntime(target, {
          refresh: true,
          probeNetwork: true,
        });
        if (!rec) {
          return { exitCode: 1, stdout: '', stderr: `Runtime "${target}" is not registered.` };
        }
        if (jsonOutput) {
          return { exitCode: 0, stdout: JSON.stringify(rec, null, 2) };
        }
        return {
          exitCode: 0,
          stdout: [
            `# Runtime Check: ${rec.displayName} (${rec.runtimeId})`,
            `- **State**: \`${rec.state}\``,
            `- **Diagnostic**: ${rec.diagnostic}`,
            `- **Dimensions**: ${JSON.stringify(rec.dimensions)}`,
            ...(rec.remediation.length > 0 ? [`- **Remediation**: ${rec.remediation.join(' | ')}`] : []),
          ].join('\n'),
        };
      }
      if (sub === 'repair') {
        const target = positional.slice(2).find((a) => !a.startsWith('--')) as SupportedRuntimeId | undefined;
        if (!target || !validIds.includes(target)) {
          return {
            exitCode: 1,
            stdout: '',
            stderr: `Usage: shellgpt runtime repair <${validIds.join('|')}> [--dry-run] [--yes]`,
          };
        }
        const dryRun = positional.includes('--dry-run');
        const approved = positional.includes('--yes');
        const checkResult = await orchestrator.runtimeRegistry.checkRuntime(target, {
          refresh: true,
          probeNetwork: true,
        });
        const repairRes = await orchestrator.setupManager.repairRuntime(target, {
          dryRun,
          approved,
          probeNetwork: true,
          checkResult,
        });
        return {
          exitCode: repairRes.status === 'denied' ? 1 : 0,
          stdout: jsonOutput
            ? JSON.stringify(repairRes, null, 2)
            : [
                `# Runtime Repair (${repairRes.target}) — status=${repairRes.status} (detected=${repairRes.detectedState})`,
                repairRes.diagnostic,
                ...repairRes.actions.map((a) => `- Action: ${a}`),
                ...(repairRes.manualAuthInstructions.length > 0
                  ? ['', '## Manual Authentication Steps', ...repairRes.manualAuthInstructions]
                  : []),
              ].join('\n'),
        };
      }
      return {
        exitCode: 1,
        stdout: '',
        stderr: 'Usage: shellgpt runtime <list|discover|doctor|check <id>|repair <id>>',
      };
    }

    if (cmd === 'setup') {
      const flags = new Set(positional.slice(1).filter((a) => a.startsWith('--')));
      const nonFlags = positional.slice(1).filter((a) => !a.startsWith('--'));
      const validTargets = ['all', 'antigravity', 'codex', 'hermes', 'claude', 'rea'];
      const targetArg = nonFlags[0] as SupportedRuntimeId | 'all' | undefined;
      if (targetArg && !validTargets.includes(targetArg)) {
        return {
          exitCode: 1,
          stdout: '',
          stderr: `Usage: shellgpt setup [${validTargets.join('|')}] [--dry-run] [--yes]`,
        };
      }

      const dryRun = flags.has('--dry-run');
      const approved = flags.has('--yes');
      const reportMode = flags.has('--report');
      const nonInteractive = flags.has('--non-interactive') || jsonOutput || !process.stdin.isTTY;

      if (reportMode) {
        const activation = await orchestrator.setupManager.generateHostActivationReport(
          orchestrator.runtimeRegistry,
          { probeNetwork: true },
        );
        return {
          exitCode: 0,
          stdout: jsonOutput ? JSON.stringify(activation, null, 2) : activation.markdownSummary,
        };
      }

      if (!targetArg && !dryRun && !nonInteractive) {
        const wiz = await runInteractiveSetupWizard(orchestrator);
        return { exitCode: wiz.completed ? 0 : 1, stdout: wiz.summary };
      }

      const target = targetArg || 'all';
      const result = await orchestrator.setupManager.executeSetup(target, {
        dryRun,
        approved,
        probeNetwork: true,
      });

      if (jsonOutput) {
        return {
          exitCode: result.status === 'denied' ? 1 : 0,
          stdout: JSON.stringify(result, null, 2),
        };
      }

      const lines = [
        `# ShellGPT Setup (${result.target}) — ${result.status.toUpperCase()}`,
        `- **Environment**: ${result.plan.environment.environmentKind} (${result.plan.environment.os}/${result.plan.environment.arch})`,
        `- **Package Managers**: ${result.plan.environment.packageManagers.map((p) => p.name).join(', ') || 'none detected'}`,
        `- **Network**: ${result.plan.environment.network.detail}`,
        `- **Diagnostic**: ${result.diagnostic}`,
        ...(result.plan.blockerReasons.length > 0
          ? [`- **Blockers**: ${result.plan.blockerReasons.join(' | ')}`]
          : []),
        ``,
        `## Host-Side Setup Instructions`,
        ...result.plan.hostSideInstructions,
      ];
      return {
        exitCode: result.status === 'denied' ? 1 : 0,
        stdout: lines.join('\n'),
      };
    }

    if (cmd === 'doctor') {
      const [caps, providerHealth, mcpDoctor, reaDoctor, route] = await Promise.all([
        orchestrator.getAgentCapabilities(),
        orchestrator.providers.checkAllHealth(),
        orchestrator.mcp.runDoctor(),
        orchestrator.rea.runDoctor(),
        orchestrator.resolveRoute(),
      ]);

      const report = {
        version: SHELLGPT_VERSION,
        workspace: workspaceDir,
        activeRoute: route,
        agents: caps,
        providers: providerHealth,
        mcpServers: mcpDoctor,
        rea: reaDoctor,
        skillsCount: orchestrator.skills.listSkills().length,
        sessionsCount: orchestrator.memory.listSessions().length,
      };

      if (jsonOutput) {
        return { exitCode: 0, stdout: JSON.stringify(report, null, 2) };
      }

      const lines = [
        `# ShellGPT System Doctor Report`,
        ``,
        `## 1. Active Routing Decision`,
        `- **Mode**: \`${route.mode}\``,
        `- **Primary Brain**: \`${route.primaryBrain}\` (Model: \`${route.activeModel}\`, Tier: ${route.priorityTierUsed})`,
        `- **Supporting Workers**: ${route.supportingAgents.join(', ') || 'none'}`,
        `- **Reason**: ${route.reason}`,
        ``,
        `## 2. Coding Agent Runtimes`,
        ...caps.map(
          (c) =>
            `- **${c.name}** (\`${c.id}\`): installed=${c.installed}, authenticated=${c.authenticated}, healthy=${c.healthy}\n  ${c.diagnostic}`,
        ),
        ``,
        `## 3. Universal Provider Gateway`,
        ...providerHealth.map(
          (p) =>
            `- **${p.providerId}**: healthy=${p.healthy}, authenticated=${p.authenticated} — ${p.diagnostic}`,
        ),
        ``,
        `## 4. MCP Servers & REA Integration`,
        ...mcpDoctor.map(
          (m) => `- **MCP:${m.server}**: healthy=${m.healthy}, tools=${m.toolCount} — ${m.detail}`,
        ),
        `- **REA Doctor**: ${reaDoctor.diagnostic}`,
        ``,
        `## 5. Memory & Extensibility`,
        `- **SQLite Sessions**: ${report.sessionsCount} session(s)`,
        `- **Registered Skills**: ${report.skillsCount} skill(s)`,
      ];
      return { exitCode: 0, stdout: lines.join('\n') };
    }

    if (cmd === 'ask' || cmd === 'run' || cmd === 'exec' || cmd === 'plan') {
      const prompt = positional.slice(1).join(' ');
      if (!prompt) {
        return { exitCode: 1, stdout: '', stderr: `Usage: shellgpt ${cmd} <prompt>` };
      }
      const modeMap: Record<string, ExecutionMode> = {
        ask: 'ask',
        plan: 'plan',
        run: 'agent',
        exec: modeOverride || 'auto',
      };
      const res = await orchestrator.processUserRequest({
        prompt,
        mode: modeMap[cmd],
        overrideAgent: agentOverride,
        overrideModel: modelOverride,
      });
      return {
        exitCode: 0,
        stdout: jsonOutput ? JSON.stringify(res, null, 2) : res.responseText,
      };
    }

    if (cmd === 'provider') {
      if (sub === 'list' || !sub) {
        const list = orchestrator.providers.listProviders().map((p) => p.profile);
        return {
          exitCode: 0,
          stdout: jsonOutput
            ? JSON.stringify(list, null, 2)
            : list
                .map(
                  (p) =>
                    `${p.id.padEnd(12)} | ${p.apiFormat.padEnd(10)} | ${(p.baseUrl || '(unset)').padEnd(38)} | model=${p.defaultModel || '(unset)'}`,
                )
                .join('\n'),
        };
      }
      if (sub === 'add') {
        const [, , id, baseUrl, format = 'openai', defaultModel = 'default', apiKeyEnv] = positional;
        if (!id || !baseUrl) {
          return {
            exitCode: 1,
            stdout: '',
            stderr: [
              'Usage: shellgpt provider add <id> <baseUrl> [format] [defaultModel] [apiKeyEnv]',
              'Guided Wizard Fields:',
              '  1. Provider ID / Type (e.g., asemprotic, my-gateway, openai-compatible)',
              '  2. Endpoint Base URL (e.g., https://api.example.com/v1)',
              '  3. Protocol Format (openai | anthropic | gemini | ollama | custom)',
              '  4. Default Model Identifier',
              '  5. Credential Environment Variable Reference (stored in encrypted SecretStore, never plaintext config)',
            ].join('\n'),
          };
        }
        const keyEnvName =
          apiKeyEnv ||
          (id === 'asemprotic'
            ? 'ASEMPROTIC_API_KEY'
            : `${id.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY`);
        orchestrator.configManager.update((cfg) => {
          cfg.providers[id] = {
            id,
            capabilities: [],
            name: id,
            type: id === 'asemprotic' ? 'asemprotic' : 'custom',
            enabled: true,
            baseUrl,
            apiFormat: format as ApiFormat,
            apiKeyEnv: keyEnvName,
            defaultModel,
            contextBudget: 128000,
            temperature: 0.2,
            maxOutputTokens: 4096,
            timeoutMs: 120000,
            streaming: true,
            billable: false,
            dataSharingAllowed: true,
          };
        });
        return {
          exitCode: 0,
          stdout: `Added provider "${id}" (${format} at ${baseUrl}, model=${defaultModel}, credentialRef=${keyEnvName}).`,
        };
      }
      if (sub === 'remove' && positional[2]) {
        const id = positional[2];
        orchestrator.providers.removeProvider(id);
        orchestrator.configManager.update((cfg) => {
          delete cfg.providers[id];
        });
        return { exitCode: 0, stdout: `Removed provider "${id}".` };
      }
      if (sub === 'test') {
        const targetId = positional[2];
        if (targetId) {
          const p = orchestrator.providers.getProvider(targetId);
          if (!p) return { exitCode: 1, stdout: '', stderr: `Provider "${targetId}" not found.` };
          const h = await p.healthCheck();
          return {
            exitCode: 0,
            stdout: jsonOutput ? JSON.stringify(h, null, 2) : `${h.providerId}: healthy=${h.healthy} — ${h.diagnostic}`,
          };
        }
        const all = await orchestrator.providers.checkAllHealth();
        return {
          exitCode: 0,
          stdout: jsonOutput
            ? JSON.stringify(all, null, 2)
            : all.map((h) => `${h.providerId}: healthy=${h.healthy} — ${h.diagnostic}`).join('\n'),
        };
      }
      if (sub === 'use' && positional[2]) {
        const id = positional[2];
        orchestrator.configManager.update((cfg) => {
          cfg.routing.activeProviderId = id;
          cfg.routing.explicitAgent = 'custom';
        });
        return { exitCode: 0, stdout: `Active provider set to "${id}".` };
      }
    }

    if (cmd === 'profile') {
      const cfg = orchestrator.configManager.get();
      if (!sub || sub === 'list') {
        const profiles = Object.values(cfg.credentialProfiles).map((p) => ({
          ...p,
          secretPresent: Boolean(orchestrator.configManager.secrets.getSecret(p.secretRef)),
        }));
        if (jsonOutput) {
          return { exitCode: 0, stdout: JSON.stringify(profiles, null, 2) };
        }
        const slashRes = await tui.handleSlashCommand('/profile list');
        return { exitCode: 0, stdout: slashRes.output };
      }
      if (sub === 'add') {
        if (!positional[2] || !positional[3] || !positional[4]) {
          return {
            exitCode: 1,
            stdout: '',
            stderr: 'Usage: shellgpt profile add <id> <providerId> <secretRef> [priority] [budgetUsd] [--expires <iso>] [--failover]',
          };
        }
        const slashRes = await tui.handleSlashCommand(`/${positional.join(' ')}`);
        const invalidArg =
          slashRes.output.includes('finite numbers') || slashRes.output.includes('Invalid --expires');
        return {
          exitCode: invalidArg ? 1 : 0,
          stdout: invalidArg ? '' : slashRes.output,
          stderr: invalidArg ? slashRes.output : undefined,
        };
      }
      if ((sub === 'use' || sub === 'revoke' || sub === 'unrevoke' || sub === 'remove' || sub === 'rm') && positional[2]) {
        const slashRes = await tui.handleSlashCommand(`/${positional.join(' ')}`);
        const failed = slashRes.output.includes('not found') || (sub === 'use' && slashRes.output.includes('is revoked'));
        return {
          exitCode: failed ? 1 : 0,
          stdout: failed ? '' : slashRes.output,
          stderr: failed ? slashRes.output : undefined,
        };
      }
      if (sub === 'budget' && positional[2] && positional[3]) {
        const slashRes = await tui.handleSlashCommand(`/${positional.join(' ')}`);
        const failed = slashRes.output.includes('not found') || slashRes.output.includes('non-negative');
        return {
          exitCode: failed ? 1 : 0,
          stdout: failed ? '' : slashRes.output,
          stderr: failed ? slashRes.output : undefined,
        };
      }
      if (sub === 'rotate' && positional[2] && positional[3]) {
        const ok = orchestrator.configManager.rotateCredentialProfileSecret(
          positional[2],
          positional[3],
          positional[4],
        );
        return {
          exitCode: ok ? 0 : 1,
          stdout: ok ? `Rotated secret for credential profile "${positional[2]}".` : '',
          stderr: ok ? undefined : `Cannot rotate profile "${positional[2]}" (not found or revoked).`,
        };
      }
      return {
        exitCode: 1,
        stdout: '',
        stderr: 'Usage: shellgpt profile <list|add|use|budget|revoke|unrevoke|rotate|remove>',
      };
    }

    if (cmd === 'model' || cmd === 'models') {
      if (sub === 'use' && positional[2]) {
        const m = positional[2];
        orchestrator.configManager.update((cfg) => {
          cfg.routing.activeModel = m;
        });
        return { exitCode: 0, stdout: `Active model set to "${m}".` };
      }
      if (sub === 'refresh') {
        const catalog = await orchestrator.providers.registry.listModels({
          providerId: positional[2],
          refresh: true,
        });
        return {
          exitCode: 0,
          stdout: jsonOutput
            ? JSON.stringify(catalog, null, 2)
            : catalog.length > 0
              ? catalog.map((m) => `${m.providerId}/${m.modelId} [${m.verificationStatus}] ctx=${m.contextCapacity ?? 'unknown'}`).join('\n')
              : 'No configured or reachable models discovered across providers.',
        };
      }
      if (sub === 'test') {
        const targetArg = positional[2];
        let providerId = targetArg;
        let modelId = positional[3];
        if (targetArg && targetArg.includes('/')) {
          const idx = targetArg.indexOf('/');
          providerId = targetArg.slice(0, idx);
          modelId = targetArg.slice(idx + 1);
        }
        if (!providerId) {
          const all = await orchestrator.providers.registry.listModels({ refresh: true });
          return {
            exitCode: 0,
            stdout: jsonOutput
              ? JSON.stringify(all, null, 2)
              : `Tested discovery across configured providers: ${all.length} catalog entry/entries.`,
          };
        }
        const testRes = await orchestrator.providers.registry.testModel(providerId, modelId);
        return {
          exitCode: testRes.ok ? 0 : 1,
          stdout: jsonOutput ? JSON.stringify(testRes, null, 2) : testRes.diagnostic,
          stderr: !jsonOutput && !testRes.ok ? testRes.diagnostic : undefined,
        };
      }
      if (sub === 'search' && positional[2]) {
        await orchestrator.providers.registry.listModels();
        const hits = orchestrator.providers.registry.search(positional.slice(2).join(' '));
        return {
          exitCode: 0,
          stdout: jsonOutput
            ? JSON.stringify(hits, null, 2)
            : hits.map((m) => `${m.providerId}/${m.modelId} [${m.verificationStatus}] ctx=${m.contextCapacity ?? 'unknown'}`).join('\n') || 'No matching models found.',
        };
      }
      if (sub === 'info' && positional[2]) {
        await orchestrator.providers.registry.listModels();
        const info = orchestrator.providers.registry.getInfo(positional[2]);
        return {
          exitCode: info ? 0 : 1,
          stdout: info ? JSON.stringify(info, null, 2) : '',
          stderr: info ? undefined : `Model "${positional[2]}" not found in registry.`,
        };
      }
      const [caps, catalog] = await Promise.all([
        orchestrator.getAgentCapabilities(),
        orchestrator.providers.registry.listModels({ providerId: sub === 'list' ? positional[2] : undefined }),
      ]);
      const agentModels = caps.flatMap((c) => c.availableModels.map((m) => `${c.id}/${m}`));
      const providerModels = catalog.map((m) => `${m.providerId}/${m.modelId}`);
      const combined = Array.from(new Set([...agentModels, ...providerModels]));
      return {
        exitCode: 0,
        stdout: jsonOutput
          ? JSON.stringify({ models: combined, catalog }, null, 2)
          : combined.join('\n'),
      };
    }

    if (cmd === 'brain') {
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
          exitCode: 1,
          stdout: '',
          stderr: `Invalid brain command "${sub}". Usage: shellgpt brain <auto|antigravity|codex|api|local|status|fallback|reset>`,
        };
      }
      const res = await orchestrator.selectBrain(brainSub, positional[2]);
      return {
        exitCode: 0,
        stdout: jsonOutput ? JSON.stringify(res, null, 2) : res.output,
      };
    }

    if (cmd === 'route') {
      if (sub === 'explain') {
        const explained = await orchestrator.explainRoute();
        return {
          exitCode: 0,
          stdout: jsonOutput ? JSON.stringify(explained, null, 2) : `${explained.decision.reason}\n\n${explained.providerExplanation.summary}`,
        };
      }
      if (sub === 'strategy') {
        if (!positional[2]) {
          const cur = orchestrator.configManager.get().routing.modelStrategy;
          return {
            exitCode: 0,
            stdout: jsonOutput ? JSON.stringify({ strategy: cur, available: RoutingStrategySchema.options }) : `Strategy: ${cur}`,
          };
        }
        const parsed = RoutingStrategySchema.safeParse(positional[2]);
        if (!parsed.success) {
          return { exitCode: 1, stdout: '', stderr: `Invalid strategy "${positional[2]}".` };
        }
        orchestrator.configManager.update((cfg) => {
          cfg.routing.modelStrategy = parsed.data;
        });
        return { exitCode: 0, stdout: `Routing strategy set to "${parsed.data}".` };
      }
      if (sub === 'priority') {
        if (!positional[2]) {
          const cur = orchestrator.configManager.get().routing.providerPriority;
          return { exitCode: 0, stdout: jsonOutput ? JSON.stringify(cur) : cur.join(' -> ') };
        }
        const nextOrder = positional.slice(2).join(',').split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
        orchestrator.configManager.update((cfg) => {
          cfg.routing.providerPriority = nextOrder;
        });
        return { exitCode: 0, stdout: `Provider priority updated: ${nextOrder.join(' -> ')}` };
      }
      if (sub === 'history') {
        const persisted = orchestrator.memory.getRoutingOutcomes(50);
        const live = orchestrator.providers.getRouteHistory(50);
        const rows = persisted.length > 0 ? persisted : live;
        return {
          exitCode: 0,
          stdout: jsonOutput
            ? JSON.stringify(rows, null, 2)
            : rows
                .map(
                  (h) =>
                    `[${h.timestamp}] ${h.providerId}/${h.model}: ok=${h.success}, verified=${Boolean(h.verified)} (${h.latencyMs}ms)`,
                )
                .join('\n') || 'No route history recorded.',
        };
      }
      if (sub === 'stats') {
        const sqlStats = orchestrator.memory.getRoutingStats();
        const memStats = orchestrator.providers.getRoutingStats();
        return {
          exitCode: 0,
          stdout: jsonOutput
            ? JSON.stringify({ persisted: sqlStats, live: memStats }, null, 2)
            : (sqlStats.length > 0
                ? sqlStats
                    .map(
                      (s) =>
                        `${s.providerId}/${s.model} [${s.taskType}]: total=${s.totalCount}, ok=${s.successCount}, verified=${s.verifiedCount} (${Math.round(s.verifiedRate * 100)}%), avg=${s.avgLatencyMs}ms`,
                    )
                    .join('\n')
                : 'No persisted routing statistics recorded.'),
        };
      }
      if (sub === 'reset-learning') {
        const res = orchestrator.resetRoutingLearning();
        return {
          exitCode: 0,
          stdout: jsonOutput
            ? JSON.stringify(res, null, 2)
            : `Cleared adaptive routing learning (${res.removedRows} row(s) removed).`,
        };
      }
      if (sub === 'health') {
        const stats = orchestrator.providers.getCandidateHealth();
        const health = await orchestrator.providers.checkAllHealth();
        return {
          exitCode: 0,
          stdout: jsonOutput
            ? JSON.stringify({ stats, providers: health }, null, 2)
            : health.map((h) => `${h.providerId}: healthy=${h.healthy}, latency=${h.latencyMs ?? 'unavailable'}ms`).join('\n'),
        };
      }
      const route = await orchestrator.resolveRoute();
      return {
        exitCode: 0,
        stdout: jsonOutput ? JSON.stringify(route, null, 2) : `${route.mode}: ${route.primaryBrain} (model=${route.activeModel}) — ${route.reason}`,
      };
    }

    if (cmd === 'agent') {
      if (sub === 'list' || !sub) {
        const caps = await orchestrator.getAgentCapabilities();
        const roles = Object.values(BUILTIN_WORKER_ROLES);
        if (jsonOutput) {
          return { exitCode: 0, stdout: JSON.stringify({ agents: caps, roles }, null, 2) };
        }
        return {
          exitCode: 0,
          stdout: [
            `# Registered Coding Agents`,
            ...caps.map((c) => `- **${c.id}** (${c.name}): installed=${c.installed}, auth=${c.authenticated} — ${c.diagnostic}`),
            ``,
            `# Configurable Worker Roles (${roles.length})`,
            ...roles.map((r) => `- **${r.role}** (default: ${r.preferredAgent}): ${r.description}`),
          ].join('\n'),
        };
      }
      if (sub === 'status') {
        const caps = await orchestrator.getAgentCapabilities();
        const route = await orchestrator.resolveRoute();
        return {
          exitCode: 0,
          stdout: jsonOutput
            ? JSON.stringify({ route, agents: caps }, null, 2)
            : `Primary Brain: ${route.primaryBrain} (${route.mode})\n` +
              caps.map((c) => `- ${c.id}: ${c.diagnostic}`).join('\n'),
        };
      }
      if (
        sub === 'use' &&
        positional[2] &&
        ['antigravity', 'codex', 'hermes', 'auto', 'custom', 'local'].includes(positional[2])
      ) {
        const target = positional[2] as 'antigravity' | 'codex' | 'hermes' | 'auto' | 'custom' | 'local';
        const res = await orchestrator.switchAgent(target);
        return {
          exitCode: 0,
          stdout: `Switched primary agent to "${res.newRoute.primaryBrain}" (${res.newRoute.mode}).`,
        };
      }
      if (sub === 'run' && positional[2] && positional[3]) {
        const targetAgent = positional[2];
        const prompt = positional.slice(3).join(' ');
        const res = await orchestrator.processUserRequest({
          prompt,
          overrideAgent: targetAgent,
        });
        return {
          exitCode: 0,
          stdout: jsonOutput ? JSON.stringify(res, null, 2) : res.responseText,
        };
      }
      if (sub === 'delegate' && positional[2] && positional[3] && positional[4]) {
        const fromAgent = positional[2];
        const toAgent = positional[3];
        const objective = positional.slice(4).join(' ');
        const env = orchestrator.instructions.createDelegationEnvelope({
          parentSessionId: orchestrator.getActiveSession().id,
          requestedBy: fromAgent,
          assignedTo: toAgent,
          role: 'Backend Engineer' as WorkerRoleName,
          objective,
          scope: 'Workspace delegation',
          allowedPaths: ['.'],
          permissions: orchestrator.permissions.getMode(),
        });
        const outcome = await orchestrator.executeDelegatedEnvelope(env);
        return {
          exitCode: 0,
          stdout: jsonOutput
            ? JSON.stringify({ envelope: env, outcome }, null, 2)
            : `Delegated task ${env.task_id} (${fromAgent} -> ${toAgent}): status=${outcome.status}\n${outcome.summary}`,
        };
      }
      if (sub === 'cancel' && positional[2]) {
        const taskId = positional[2];
        let cancelled = orchestrator.cancelActiveTask(taskId);
        if (!cancelled) {
          const tracked = orchestrator.memory.getActiveRun(taskId);
          if (tracked && tracked.status === 'running') {
            if (tracked.pid > 0 && tracked.pid !== process.pid) {
              try {
                process.kill(-tracked.pid, 'SIGTERM');
                cancelled = true;
              } catch {
                try {
                  process.kill(tracked.pid, 'SIGTERM');
                  cancelled = true;
                } catch {
                  // Process already exited
                }
              }
            }
            orchestrator.memory.updateActiveRunStatus(taskId, 'cancelled');
            orchestrator.memory.transitionTaskState(taskId, 'CANCELLED', 'Cancelled via shellgpt agent cancel');
            cancelled = true;
          }
        }
        return {
          exitCode: 0,
          stdout: cancelled ? `Cancelled task ${taskId}.` : `Task ${taskId} is not active.`,
        };
      }
      if (sub === 'logs') {
        const logs = orchestrator.telemetry.getRecentLogs(50);
        return {
          exitCode: 0,
          stdout: jsonOutput
            ? JSON.stringify(logs, null, 2)
            : logs.map((l) => `[${l.timestamp}] [${l.level}] [${l.component}] ${l.message}`).join('\n'),
        };
      }
    }

    if (cmd === 'team') {
      const subCmd = sub || '';
      if (['status', 'roles', 'pause', 'resume', 'cancel', 'reprioritize', 'modify'].includes(subCmd)) {
        const slashRes = await tui.handleSlashCommand(`/${positional.join(' ')}`);
        return { exitCode: 0, stdout: slashRes.output };
      }
      const modes = ['solo', 'pair', 'full', 'review', 'redteam', 'auto'] as const;
      const explicitMode = modes.includes(subCmd as (typeof modes)[number])
        ? (subCmd as (typeof modes)[number])
        : undefined;
      const objective = (explicitMode ? positional.slice(2) : positional.slice(1)).join(' ').trim();
      if (!objective) {
        return {
          exitCode: 1,
          stdout: '',
          stderr: 'Usage: shellgpt team [solo|pair|full|review|redteam|auto] <objective>',
        };
      }
      const teamRes = await orchestrator.runAutonomousTeam(objective, {
        teamMode: explicitMode || 'auto',
      });
      return {
        exitCode: 0,
        stdout: jsonOutput
          ? JSON.stringify(teamRes, null, 2)
          : `Autonomous team (${teamRes.teamModeSelected}: ${teamRes.activatedRoles.join(', ')}) finished: allVerified=${teamRes.allVerified}, outcomes=${teamRes.outcomes.length}`,
      };
    }

    if (cmd === 'mcp') {
      if (sub === 'server') {
        await orchestrator.mcpServer.serveStdio();
        await new Promise<void>((resolve) => {
          const done = () => {
            process.stdin.off('end', done);
            process.stdin.off('close', done);
            process.off('SIGINT', done);
            process.off('SIGTERM', done);
            resolve();
          };
          process.stdin.once('end', done);
          process.stdin.once('close', done);
          process.once('SIGINT', done);
          process.once('SIGTERM', done);
          process.stdin.resume();
        });
        return { exitCode: 0, stdout: '' };
      }
      const slashRes = await tui.handleSlashCommand(`/mcp ${positional.slice(1).join(' ')}`);
      return { exitCode: 0, stdout: slashRes.output };
    }

    if (cmd === 'hermes') {
      const slashRes = await tui.handleSlashCommand(`/hermes ${positional.slice(1).join(' ')}`);
      return { exitCode: 0, stdout: slashRes.output };
    }

    if (cmd === 'status') {
      return { exitCode: 0, stdout: await tui.renderDashboardFrame() };
    }

    if (cmd === 'rea') {
      const slashRes = await tui.handleSlashCommand(`/rea ${positional.slice(1).join(' ')}`);
      return { exitCode: 0, stdout: slashRes.output };
    }

    if (cmd === 'session') {
      if (sub === 'list' || !sub) {
        const sessions = orchestrator.memory.listSessions();
        return {
          exitCode: 0,
          stdout: jsonOutput
            ? JSON.stringify(sessions, null, 2)
            : sessions
                .map((s) => `${s.id} | ${s.title} | agent=${s.primaryAgent} | updated=${s.updatedAt}`)
                .join('\n'),
        };
      }
      if (sub === 'new') {
        const title = positional.slice(2).join(' ') || 'New ShellGPT Session';
        const created = orchestrator.memory.createSession({ title });
        orchestrator.setActiveSession(created);
        return {
          exitCode: 0,
          stdout: jsonOutput
            ? JSON.stringify(created, null, 2)
            : `Created session ${created.id} (${created.title}).`,
        };
      }
      if (sub === 'rename' && positional[2] && positional[3]) {
        const newTitle = positional.slice(3).join(' ');
        const ok = orchestrator.memory.renameSession(positional[2], newTitle);
        return {
          exitCode: ok ? 0 : 1,
          stdout: ok ? `Renamed session ${positional[2]} to "${newTitle}".` : '',
          stderr: ok ? undefined : `Session "${positional[2]}" not found.`,
        };
      }
      if (sub === 'search' && positional[2]) {
        const query = positional.slice(2).join(' ');
        const hits = orchestrator.memory.searchHistory(query);
        return {
          exitCode: 0,
          stdout: jsonOutput
            ? JSON.stringify(hits, null, 2)
            : hits.map((m) => `[${m.sessionId}] (${m.role}) ${m.content}`).join('\n') ||
              `No messages matched "${query}".`,
        };
      }
      if (sub === 'resume' && positional[2]) {
        const sess = orchestrator.memory.getSession(positional[2]);
        if (!sess) return { exitCode: 1, stdout: '', stderr: `Session "${positional[2]}" not found.` };
        orchestrator.setActiveSession(sess);
        return { exitCode: 0, stdout: `Resumed session ${sess.id} (${sess.title}).` };
      }
      if (sub === 'fork' && positional[2]) {
        const forked = orchestrator.memory.forkSession(positional[2], positional[3]);
        if (!forked) return { exitCode: 1, stdout: '', stderr: `Session "${positional[2]}" not found.` };
        return {
          exitCode: 0,
          stdout: jsonOutput ? JSON.stringify(forked, null, 2) : `Forked session -> ${forked.id} (${forked.title}).`,
        };
      }
      if (sub === 'export' && positional[2]) {
        const fmt = positional[3] || 'json';
        const out =
          fmt === 'md' || fmt === 'markdown'
            ? orchestrator.memory.exportSessionMarkdown(positional[2])
            : orchestrator.memory.exportSessionJson(positional[2]);
        return { exitCode: 0, stdout: out };
      }
      if (sub === 'delete' && positional[2]) {
        const ok = orchestrator.memory.deleteSession(positional[2]);
        return {
          exitCode: ok ? 0 : 1,
          stdout: ok ? `Deleted session ${positional[2]}.` : '',
          stderr: ok ? undefined : `Session "${positional[2]}" not found.`,
        };
      }
    }

    if (cmd === 'diff') {
      return { exitCode: 0, stdout: orchestrator.toolkit.gitDiff(positional[1]) || '(no diff)' };
    }

    if (cmd === 'edit') {
      const [, file, target, replacement] = positional;
      if (!file || target === undefined || replacement === undefined) {
        return {
          exitCode: 1,
          stdout: '',
          stderr: 'Usage: shellgpt edit <file> <target> <replacement>',
        };
      }
      const res = await orchestrator.toolkit.editFile(file, target, replacement, {
        sessionId: orchestrator.getActiveSession().id,
      });
      return {
        exitCode: 0,
        stdout: `Edited ${res.path} (${res.replacements} replacement(s), checkpoint=${res.checkpointId}).\n${res.diffPreview}`,
      };
    }

    if (cmd === 'review') {
      const diffText = orchestrator.toolkit.gitDiff(positional[1]);
      const status = orchestrator.toolkit.gitStatus();
      const mergeCheck = orchestrator.toolkit.gitValidateMerge();
      const latestTests = orchestrator.memory.getTestResults(orchestrator.getActiveSession().id);
      const changedFiles = Array.from(new Set([...status.modified, ...status.staged, ...status.untracked]));
      const findings: string[] = [];
      for (const rel of changedFiles.slice(0, 40)) {
        try {
          const content = orchestrator.permissions.safeReadFileSync(path.join(workspaceDir, rel), 256 * 1024).toString('utf8');
          if (/(?:sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})/.test(content)) {
            findings.push(`Potential secret literal in ${rel}`);
          }
          if (/\beval\s*\(|new Function\s*\(/.test(content)) {
            findings.push(`Dynamic code evaluation pattern in ${rel}`);
          }
        } catch {
          // Ignore unreadable or protected files
        }
      }
      if (mergeCheck.hasConflictMarkers) {
        findings.push(mergeCheck.diagnostic);
      }
      if (latestTests.length === 0) {
        findings.push('No verification test runs recorded in active session yet.');
      } else if (latestTests.some((t) => !t.passed)) {
        findings.push('One or more recorded session test runs failed.');
      }
      const summaryObj = {
        branch: status.branch,
        headCommit: status.headCommit || 'HEAD',
        modifiedFiles: status.modified,
        untrackedFiles: status.untracked,
        diffBytes: diffText.length,
        hasConflictMarkers: mergeCheck.hasConflictMarkers,
        findings,
      };
      return {
        exitCode: 0,
        stdout: jsonOutput
          ? JSON.stringify(summaryObj, null, 2)
          : [
              `# ShellGPT Code & Security Review`,
              `- **Branch**: \`${status.branch}\` (${status.headCommit || 'HEAD'})`,
              `- **Changed Files**: ${changedFiles.join(', ') || 'none'}`,
              `- **Diff Bytes**: ${diffText.length}`,
              `- **Merge Conflicts**: ${mergeCheck.hasConflictMarkers ? mergeCheck.diagnostic : 'none'}`,
              `- **Automated Findings (${findings.length})**:`,
              ...(findings.length > 0 ? findings.map((f) => `  - ${f}`) : ['  - No automated static findings detected.']),
            ].join('\n'),
      };
    }

    if (cmd === 'test') {
      const testCmd = positional.slice(1).join(' ') || 'npm test';
      const res = await orchestrator.toolkit.runCommand(testCmd);
      return {
        exitCode: res.exitCode ?? 1,
        stdout: res.stdout,
        stderr: res.stderr,
      };
    }

    if (cmd === 'build') {
      const buildCmd = positional.slice(1).join(' ') || 'npm run build';
      const res = await orchestrator.toolkit.runCommand(buildCmd);
      return {
        exitCode: res.exitCode ?? 1,
        stdout: res.stdout,
        stderr: res.stderr,
      };
    }

    if (cmd === 'verify') {
      if (sub === 'live') {
        const rest = positional.slice(2);
        const runtimes: SupportedRuntimeId[] = [];
        const providers: string[] = [];
        let maxCostUsd: number | undefined;
        let timeoutMs: number | undefined;
        let liveWs: string | undefined;
        let exportPath: string | undefined;
        let dryRun = false;
        let approved = false;

        for (let i = 0; i < rest.length; i++) {
          const tok = rest[i];
          if (tok === '--dry-run') dryRun = true;
          else if (tok === '--yes') approved = true;
          else if (tok === '--runtime' && rest[i + 1]) {
            for (const rt of rest[++i].split(',').map((s) => s.trim())) {
              if (rt === 'all') {
                runtimes.push('antigravity', 'codex', 'hermes', 'rea');
              } else if (['antigravity', 'codex', 'hermes', 'claude', 'rea'].includes(rt)) {
                runtimes.push(rt as SupportedRuntimeId);
              }
            }
          } else if (tok === '--provider' && rest[i + 1]) {
            providers.push(...rest[++i].split(',').map((s) => s.trim()).filter(Boolean));
          } else if (tok === '--max-cost' && rest[i + 1]) {
            maxCostUsd = Number(rest[++i]);
          } else if (tok === '--timeout' && rest[i + 1]) {
            timeoutMs = Number(rest[++i]);
          } else if (tok === '--workspace' && rest[i + 1]) {
            liveWs = path.resolve(rest[++i]);
          } else if (tok === '--export' && rest[i + 1]) {
            exportPath = rest[++i];
          }
        }

        const report = await runLiveAcceptance(orchestrator, {
          runtimes: runtimes.length > 0 ? Array.from(new Set(runtimes)) : undefined,
          providers: providers.length > 0 ? providers : undefined,
          maxCostUsd: Number.isFinite(maxCostUsd) ? maxCostUsd : undefined,
          timeoutMs: Number.isFinite(timeoutMs) ? timeoutMs : undefined,
          workspaceDir: liveWs,
          dryRun,
          approved,
          exportPath,
        });
        const exitCode =
          report.status === 'approval_required' || report.summary.failed > 0 ? 1 : 0;
        return {
          exitCode,
          stdout: jsonOutput
            ? JSON.stringify(report, null, 2)
            : [
                `# ShellGPT Live Verification (${report.status})`,
                `- External Services: ${report.disclosure.externalServices.join(', ')}`,
                `- Max Cost Limit: $${report.disclosure.estimatedMaxCostUsd.toFixed(2)} | Timeout: ${report.disclosure.timeoutMs}ms`,
                `- Disposable Workspace: ${report.disclosure.disposableWorkspace}`,
                `- Files To Create: ${report.disclosure.filesToCreate.join(', ')}`,
                `- Summary: passed=${report.summary.passed}, failed=${report.summary.failed}, blocked=${report.summary.blocked}, skipped=${report.summary.skipped}`,
                ...report.results.map((r) => `- **${r.target}** (${r.kind}): ${r.status} — ${r.diagnostic}`),
                ...(report.exportedEvidencePath ? [`- Exported Redacted Evidence: ${report.exportedEvidencePath}`] : []),
                `- Diagnostic: ${report.diagnostic}`,
              ].join('\n'),
        };
      }

      const testCommand = positional.slice(1).join(' ') || undefined;
      const res = await orchestrator.toolkit.runVerificationPipeline({
        sessionId: orchestrator.getActiveSession().id,
        testCommand,
      });
      return {
        exitCode: res.verified ? 0 : 1,
        stdout: JSON.stringify(res, null, 2),
      };
    }

    if (cmd === 'index') {
      if (!sub || sub === 'status') {
        const st = orchestrator.repoIndex.status();
        return {
          exitCode: 0,
          stdout: jsonOutput
            ? JSON.stringify(st, null, 2)
            : st.exists
              ? `Index: ${st.indexPath}\nFiles: ${st.fileCount} (stale=${st.staleCount})\nBuilt: ${st.builtAt}`
              : 'Repository index not built. Run `shellgpt index build`.',
        };
      }
      if (sub === 'build' || sub === 'refresh') {
        const force = argv.includes('--force');
        const summary = orchestrator.repoIndex.build({ force });
        return {
          exitCode: 0,
          stdout: jsonOutput
            ? JSON.stringify(summary, null, 2)
            : `Indexed ${summary.fileCount} files (${summary.indexedCount} updated, ${summary.reusedCount} reused, ${summary.removedCount} removed) in ${summary.durationMs}ms.`,
        };
      }
      if (sub === 'search') {
        const query = positional.slice(2).join(' ').trim();
        if (!query) {
          return { exitCode: 1, stdout: '', stderr: 'Usage: shellgpt index search <query>' };
        }
        const hits = orchestrator.repoIndex.search(query, 15);
        return {
          exitCode: 0,
          stdout: jsonOutput
            ? JSON.stringify(hits, null, 2)
            : hits.map((h) => `${h.path} (score=${h.score}, symbols=${h.matchedSymbols.join(',') || 'none'})`).join('\n') ||
              `No matches for "${query}".`,
        };
      }
      if (sub === 'clear') {
        const cleared = orchestrator.repoIndex.clear();
        return {
          exitCode: 0,
          stdout: jsonOutput ? JSON.stringify({ cleared }, null, 2) : cleared ? 'Repository index cleared.' : 'No repository index existed.',
        };
      }
      return {
        exitCode: 1,
        stdout: '',
        stderr: `Unknown index subcommand "${sub}". Use: build | status | search | refresh | clear`,
      };
    }

    if (cmd === 'fix') {
      const errText = positional.slice(1).join(' ') || 'Unknown error';
      const classified = classifyExecutionError(errText);
      return {
        exitCode: 0,
        stdout: jsonOutput
          ? JSON.stringify(classified, null, 2)
          : `Self-Healing Diagnosis:\n- Classification: ${classified.classification}\n- Diagnosis: ${classified.diagnosis}`,
      };
    }

    if (cmd === 'undo') {
      const slashRes = await tui.handleSlashCommand(`/undo ${positional[1] || ''}`);
      return { exitCode: 0, stdout: slashRes.output };
    }

    if (cmd === 'config') {
      return {
        exitCode: 0,
        stdout: JSON.stringify(orchestrator.configManager.getEffectiveRedacted(), null, 2),
      };
    }

    if (cmd === 'secret') {
      if (sub === 'set' && positional[2] && positional[3] !== undefined) {
        orchestrator.configManager.secrets.setSecret(positional[2], positional[3]);
        return { exitCode: 0, stdout: `Stored encrypted secret "${positional[2]}".` };
      }
      if (sub === 'delete' && positional[2]) {
        const removed = orchestrator.configManager.secrets.deleteSecret(positional[2]);
        return { exitCode: removed ? 0 : 1, stdout: removed ? `Deleted secret "${positional[2]}".` : `Secret "${positional[2]}" not found.` };
      }
      const keys = orchestrator.configManager.secrets.listSecretKeys();
      return {
        exitCode: 0,
        stdout: jsonOutput ? JSON.stringify(keys, null, 2) : (keys.length > 0 ? keys.join('\n') : 'No secrets stored.'),
      };
    }

    if (cmd === 'memory' || cmd === 'remember' || cmd === 'output-style') {
      const slashRes = await tui.handleSlashCommand(`/${positional.join(' ')}`);
      return { exitCode: 0, stdout: slashRes.output };
    }

    if (cmd === 'plugins' && sub === 'marketplace' && jsonOutput) {
      const compatMode = orchestrator.configManager.get().compatibility.mode;
      const homeDir = path.dirname(orchestrator.configManager.getGlobalConfigDir());
      const { discoverMarketplacePlugins } = await import('../../../packages/claude-compat/src/index.ts');
      const entries = discoverMarketplacePlugins(orchestrator.workspaceDir, homeDir, compatMode);
      return { exitCode: 0, stdout: JSON.stringify(entries, null, 2) };
    }

    if (cmd === 'skills' || cmd === 'plugins' || cmd === 'plugin' || cmd === 'hooks' || cmd === 'permissions' || cmd === 'security' || cmd === 'redteam') {
      const slashRes = await tui.handleSlashCommand(`/${positional.join(' ')}`);
      return { exitCode: 0, stdout: slashRes.output };
    }

    if (cmd === 'logs') {
      const componentFilter = sub && sub !== 'all' ? sub : undefined;
      const logs = orchestrator.telemetry.getRecentLogs(50, componentFilter);
      return {
        exitCode: 0,
        stdout: jsonOutput
          ? JSON.stringify(logs, null, 2)
          : logs.map((l) => `[${l.timestamp}] [${l.level}] [${l.component}] ${l.message}`).join('\n'),
      };
    }

    if (cmd === 'diagnostics') {
      if (!sub || sub === 'export') {
        const exp = await orchestrator.exportRedactedDiagnostics(positional[2]);
        return {
          exitCode: 0,
          stdout: jsonOutput
            ? JSON.stringify(exp, null, 2)
            : `Exported redacted diagnostics bundle to ${exp.outPath}`,
        };
      }
      return {
        exitCode: 1,
        stdout: '',
        stderr: 'Usage: shellgpt diagnostics export [outPath]',
      };
    }

    if (cmd === 'palette') {
      const q = positional.slice(1).join(' ').trim();
      const cats = tui.palette.getCategories();
      const entries = q ? tui.palette.search(q, 20) : tui.palette.list();
      return {
        exitCode: 0,
        stdout: jsonOutput
          ? JSON.stringify({ categories: cats, entries }, null, 2)
          : tui.palette.formatMarkdown(q || undefined),
      };
    }

    if (cmd === 'benchmark') {
      const cat = (sub || 'all') as BenchmarkCategory;
      if (!['all', 'startup', 'routing', 'tools'].includes(cat)) {
        return {
          exitCode: 1,
          stdout: '',
          stderr: 'Usage: shellgpt benchmark [startup|routing|tools]',
        };
      }
      const report = await runBenchmarks({ category: cat });
      return {
        exitCode: 0,
        stdout: jsonOutput
          ? JSON.stringify(report, null, 2)
          : [
              `# ShellGPT Benchmark (${report.category})`,
              `Platform: ${report.platform}/${report.arch} | Node: ${report.nodeVersion}`,
              ...report.metrics.map(
                (m) => `- ${m.name} [${m.category}]: avg=${m.avgMs}ms (min=${m.minMs}ms, max=${m.maxMs}ms, iters=${m.iterations})`,
              ),
            ].join('\n'),
      };
    }

    if (cmd === 'usage') {
      const summary = orchestrator.telemetry.getDashboardSummary();
      return {
        exitCode: 0,
        stdout: JSON.stringify(summary, null, 2),
      };
    }

    if (cmd === 'update') {
      let gitHead = 'unknown';
      try {
        gitHead = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
          cwd: workspaceDir,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
      } catch {
        gitHead = 'non-git';
      }
      const [agy, codex, hermes] = await Promise.all([
        orchestrator.antigravity.getStatus(),
        orchestrator.codex.getStatus(),
        orchestrator.hermes.getStatus(),
      ]);
      const statusPayload = {
        shellgptVersion: SHELLGPT_VERSION,
        gitCommit: gitHead,
        remoteCheck: 'offline-local-status',
        runtimes: {
          antigravity: agy.version || (agy.installed ? 'installed' : 'not-installed'),
          codex: codex.version || (codex.installed ? 'installed' : 'not-installed'),
          hermes: hermes.version || (hermes.installed ? 'installed' : 'not-installed'),
          rea: orchestrator.rea.detectBinary().version || 'not-installed',
        },
      };
      return {
        exitCode: 0,
        stdout: jsonOutput
          ? JSON.stringify(statusPayload, null, 2)
          : `ShellGPT v${SHELLGPT_VERSION} (commit=${gitHead}; remote registry not queried in offline mode).\n- Antigravity: ${statusPayload.runtimes.antigravity}\n- Codex: ${statusPayload.runtimes.codex}\n- Hermes: ${statusPayload.runtimes.hermes}\n- REA: ${statusPayload.runtimes.rea}`,
      };
    }

    if (cmd === 'service') {
      const tokenPath = path.join(workspaceDir, '.shellgpt', 'service.token');
      const socketPath = path.join(workspaceDir, '.shellgpt', 'service.sock');
      if (!sub || sub === 'status') {
        const hasToken = fs.existsSync(tokenPath);
        const hasSocket = fs.existsSync(socketPath);
        const payload = {
          workspaceDir,
          tokenConfigured: hasToken,
          tokenPath,
          unixSocketExists: hasSocket,
          socketPath,
          mode: hasSocket ? 'running-or-stale-socket' : 'stopped',
        };
        return {
          exitCode: 0,
          stdout: jsonOutput
            ? JSON.stringify(payload, null, 2)
            : `Local Service: mode=${payload.mode}, socket=${socketPath}, tokenFile=${hasToken ? 'present' : 'absent'}`,
        };
      }
      if (sub === 'token') {
        return {
          exitCode: 0,
          stdout: fs.existsSync(tokenPath)
            ? `Token path exists (${tokenPath}); secret value redacted in CLI output.`
            : 'No service.token generated yet. Start local service first.',
        };
      }
      if (sub === 'start') {
        const { ShellGPTLocalService } = await import('@shellgpt/local-service');
        const portFlagIdx = args.indexOf('--port');
        const port = portFlagIdx >= 0 ? Number.parseInt(args[portFlagIdx + 1] || '0', 10) || 0 : 0;
        const enableWeb = args.includes('--web');
        const svc = new ShellGPTLocalService({
          orchestrator,
          host: '127.0.0.1',
          port,
          unixSocketPath: process.platform !== 'win32' ? socketPath : undefined,
          enableWebDashboard: enableWeb,
        });
        const info = await svc.start();
        if (args.includes('--once')) {
          await svc.stop();
          return {
            exitCode: 0,
            stdout: jsonOutput ? JSON.stringify(info, null, 2) : `Local service smoke start/stop OK at ${info.baseUrl}`,
          };
        }
        process.stdout.write(
          JSON.stringify({ status: 'listening', ...info }, null, 2) + '\n',
        );
        await new Promise<void>((resolve) => {
          const onSig = () => {
            process.off('SIGINT', onSig);
            process.off('SIGTERM', onSig);
            resolve();
          };
          process.on('SIGINT', onSig);
          process.on('SIGTERM', onSig);
        });
        await svc.stop();
        return { exitCode: 0, stdout: 'Local service stopped.' };
      }
      return {
        exitCode: 1,
        stdout: '',
        stderr: 'Usage: shellgpt service [status | start [--port <n>] [--web] [--once] | token]',
      };
    }

    return {
      exitCode: 1,
      stdout: '',
      stderr: `Unknown command "${cmd}". Run \`shellgpt help\` for usage.`,
    };
  } finally {
    await orchestrator.shutdown();
  }
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  try {
    const res = await runCli(argv);
    if (res.stdout) {
      const isPlainOrJson =
        !process.stdout.isTTY ||
        res.stdout.startsWith('{') ||
        res.stdout.startsWith('[') ||
        res.stdout.startsWith('ShellGPT v');
      let formatted = res.stdout;
      if (!isPlainOrJson) {
        const { renderTerminalMarkdown, THEMES } = await import('./tui.ts');
        const activeTheme = process.env.NO_COLOR ? THEMES.accessible : THEMES.dark;
        formatted = renderTerminalMarkdown(res.stdout, activeTheme);
      }
      process.stdout.write(formatted + '\n');
    }
    if (res.stderr) {
      process.stderr.write(res.stderr + '\n');
    }
    process.exitCode = res.exitCode;
  } catch (err) {
    process.stderr.write(`Fatal error: ${(err as Error).message}\n`);
    process.exitCode = 1;
  }
}

// Execute when invoked directly as CLI entrypoint
if (import.meta.url === `file://${process.argv[1]}`) {
  void main(process.argv.slice(2));
}
