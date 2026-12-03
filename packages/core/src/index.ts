import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { EventEmitter } from 'node:events';
import {
  CanonicalContextEngine,
  type CanonicalContextEnvelope,
} from './context-engine.ts';
import { resolveOutputStyleInstructions } from '../../claude-compat/src/index.ts';
export * from './context-engine.ts';
export * from './benchmark.ts';
export * from './live-verify.ts';
export type { TeamExecutionMode, TeamControlSnapshot } from '@shellgpt/agents';
import {
  ConfigManager,
  type ExecutionMode,
  type PermissionMode,
  resolveAsemproticConfig,
} from '@shellgpt/config';
import { TelemetryManager } from '@shellgpt/telemetry';
import {
  PermissionEngine,
  sanitizeUntrustedContent,
} from '@shellgpt/permissions';
import {
  MemoryManager,
  type SessionRecord,
  type NeutralContextTransferSummary,
  type TaskPlanStep,
  type PersistedTaskRecord,
  type PersistedTaskState,
} from '@shellgpt/memory';
import { CodingToolkit, NATIVE_TOOL_SCHEMAS, RepoIndex } from '@shellgpt/tools';
import { McpManager } from '@shellgpt/mcp';
import { ReaIntegration } from '@shellgpt/rea';
import { ProviderGateway, type ModelProvider, type ChatMessage } from '@shellgpt/providers';
import {
  classifyPromptTaskType,
  RoutingStrategySchema,
  type RoutingExplanation,
  type RoutingTaskType,
  type DataClassification,
} from '@shellgpt/router';
import { AntigravityAdapter } from '@shellgpt/adapters-antigravity';
import { CodexAdapter } from '@shellgpt/adapters-codex';
import { ClaudeAdapter } from '@shellgpt/adapters-claude';
import { HermesAdapter } from '@shellgpt/adapters-hermes';
import {
  HermesCompatibilityBridge,
  BUILTIN_TOOLSETS,
  ScheduleManager,
  MessagingGatewayRegistry,
  type ToolsetProfileName,
} from '@shellgpt/hermes-bridge';
import { ShellGPTMcpServer } from '@shellgpt/mcp-server';
import {
  InstructionBridge,
  ParallelTaskScheduler,
  DelegationSafetyGuard,
  RuntimeCapabilityRegistry,
  SetupManager,
  AgentTeamCoordinator,
  type AgentTeamSpec,
  type AgentTeamResult,
  type TeamExecutionMode,
  type TeamControlSnapshot,
  TEAM_ROLE_ALIASES,
  DELEGATE_TO_AGENT_TOOL_DEFINITION,
  BUILTIN_WORKER_ROLES,
  type SupportedRuntimeId,
  type WorkerRoleName,
  type CanonicalTaskEnvelope,
  type TaskExecutionOutcome,
  type AgentCapabilityDescriptor,
  type AgentEvent,
  type AgentTask,
  type TaskState,
} from '@shellgpt/agents';
import { SkillManager } from '@shellgpt/skills';
import { HookEngine } from '@shellgpt/hooks';
import { PluginManager } from '@shellgpt/plugins';

export type ControllerMode =
  | 'MODE_A_CUSTOM_API'
  | 'MODE_B_ANTIGRAVITY_PRIMARY'
  | 'MODE_C_CODEX_PRIMARY'
  | 'MODE_D_LOCAL_RECOVERY'
  | 'MODE_E_HERMES_PRIMARY'
  | 'SETUP_REQUIRED';

export type LifecycleStage =
  | 'ACCEPT_REQUEST'
  | 'LOAD_SESSION_CONTEXT'
  | 'RESOLVE_INSTRUCTIONS'
  | 'SELECT_CONTROLLER'
  | 'ANALYZE_INTENT'
  | 'INSPECT_REPOSITORY'
  | 'BUILD_TASK_PLAN'
  | 'SELECT_TOOLS_AND_AGENTS'
  | 'REQUEST_PERMISSIONS'
  | 'EXECUTE'
  | 'COLLECT_OUTPUTS'
  | 'VALIDATE_CHANGES'
  | 'HANDLE_RECOVERABLE_FAILURES'
  | 'RUN_TESTS'
  | 'SUMMARIZE_VERIFIED_RESULTS'
  | 'PERSIST_SESSION'
  | 'RETURN_RESPONSE';

export interface RouteDecision {
  mode: ControllerMode;
  primaryBrain: string; // 'custom-api:<id>' | 'antigravity' | 'codex' | 'local:<id>' | 'none'
  activeModel: string;
  supportingAgents: string[];
  priorityTierUsed: number;
  reason: string;
  reducedCapabilityWarning?: string;
  setupInstructions?: string[];
  routingExplanation?: RoutingExplanation;
}

export interface CircuitBreakerState {
  targetId: string;
  failures: number;
  isOpen: boolean;
  openedAt?: number;
  lastError?: string;
}

export type ErrorClassification =
  | 'missing_dependency'
  | 'typescript_compile_error'
  | 'broken_import'
  | 'invalid_config'
  | 'test_failure'
  | 'file_permission_error'
  | 'provider_connection_failure'
  | 'mcp_process_failure'
  | 'tool_timeout'
  | 'agent_crash'
  | 'conflicting_patch'
  | 'unknown_error';

export interface SelfHealingReport {
  detected: boolean;
  classification: ErrorClassification;
  diagnosis: string;
  attemptsUsed: number;
  maxAttempts: number;
  fixedAndVerified: boolean;
  verificationEvidence: string;
  actionsTaken: string[];
  repairPlan?: string[];
  approvalRequired?: boolean;
  approvalGranted?: boolean;
}

export interface OrchestrationResponse {
  requestId: string;
  sessionId: string;
  executionMode: ExecutionMode;
  route: RouteDecision;
  lifecycleLog: Array<{ stage: LifecycleStage; timestamp: string; detail: string }>;
  planSteps: TaskPlanStep[];
  delegatedOutcomes: TaskExecutionOutcome[];
  contextTransfer?: NeutralContextTransferSummary;
  selfHealing?: SelfHealingReport;
  responseText: string;
  verified: boolean;
  diagnostics: string[];
}

export function isNonRetryableError(errorMessage: string): boolean {
  return /\b(?:401|403|invalid[_ ]api[_ ]key|unauthorized|permission[_ ]denied|authentication[_ ]error|quota[_ ]exceeded)\b/i.test(
    errorMessage,
  );
}

export function classifyExecutionError(errorText: string): {
  classification: ErrorClassification;
  diagnosis: string;
  suggestedFixCommand?: string;
} {
  if (/Cannot find module|MODULE_NOT_FOUND|No module named/i.test(errorText)) {
    return {
      classification: 'missing_dependency',
      diagnosis: 'Required package or module could not be resolved.',
    };
  }
  if (/TS\d{4}:|Type '.*' is not assignable to type/i.test(errorText)) {
    return {
      classification: 'typescript_compile_error',
      diagnosis: 'TypeScript type check or compilation failure detected.',
    };
  }
  if (/SyntaxError: Cannot use import statement|Named export .* not found/i.test(errorText)) {
    return {
      classification: 'broken_import',
      diagnosis: 'ESM/CJS import path or export mismatch.',
    };
  }
  if (/ZodError|Invalid configuration|YAMLParseError/i.test(errorText)) {
    return {
      classification: 'invalid_config',
      diagnosis: 'Configuration schema validation failure.',
    };
  }
  if (/AssertionError|FAIL |test failed/i.test(errorText)) {
    return {
      classification: 'test_failure',
      diagnosis: 'Automated unit or integration test assertion failed.',
    };
  }
  if (/EACCES|EPERM|Permission denied|read-only file system/i.test(errorText)) {
    return {
      classification: 'file_permission_error',
      diagnosis: 'Filesystem permission or sandbox boundary restriction encountered.',
    };
  }
  if (/ECONNREFUSED|ENOTFOUND|HTTP 502|HTTP 503|Unable to reach/i.test(errorText)) {
    return {
      classification: 'provider_connection_failure',
      diagnosis: 'Upstream model provider endpoint is unreachable.',
    };
  }
  if (/MCP|StdioClientTransport|Connection closed/i.test(errorText)) {
    return {
      classification: 'mcp_process_failure',
      diagnosis: 'MCP server process disconnected or failed health check.',
    };
  }
  if (/timed out|ETIMEDOUT|TimeoutExpired/i.test(errorText)) {
    return {
      classification: 'tool_timeout',
      diagnosis: 'Tool or agent execution exceeded configured timeout.',
    };
  }
  if (/Patch failed to apply|CONFLICT \(content\)/i.test(errorText)) {
    return {
      classification: 'conflicting_patch',
      diagnosis: 'Conflicting file edits or merge conflict detected.',
    };
  }
  if (/exited with code|SIGKILL|SIGTERM/i.test(errorText)) {
    return {
      classification: 'agent_crash',
      diagnosis: 'Child agent CLI process exited abnormally.',
    };
  }
  return {
    classification: 'unknown_error',
    diagnosis: errorText.slice(0, 200),
  };
}

export class ShellGPTOrchestrator extends EventEmitter {
  public readonly workspaceDir: string;
  public readonly configManager: ConfigManager;
  public readonly telemetry: TelemetryManager;
  public readonly permissions: PermissionEngine;
  public readonly memory: MemoryManager;
  public readonly toolkit: CodingToolkit;
  public readonly repoIndex: RepoIndex;
  public readonly mcp: McpManager;
  public readonly rea: ReaIntegration;
  public readonly providers: ProviderGateway;
  public readonly antigravity: AntigravityAdapter;
  public readonly codex: CodexAdapter;
  public readonly hermes: HermesAdapter;
  public readonly claude: ClaudeAdapter;
  public readonly hermesBridge: HermesCompatibilityBridge;
  public readonly mcpServer: ShellGPTMcpServer;
  public readonly instructions: InstructionBridge;
  public readonly skills: SkillManager;
  public readonly hooks: HookEngine;
  public readonly plugins: PluginManager;
  public readonly scheduler: ParallelTaskScheduler;
  public readonly delegationSafety: DelegationSafetyGuard;
  public readonly runtimeRegistry: RuntimeCapabilityRegistry;
  public readonly setupManager: SetupManager;
  public readonly contextEngine: CanonicalContextEngine;
  public readonly teamCoordinator: AgentTeamCoordinator;
  public readonly schedules: ScheduleManager;
  public readonly messagingGateways: MessagingGatewayRegistry;
  public readonly recoveredOrphanTasksCount: number;
  public readonly recoveredUncertainEffectsCount: number;

  private activeToolset: ToolsetProfileName = 'full';

  private readonly circuitBreakers = new Map<string, CircuitBreakerState>();
  private readonly activeAbortControllers = new Map<string, AbortController>();
  private activeSession: SessionRecord;

  constructor(workspaceDir: string = process.cwd(), customConfigPath?: string) {
    super();
    this.workspaceDir = workspaceDir;
    this.configManager = new ConfigManager(workspaceDir, customConfigPath);
    const cfg = this.configManager.get();

    this.telemetry = new TelemetryManager(workspaceDir, () =>
      this.configManager.secrets.getKnownSecrets(),
    );
    this.telemetry.configureOtlp({
      enabled: cfg.observability.otlpEnabled,
      endpoint: cfg.observability.otlpEndpoint,
    });
    this.permissions = new PermissionEngine(
      workspaceDir,
      cfg.general.defaultPermissionMode,
    );
    this.permissions.setNetworkPolicy(
      cfg.general.networkPolicy,
      cfg.general.allowedNetworkHosts,
    );
    this.memory = new MemoryManager(
      workspaceDir,
      cfg.memory.databasePath,
      () => this.configManager.secrets.getKnownSecrets(),
    );
    this.permissions.setAuditPersistCallback((entry) => {
      this.memory.recordPermissionDecision({
        sessionId: this.activeSession?.id || 'global',
        actor: entry.actor,
        category: entry.category,
        target: entry.target,
        decision: entry.decision,
        reason: entry.reason,
      });
    });
    this.toolkit = new CodingToolkit(workspaceDir, this.permissions, this.memory);
    this.repoIndex = new RepoIndex(workspaceDir, this.permissions);
    this.mcp = new McpManager(workspaceDir, this.permissions, this.telemetry);
    this.rea = new ReaIntegration(workspaceDir, this.mcp);
    if (cfg.mcp.reaEnabled) {
      this.rea.ensureRegisteredInMcp();
    }

    this.providers = new ProviderGateway(
      cfg.providers,
      this.configManager.secrets,
      cfg.credentialProfiles,
      cfg.routing.activeCredentialProfileId,
    );
    const persistedRouting = this.memory.getRoutingOutcomes(200);
    if (persistedRouting.length > 0) {
      this.providers.router.loadPersistedOutcomes(
        persistedRouting.map((o) => {
          const parsedStrategy = RoutingStrategySchema.safeParse(o.strategy);
          return {
            timestamp: o.timestamp,
            providerId: o.providerId,
            model: o.model,
            strategy: parsedStrategy.success ? parsedStrategy.data : 'priority',
            taskType: o.taskType,
            success: o.success,
            verified: o.verified,
            verificationSource: o.verificationSource,
            latencyMs: o.latencyMs,
            statusCode: o.statusCode,
            error: o.error,
          };
        }),
      );
    }
    this.configManager.onChange((updatedCfg) => {
      this.providers.syncProfiles(
        updatedCfg.providers,
        updatedCfg.credentialProfiles,
        updatedCfg.routing.activeCredentialProfileId,
      );
      this.instructions.setCompatibilityMode(updatedCfg.compatibility.mode);
      this.telemetry.configureOtlp({
        enabled: updatedCfg.observability.otlpEnabled,
        endpoint: updatedCfg.observability.otlpEndpoint,
      });
    });
    this.antigravity = new AntigravityAdapter({
      workspaceDir,
      binaryPath: cfg.agents.antigravity.binaryPath,
      defaultModel: cfg.agents.antigravity.defaultModel,
      permissions: this.permissions,
    });
    this.codex = new CodexAdapter({
      workspaceDir,
      binaryPath: cfg.agents.codex.binaryPath,
      defaultModel: cfg.agents.codex.defaultModel,
      permissions: this.permissions,
    });
    this.hermes = new HermesAdapter({
      workspaceDir,
      binaryPath: cfg.agents.hermes.binaryPath,
      defaultModel: cfg.agents.hermes.defaultModel,
      permissions: this.permissions,
    });
    this.claude = new ClaudeAdapter({
      enabled: cfg.agents.claude.enabled,
      workspaceDir,
      binaryPath: cfg.agents.claude.binaryPath,
      defaultModel: cfg.agents.claude.defaultModel,
      permissions: this.permissions,
    });
    this.hermesBridge = new HermesCompatibilityBridge(workspaceDir);
    this.schedules = new ScheduleManager(workspaceDir);
    this.messagingGateways = new MessagingGatewayRegistry(workspaceDir);

    this.instructions = new InstructionBridge(workspaceDir, '', cfg.compatibility.mode);
    this.skills = new SkillManager(workspaceDir, cfg.compatibility.mode);
    this.hooks = new HookEngine(workspaceDir, true, this.permissions);
    for (const [hookName, trustRecord] of Object.entries(cfg.trustedHooks || {})) {
      this.hooks.trustHookWithDigest(hookName, trustRecord.sha256);
    }
    this.plugins = new PluginManager(workspaceDir, cfg.plugins);
    this.plugins.ingestActivePlugins({
      skills: this.skills,
      hooks: this.hooks,
      mcp: this.mcp,
    });

    this.mcpServer = new ShellGPTMcpServer({
      workspaceDir,
      permissions: this.permissions,
      toolkit: this.toolkit,
      onDelegate: async (req) => {
        const requestedRole = (req.role || 'Backend Engineer') as WorkerRoleName;
        const env = this.instructions.createDelegationEnvelope({
          parentSessionId: this.activeSession.id,
          parentId: req.parent_task_id,
          requestedBy: 'mcp-client',
          assignedTo: req.target_agent,
          role: BUILTIN_WORKER_ROLES[requestedRole] ? requestedRole : 'Backend Engineer',
          objective: req.objective || req.task_description || '',
          scope: req.workspace || 'workspace',
          allowedPaths: req.allowed_paths?.length ? req.allowed_paths : ['.'],
          permissions: req.permissions || this.permissions.getMode(),
          validationCommands: req.verification_commands || [],
          timeoutMs: req.timeout,
          readOnly: req.permissions === 'read-only',
          depth: 1,
        });
        return this.executeDelegatedEnvelope(env);
      },
    });

    this.scheduler = new ParallelTaskScheduler({
      maxConcurrency: cfg.orchestration.maxParallelWorkers,
      useGitWorktrees: cfg.orchestration.gitWorktreeIsolation,
      toolkit: this.toolkit,
      onTaskSkipped: (task, reason) => {
        this.memory.transitionTaskState(task.task_id, 'CANCELLED', reason);
      },
    });
    this.delegationSafety = new DelegationSafetyGuard({
      maxDepth: 3,
      maxTasksPerSession: 30,
    });

    this.setupManager = new SetupManager(workspaceDir, this.permissions);
    this.contextEngine = new CanonicalContextEngine({
      workspaceDir,
      memory: this.memory,
      permissions: this.permissions,
      toolkit: this.toolkit,
      repoIndex: this.repoIndex,
    });
    this.teamCoordinator = new AgentTeamCoordinator(this.instructions, this.scheduler);
    this.runtimeRegistry = new RuntimeCapabilityRegistry(workspaceDir, this.permissions, [
      {
        runtimeId: 'antigravity',
        displayName: 'Google Antigravity',
        enabled: cfg.agents.antigravity.enabled,
        binaryHint: cfg.agents.antigravity.binaryPath || 'agy',
        extraCandidates: ['/home/codespace/.local/bin/agy', '/usr/local/bin/agy'],
        minVersion: '1.0.0',
        requiresNetwork: true,
        probe: async () => {
          const st = await this.antigravity.getStatus();
          return {
            installed: st.installed,
            authenticated: st.authenticated,
            version: st.version,
            binaryPath: st.binaryPath,
            protocolCompatible: st.installed ? st.supportsStreaming && st.supportsAcp : false,
            configurationAvailable: st.installed,
            sandboxCompatible: st.installed ? !st.sandboxIsolatedHome || st.authenticated : true,
            availableModels: st.availableModels,
            capabilities: ['planning', 'research', 'architecture', 'autonomous-implementation', 'rea', 'acp', 'stream-json'],
            diagnostic: st.diagnostic,
            remediation: st.authenticated
              ? []
              : [
                  st.sandboxIsolatedHome
                    ? 'Authenticate in host terminal (`agy acp --login`) or set writable ANTIGRAVITY_HOME.'
                    : 'Run `agy acp --login` to authenticate.',
                ],
          };
        },
      },
      {
        runtimeId: 'codex',
        displayName: 'OpenAI Codex',
        enabled: cfg.agents.codex.enabled,
        binaryHint: cfg.agents.codex.binaryPath || 'codex',
        extraCandidates: ['/home/codespace/.local/bin/codex', '/usr/local/bin/codex'],
        minVersion: '0.1.0',
        requiresNetwork: true,
        probe: async () => {
          const st = await this.codex.getStatus();
          return {
            installed: st.installed,
            authenticated: st.authenticated,
            version: st.version,
            binaryPath: st.binaryPath,
            symlinkPresent: st.symlinkPresent,
            symlinkTarget: st.symlinkTarget,
            protocolCompatible: st.installed ? st.supportsThreads && st.supportsStreaming : false,
            configurationAvailable: st.installed,
            sandboxCompatible: st.installed,
            availableModels: st.availableModels,
            capabilities: ['implementation', 'debugging', 'testing', 'refactoring', 'code-review', 'threads', ...(st.supportsAppServer ? ['app-server'] : [])],
            diagnostic: st.diagnostic,
            remediation: st.authenticated ? [] : ['Run `codex login` or configure OPENAI_API_KEY.'],
          };
        },
      },
      {
        runtimeId: 'hermes',
        displayName: 'Hermes Agent (ACP)',
        enabled: cfg.agents.hermes.enabled,
        binaryHint: cfg.agents.hermes.binaryPath || 'hermes',
        extraCandidates: ['hermes-acp'],
        minVersion: '0.1.0',
        requiresNetwork: true,
        probe: async () => {
          const st = await this.hermes.getStatus();
          const caps = await this.hermes.getCapabilities();
          return {
            installed: st.installed,
            authenticated: st.authenticated,
            version: st.version,
            binaryPath: st.binaryPath,
            protocolCompatible: st.installed ? st.transport === 'acp-stdio' : false,
            configurationAvailable: st.installed ? st.authenticated : false,
            sandboxCompatible: st.installed,
            availableModels: caps.supportedModels,
            capabilities: ['acp-stdio', 'session-load', 'permission-gating', 'coding', 'skills', 'memory'],
            diagnostic: st.diagnostic,
            remediation: st.installed && !st.authenticated ? ['Configure $HERMES_HOME/config.yaml or .env before launching Hermes ACP.'] : [],
          };
        },
      },
      {
        runtimeId: 'claude',
        displayName: 'Claude Code Adapter (Optional)',
        enabled: cfg.agents.claude.enabled,
        binaryHint: cfg.agents.claude.binaryPath || 'claude',
        extraCandidates: ['/home/codespace/.local/bin/claude', '/usr/local/bin/claude'],
        minVersion: '1.0.0',
        requiresNetwork: true,
        probe: async () => {
          const st = await this.claude.getStatus();
          return {
            installed: st.installed,
            authenticated: st.authenticated,
            version: st.version,
            binaryPath: st.binaryPath,
            symlinkPresent: st.symlinkPresent,
            symlinkTarget: st.symlinkTarget,
            protocolCompatible: st.installed,
            configurationAvailable: st.enabled,
            sandboxCompatible: st.installed,
            availableModels: [],
            capabilities: ['coding', 'review', 'stream-json'],
            diagnostic: st.diagnostic,
            remediation: st.enabled ? [] : ['Optional adapter disabled by default; enable via agents.claude.enabled=true only if needed.'],
          };
        },
      },
      {
        runtimeId: 'rea',
        displayName: 'REA Reverse-Engineering MCP',
        enabled: cfg.mcp.reaEnabled,
        binaryHint: process.env.REA_BIN || 'rea',
        extraCandidates: ['rea-agents'],
        minVersion: '0.1.0',
        requiresNetwork: false,
        probe: async () => {
          const bin = this.rea.detectBinary();
          const doc = await this.rea.runDoctor();
          const mcpStatus = this.mcp.getServerStatus('rea');
          return {
            installed: bin.installed,
            authenticated: bin.installed,
            version: bin.version,
            binaryPath: bin.binaryPath,
            protocolCompatible: bin.installed ? doc.mcpHealthy || Boolean(mcpStatus) : false,
            configurationAvailable: bin.installed && Boolean(mcpStatus?.trusted !== false),
            sandboxCompatible: bin.installed,
            availableModels: [],
            capabilities: doc.engines.filter((e) => e.available).flatMap((e) => e.capabilities),
            diagnostic: doc.diagnostic,
            remediation: bin.installed ? [] : ['Install rea-agents and approve the REA MCP server before authorized analysis.'],
          };
        },
      },
    ]);

    // Recover any orphaned tasks from an unexpected prior CLI exit (Phase 3 / V5 Durable Reconciliation)
    const recoveredTasks = this.memory.recoverOrphanedTasks(process.pid);
    this.recoveredOrphanTasksCount = recoveredTasks.length;
    this.recoveredUncertainEffectsCount = this.reconcileStartupEffects(recoveredTasks);

    // Clean up orphaned worktree directories left behind by dead processes
    const worktreesRoot = path.join(this.workspaceDir, '.shellgpt', 'worktrees');
    if (fs.existsSync(worktreesRoot)) {
      try {
        for (const entry of fs.readdirSync(worktreesRoot, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          const activeRun = this.memory.getActiveRun(entry.name);
          if (!activeRun || activeRun.status !== 'running') {
            this.toolkit.removeIsolatedWorktree(path.join(worktreesRoot, entry.name));
          }
        }
      } catch {
        // Best-effort orphaned worktree cleanup
      }
    }

    const existingSessions = this.memory.listSessions();
    this.activeSession =
      existingSessions[0] ||
      this.memory.createSession({
        title: 'ShellGPT Interactive Session',
        primaryAgent: cfg.routing.explicitAgent,
        activeModel: cfg.routing.activeModel || 'auto',
        executionMode: cfg.general.executionMode,
        permissionMode: cfg.general.defaultPermissionMode,
      });
  }

  public getActiveToolset(): ToolsetProfileName {
    return this.activeToolset;
  }

  public setActiveToolset(toolset: ToolsetProfileName): void {
    this.activeToolset = toolset;
  }

  public emitAgentEvent(event: AgentEvent): void {
    this.emit('agent.event', event);
    this.emit(event.type, event);
  }

  /**
   * Executes and reports the 12-step CLI Startup Sequence (Phase 2).
   */
  public async runStartupSequence(): Promise<{
    steps: Array<{ step: number; name: string; status: 'ok' | 'warn'; detail: string }>;
    route: RouteDecision;
    sessionId: string;
  }> {
    const cfg = this.configManager.get();
    const [caps, providerHealth, route] = await Promise.all([
      this.getAgentCapabilities(),
      this.providers.checkAllHealth(),
      this.resolveRoute(),
    ]);
    const mcpConfigs = this.mcp.listServerConfigs();

    const steps: Array<{ step: number; name: string; status: 'ok' | 'warn'; detail: string }> = [
      {
        step: 1,
        name: 'Resolve working directory',
        status: 'ok',
        detail: this.workspaceDir,
      },
      {
        step: 2,
        name: 'Load ShellGPT configuration',
        status: 'ok',
        detail: this.configManager.getConfigPath(),
      },
      {
        step: 3,
        name: 'Initialize session database',
        status: 'ok',
        detail: `SQLite initialized (${this.memory.listSessions().length} session(s), ${this.recoveredOrphanTasksCount} orphaned task(s) recovered, ${this.recoveredUncertainEffectsCount} uncertain effect(s) reconciled)`,
      },
      {
        step: 4,
        name: 'Initialize permission manager',
        status: 'ok',
        detail: `Mode: ${this.permissions.getMode()}`,
      },
      {
        step: 5,
        name: 'Discover available agent runtimes',
        status: 'ok',
        detail: caps.map((c) => `${c.id}(installed=${c.installed},auth=${c.authenticated})`).join(', '),
      },
      {
        step: 6,
        name: 'Discover configured API providers',
        status: 'ok',
        detail: `${this.providers.listProviders().length} provider profiles registered`,
      },
      {
        step: 7,
        name: 'Validate provider readiness',
        status: providerHealth.some((p) => p.healthy) ? 'ok' : 'warn',
        detail: `${providerHealth.filter((p) => p.healthy).length}/${providerHealth.length} providers healthy`,
      },
      {
        step: 8,
        name: 'Load configured MCP servers',
        status: 'ok',
        detail: `${mcpConfigs.filter((s) => s.enabled).length} enabled MCP server(s)`,
      },
      {
        step: 9,
        name: 'Resolve preferred primary brain',
        status: route.mode === 'SETUP_REQUIRED' ? 'warn' : 'ok',
        detail: `${route.primaryBrain} (${route.mode})`,
      },
      {
        step: 10,
        name: 'Restore or initialize conversation',
        status: 'ok',
        detail: `Session ${this.activeSession.id} (${this.activeSession.title})`,
      },
      {
        step: 11,
        name: 'Launch terminal interface',
        status: 'ok',
        detail: `Theme: ${cfg.general.theme}`,
      },
      {
        step: 12,
        name: 'Accept real user input',
        status: 'ok',
        detail: 'Interactive loop ready',
      },
    ];

    return {
      steps,
      route,
      sessionId: this.activeSession.id,
    };
  }

  /**
   * Unified Brain Selector supporting `/brain auto | antigravity | codex | api | local | status | fallback | reset` (Phase 7).
   */
  public async selectBrain(
    command:
      | 'auto'
      | 'antigravity'
      | 'codex'
      | 'hermes'
      | 'api'
      | 'local'
      | 'status'
      | 'fallback'
      | 'reset',
    modelOrProvider?: string,
  ): Promise<{
    command: string;
    route: RouteDecision;
    transferSummary?: NeutralContextTransferSummary;
    output: string;
  }> {
    if (command === 'status') {
      const route = await this.resolveRoute();
      const cfg = this.configManager.get();
      return {
        command,
        route,
        output: [
          `# ShellGPT Brain Selector Status`,
          `- **Active Mode**: \`${route.mode}\``,
          `- **Primary Brain**: \`${route.primaryBrain}\``,
          `- **Active Model**: \`${route.activeModel}\``,
          `- **Delegated Workers**: ${route.supportingAgents.join(', ') || 'none'}`,
          `- **Explicit Override**: \`${cfg.routing.explicitAgent}\``,
          `- **Automatic Fallback**: ${cfg.routing.enableAutomaticFallback ? 'Enabled' : 'Disabled'}`,
          `- **Reason**: ${route.reason}`,
        ].join('\n'),
      };
    }

    if (command === 'fallback') {
      const cfg = this.configManager.get();
      if (modelOrProvider === 'on' || modelOrProvider === 'off') {
        const enabled = modelOrProvider === 'on';
        this.configManager.update((c) => {
          c.routing.enableAutomaticFallback = enabled;
          c.routing.fallbackToCodex = enabled;
          c.routing.allowLocalModelRecovery = enabled;
        });
      }
      const route = await this.resolveRoute();
      const r = this.configManager.get().routing;
      return {
        command,
        route,
        output: [
          `# Brain Fallback Configuration`,
          `- **Automatic Fallback**: ${r.enableAutomaticFallback}`,
          `- **Prefer Antigravity When No API**: ${r.preferAntigravityWhenNoApi}`,
          `- **Fallback To Codex**: ${r.fallbackToCodex}`,
          `- **Local Model Recovery**: ${r.allowLocalModelRecovery}`,
          `- **Billable Fallback**: ${r.allowBillableFallback}`,
        ].join('\n'),
      };
    }

    if (command === 'reset') {
      this.circuitBreakers.clear();
      this.configManager.update((c) => {
        c.routing.explicitAgent = 'auto';
        delete c.routing.activeModel;
        delete c.routing.activeProviderId;
        c.routing.enableAutomaticFallback = true;
      });
      const switched = await this.switchAgent('auto');
      return {
        command,
        route: switched.newRoute,
        transferSummary: switched.transferSummary,
        output: `Reset brain selection and circuit breakers to automatic routing. Active brain: "${switched.newRoute.primaryBrain}" (${switched.newRoute.mode}).`,
      };
    }

    const targetMap: Record<
      'auto' | 'antigravity' | 'codex' | 'hermes' | 'api' | 'local',
      'auto' | 'antigravity' | 'codex' | 'hermes' | 'custom' | 'local'
    > = {
      auto: 'auto',
      antigravity: 'antigravity',
      codex: 'codex',
      hermes: 'hermes',
      api: 'custom',
      local: 'local',
    };

    if (command === 'api' && modelOrProvider) {
      const maybeProv = this.providers.getProvider(modelOrProvider);
      if (maybeProv) {
        this.configManager.update((c) => {
          c.routing.activeProviderId = modelOrProvider;
        });
      }
    }

    const target = targetMap[command];
    const switched = await this.switchAgent(target, modelOrProvider);
    return {
      command,
      route: switched.newRoute,
      transferSummary: switched.transferSummary,
      output: [
        `Switched brain from "${switched.previousAgent}" to "${switched.newRoute.primaryBrain}" (Mode: ${switched.newRoute.mode}, Model: ${switched.newRoute.activeModel}).`,
        `Workers available: ${switched.newRoute.supportingAgents.join(', ') || 'none'}.`,
        `Context transfer envelope preserved (${switched.transferSummary.recentConversation.length} recent turns, ${switched.transferSummary.modifiedFiles.length} modified files).`,
      ].join('\n'),
    };
  }

  public getActiveSession(): SessionRecord {
    return this.activeSession;
  }

  public cancelActiveTask(taskId: string): boolean {
    const controller = this.activeAbortControllers.get(taskId);
    if (controller) {
      controller.abort(new Error(`Task ${taskId} cancelled by user/orchestrator.`));
      this.activeAbortControllers.delete(taskId);
      return true;
    }
    return (
      this.antigravity.cancelTask(taskId) ||
      this.codex.cancelTask(taskId) ||
      this.hermes.cancelTask(taskId)
    );
  }

  public async shutdown(): Promise<void> {
    for (const [taskId, controller] of this.activeAbortControllers.entries()) {
      controller.abort(new Error('Orchestrator shutdown.'));
      this.activeAbortControllers.delete(taskId);
    }
    await Promise.allSettled([
      this.mcp.disconnectAll(),
      this.mcpServer.close(),
      this.antigravity.shutdown(),
      this.codex.shutdown(),
      this.hermes.shutdown(),
      this.claude.shutdown(),
      this.hooks.emit('SessionStopped', {
        conversationId: this.activeSession.id,
        workspacePaths: [this.workspaceDir],
        modelName: this.activeSession.activeModel || 'auto',
        cwd: this.workspaceDir,
      }),
    ]);
  }

  public setActiveSession(session: SessionRecord): void {
    this.activeSession = session;
  }

  public isCircuitOpen(targetId: string): boolean {
    const state = this.circuitBreakers.get(targetId);
    if (!state || !state.isOpen) return false;
    const resetMs = this.configManager.get().routing.circuitBreakerResetMs;
    if (state.openedAt && Date.now() - state.openedAt >= resetMs) {
      state.isOpen = false;
      state.failures = 0;
      return false;
    }
    return true;
  }

  public recordTargetFailure(targetId: string, errorMessage: string): void {
    const threshold = this.configManager.get().routing.circuitBreakerThreshold;
    const state = this.circuitBreakers.get(targetId) || {
      targetId,
      failures: 0,
      isOpen: false,
    };
    state.failures += 1;
    state.lastError = errorMessage;
    if (state.failures >= threshold || isNonRetryableError(errorMessage)) {
      state.isOpen = true;
      state.openedAt = Date.now();
    }
    this.circuitBreakers.set(targetId, state);
  }

  public recordTargetSuccess(targetId: string): void {
    this.circuitBreakers.set(targetId, {
      targetId,
      failures: 0,
      isOpen: false,
    });
  }

  /**
   * Executes an operation with bounded retries and exponential backoff,
   * never retrying 401/403 invalid API keys or permission-denied errors.
   */
  public async executeWithCircuitBreaker<T>(
    targetId: string,
    operation: () => Promise<T>,
    options: { signal?: AbortSignal; canRetry?: () => boolean } = {},
  ): Promise<T> {
    if (options.signal?.aborted) {
      throw new DOMException('Task aborted before execution', 'AbortError');
    }
    if (this.isCircuitOpen(targetId)) {
      const state = this.circuitBreakers.get(targetId);
      throw new Error(
        `Circuit breaker is OPEN for "${targetId}" (last error: ${state?.lastError || 'unknown'}).`,
      );
    }

    const maxRetries = this.configManager.get().routing.maxRetries;
    let attempt = 0;
    while (true) {
      if (options.signal?.aborted) {
        throw new DOMException('Task aborted', 'AbortError');
      }
      try {
        const result = await operation();
        this.recordTargetSuccess(targetId);
        return result;
      } catch (err) {
        const msg = (err as Error).message || String(err);
        if (
          options.signal?.aborted ||
          (err as Error)?.name === 'AbortError' ||
          /\b(?:aborted|cancelled)\b/i.test(msg)
        ) {
          throw err;
        }
        this.recordTargetFailure(targetId, msg);
        if (
          isNonRetryableError(msg) ||
          attempt >= maxRetries ||
          (options.canRetry && !options.canRetry())
        ) {
          throw err;
        }
        attempt += 1;
        const backoffMs = Math.min(2000, 150 * Math.pow(2, attempt));
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            options.signal?.removeEventListener('abort', onAbort);
            resolve();
          }, backoffMs);
          const onAbort = () => {
            clearTimeout(timer);
            reject(new DOMException('Task aborted during backoff', 'AbortError'));
          };
          options.signal?.addEventListener('abort', onAbort, { once: true });
        });
      }
    }
  }

  /**
   * Lists all agent capabilities across Antigravity, Codex, Hermes, and Optional Claude.
   */
  public async getAgentCapabilities(): Promise<AgentCapabilityDescriptor[]> {
    const [agyStatus, codexStatus, hermesStatus, claudeStatus] = await Promise.all([
      this.antigravity.getStatus(),
      this.codex.getStatus(),
      this.hermes.getStatus(),
      this.claude.getStatus(),
    ]);
    const cfg = this.configManager.get();

    const descriptors: AgentCapabilityDescriptor[] = [
      {
        id: 'antigravity',
        name: 'Google Antigravity',
        type: 'autonomous-agent',
        runtime: agyStatus.sdkAvailable ? 'Antigravity Python SDK + agy CLI' : 'agy CLI',
        installed: agyStatus.installed,
        authenticated: agyStatus.authenticated,
        healthy: agyStatus.installed && !this.isCircuitOpen('antigravity'),
        primaryCapable: cfg.agents.antigravity.primaryCapable,
        subagentCapable: cfg.agents.antigravity.subagentCapable,
        supportsTools: true,
        supportsStreaming: agyStatus.supportsStreaming,
        supportsSessions: true,
        availableModels: agyStatus.availableModels,
        specializations: ['planning', 'research', 'architecture', 'autonomous-implementation', 'rea'],
        diagnostic: agyStatus.diagnostic,
      },
      {
        id: 'codex',
        name: 'OpenAI Codex',
        type: 'coding-agent',
        runtime: 'official Codex adapter (codex exec / app-server)',
        installed: codexStatus.installed,
        authenticated: codexStatus.authenticated,
        healthy: codexStatus.installed && !this.isCircuitOpen('codex'),
        primaryCapable: cfg.agents.codex.primaryCapable,
        subagentCapable: cfg.agents.codex.subagentCapable,
        supportsTools: true,
        supportsStreaming: codexStatus.supportsStreaming,
        supportsSessions: codexStatus.supportsThreads,
        availableModels: codexStatus.availableModels,
        specializations: [
          'implementation',
          'debugging',
          'testing',
          'refactoring',
          'code-review',
          'optimization',
          'security-review',
        ],
        diagnostic: codexStatus.diagnostic,
      },
      {
        id: 'hermes',
        name: 'Hermes Agent (ACP Bridge)',
        type: 'autonomous-agent',
        runtime: 'Hermes ACP stdio (hermes acp)',
        installed: hermesStatus.installed,
        authenticated: hermesStatus.authenticated,
        healthy: hermesStatus.installed && hermesStatus.authenticated && !this.isCircuitOpen('hermes'),
        primaryCapable: cfg.agents.hermes.primaryCapable,
        subagentCapable: cfg.agents.hermes.subagentCapable,
        supportsTools: true,
        supportsStreaming: hermesStatus.installed,
        supportsSessions: true,
        availableModels: cfg.agents.hermes.defaultModel ? [cfg.agents.hermes.defaultModel] : [],
        specializations: ['research', 'multi-step-execution', 'context-compression', 'coding'],
        diagnostic: hermesStatus.diagnostic,
      },
      {
        id: 'claude',
        name: 'Claude Code Adapter (Optional)',
        type: 'coding-agent',
        runtime: 'Claude CLI / Gateway bridge',
        installed: claudeStatus.installed,
        authenticated: Boolean(process.env.ANTHROPIC_API_KEY || process.env.CLAUDE_CODE_OAUTH_TOKEN),
        healthy: claudeStatus.enabled && claudeStatus.installed,
        primaryCapable: cfg.agents.claude.primaryCapable,
        subagentCapable: cfg.agents.claude.subagentCapable,
        supportsTools: true,
        supportsStreaming: true,
        supportsSessions: true,
        availableModels: cfg.agents.claude.defaultModel ? [cfg.agents.claude.defaultModel] : [],
        specializations: ['coding', 'review'],
        diagnostic: claudeStatus.diagnostic,
      },
    ];

    return descriptors;
  }

  /**
   * Records a routing outcome into both SQLite learning memory and live EWMA router telemetry.
   * Only genuine verification (tests/build/typecheck) may mark `verified: true`.
   */
  public recordVerifiedRoutingOutcome(outcome: {
    providerId: string;
    model: string;
    taskType?: string;
    strategy?: ReturnType<ConfigManager['get']>['routing']['modelStrategy'];
    success: boolean;
    verified?: boolean;
    verificationSource?: string;
    latencyMs: number;
    statusCode?: number;
    error?: string;
  }): void {
    const cfg = this.configManager.get();
    const strategy = outcome.strategy || cfg.routing.modelStrategy;
    const verified = Boolean(outcome.success && outcome.verified);
    this.memory.recordRoutingOutcome({
      providerId: outcome.providerId,
      model: outcome.model,
      taskType: outcome.taskType,
      strategy,
      success: outcome.success,
      verified,
      verificationSource: outcome.verificationSource,
      latencyMs: outcome.latencyMs,
      statusCode: outcome.statusCode,
      error: outcome.error,
    });
    this.providers.recordRequestOutcome({
      providerId: outcome.providerId,
      model: outcome.model,
      taskType: outcome.taskType,
      strategy,
      success: outcome.success,
      verified,
      verificationSource: outcome.verificationSource,
      latencyMs: outcome.latencyMs,
      statusCode: outcome.statusCode,
      error: outcome.error,
    });
  }

  public resetRoutingLearning(): { removedRows: number } {
    const removedRows = this.memory.clearRoutingLearning();
    this.providers.resetRoutingLearning();
    return { removedRows };
  }

  /**
   * Explains model and agent routing policy decisions without mutating state (`/route explain`).
   */
  public async explainRoute(options: {
    taskOverrideAgent?: string;
    taskOverrideModel?: string;
    taskType?: RoutingTaskType;
    dataClassification?: DataClassification;
  } = {}): Promise<{
    decision: RouteDecision;
    providerExplanation: RoutingExplanation;
  }> {
    const cfg = this.configManager.get();
    const taskSpec = options.taskType ? cfg.routing.taskSpecializations[options.taskType] : undefined;
    const [decision, providerExplanation] = await Promise.all([
      this.resolveRoute(options),
      this.providers.explainRoute(cfg.routing.providerPriority, {
        providerId: cfg.routing.activeProviderId,
        model: options.taskOverrideModel || cfg.routing.activeModel,
        strategy: cfg.routing.modelStrategy,
        taskType: options.taskType,
        taskSpecialization: taskSpec,
        dataClassification: options.dataClassification ?? cfg.routing.dataClassificationDefault,
        maxCostPerMillion: cfg.routing.maxCostPerMillion,
        allowBillableFallback: cfg.routing.allowBillableFallback,
      }),
    ]);
    return { decision, providerExplanation };
  }

  /**
   * 7-Tier Intelligent Routing Engine (Section 5).
   * Priorities:
   * 1. Explicit user-selected agent or model
   * 2. Per-task override
   * 3. Configured primary API provider (MODE A)
   * 4. Configured preferred primary CLI agent (MODE B / MODE C / MODE E Hermes)
   * 5. Healthy authenticated alternative agent
   * 6. Configured local model (MODE D)
   * 7. Interactive configuration and authentication guidance
   */
  public async resolveRoute(options: {
    taskOverrideAgent?: string;
    taskOverrideModel?: string;
    taskType?: RoutingTaskType;
    dataClassification?: DataClassification;
  } = {}): Promise<RouteDecision> {
    const cfg = this.configManager.get();
    const [agyStatus, codexStatus, hermesStatus] = await Promise.all([
      this.antigravity.getStatus(),
      this.codex.getStatus(),
      this.hermes.getStatus(),
    ]);

    const supportingAgents: string[] = [];
    if (
      cfg.agents.antigravity.enabled &&
      agyStatus.installed &&
      agyStatus.authenticated &&
      cfg.agents.antigravity.subagentCapable &&
      !this.isCircuitOpen('antigravity')
    ) {
      supportingAgents.push('antigravity');
    }
    if (
      cfg.agents.codex.enabled &&
      codexStatus.installed &&
      codexStatus.authenticated &&
      cfg.agents.codex.subagentCapable &&
      !this.isCircuitOpen('codex')
    ) {
      supportingAgents.push('codex');
    }
    if (
      cfg.agents.hermes.enabled &&
      hermesStatus.installed &&
      hermesStatus.authenticated &&
      cfg.agents.hermes.subagentCapable &&
      !this.isCircuitOpen('hermes')
    ) {
      supportingAgents.push('hermes');
    }

    const isLocalOnlyStrategy = cfg.routing.modelStrategy === 'local-only';
    const isPrivacyFirstStrategy = cfg.routing.modelStrategy === 'privacy-first';

    const tryLocalRecoveryRoute = async (
      priorityTierUsed: number,
      explicitLocal: boolean,
    ): Promise<RouteDecision | undefined> => {
      if (!explicitLocal && !cfg.routing.allowLocalModelRecovery) return undefined;
      const localHit = await this.providers.routeModel(cfg.routing.providerPriority, {
        local: true,
        model: options.taskOverrideModel || cfg.routing.activeModel,
        strategy: cfg.routing.modelStrategy,
        taskType: options.taskType,
        taskSpecialization: options.taskType ? cfg.routing.taskSpecializations[options.taskType] : undefined,
        dataClassification: options.dataClassification ?? cfg.routing.dataClassificationDefault,
      });
      if (!localHit || this.isCircuitOpen(`local:${localHit.provider.id}`)) return undefined;
      const model = options.taskOverrideModel || localHit.model;
      const allowCloudWorkers =
        localHit.provider.profile.dataSharingAllowed !== false &&
        !isLocalOnlyStrategy &&
        !isPrivacyFirstStrategy;
      return {
        mode: 'MODE_D_LOCAL_RECOVERY',
        primaryBrain: `local:${localHit.provider.id}`,
        activeModel: model,
        supportingAgents: allowCloudWorkers ? supportingAgents : [],
        priorityTierUsed,
        reason: explicitLocal
          ? `Explicitly selected local model backend "${localHit.provider.id}".`
          : `Activated Local Model Recovery via ${localHit.provider.id} (MODE D).`,
        reducedCapabilityWarning: explicitLocal
          ? 'Local model active: verify tool-calling reliability for multi-step operations.'
          : 'Running on local model recovery backend. Complex multi-tool delegations may operate with reduced capability.',
      };
    };

    const requestedChoice =
      options.taskOverrideAgent ||
      (cfg.routing.explicitAgent !== 'auto' ? cfg.routing.explicitAgent : undefined);
    const tierForExplicit = options.taskOverrideAgent ? 2 : 1;

    // Tier 1 & 2: Explicit user selection or per-task override (strict manual pinning)
    if (requestedChoice) {
      if (requestedChoice === 'antigravity') {
        if (!cfg.agents.antigravity.enabled || !agyStatus.installed || !agyStatus.authenticated) {
          return {
            mode: 'SETUP_REQUIRED',
            primaryBrain: 'none',
            activeModel: 'none',
            supportingAgents,
            priorityTierUsed: tierForExplicit,
            reason: `Explicitly pinned Antigravity agent is not ready (${agyStatus.diagnostic}). Manual selection was preserved without silent fallback.`,
            setupInstructions: [agyStatus.diagnostic],
          };
        }
        return {
          mode: 'MODE_B_ANTIGRAVITY_PRIMARY',
          primaryBrain: 'antigravity',
          activeModel:
            options.taskOverrideModel ||
            cfg.routing.activeModel ||
            cfg.agents.antigravity.defaultModel ||
            agyStatus.availableModels?.[0] ||
            'configured-default',
          supportingAgents: supportingAgents.filter((a) => a !== 'antigravity'),
          priorityTierUsed: tierForExplicit,
          reason: `Explicitly selected Google Antigravity as primary brain (${agyStatus.diagnostic}).`,
        };
      }

      if (requestedChoice === 'codex') {
        if (!cfg.agents.codex.enabled || !codexStatus.installed || !codexStatus.authenticated) {
          return {
            mode: 'SETUP_REQUIRED',
            primaryBrain: 'none',
            activeModel: 'none',
            supportingAgents,
            priorityTierUsed: tierForExplicit,
            reason: `Explicitly pinned Codex agent is not ready (${codexStatus.diagnostic}). Manual selection was preserved without silent fallback.`,
            setupInstructions: [codexStatus.diagnostic],
          };
        }
        return {
          mode: 'MODE_C_CODEX_PRIMARY',
          primaryBrain: 'codex',
          activeModel:
            options.taskOverrideModel ||
            cfg.routing.activeModel ||
            cfg.agents.codex.defaultModel ||
            codexStatus.availableModels?.[0] ||
            'configured-default',
          supportingAgents: supportingAgents.filter((a) => a !== 'codex'),
          priorityTierUsed: tierForExplicit,
          reason: `Explicitly selected OpenAI Codex as primary brain (${codexStatus.diagnostic}).`,
        };
      }

      if (requestedChoice === 'hermes') {
        if (!cfg.agents.hermes.enabled || !hermesStatus.installed || !hermesStatus.authenticated) {
          return {
            mode: 'SETUP_REQUIRED',
            primaryBrain: 'none',
            activeModel: 'none',
            supportingAgents,
            priorityTierUsed: tierForExplicit,
            reason: `Explicitly pinned Hermes agent is not ready (${hermesStatus.diagnostic}). Manual selection was preserved without silent fallback.`,
            setupInstructions: [hermesStatus.diagnostic],
          };
        }
        return {
          mode: 'MODE_E_HERMES_PRIMARY',
          primaryBrain: 'hermes',
          activeModel:
            options.taskOverrideModel ||
            cfg.routing.activeModel ||
            cfg.agents.hermes.defaultModel ||
            'hermes-configured',
          supportingAgents: supportingAgents.filter((a) => a !== 'hermes'),
          priorityTierUsed: tierForExplicit,
          reason: `Explicitly selected Hermes Agent (ACP) as primary brain (${hermesStatus.diagnostic}).`,
        };
      }

      if (requestedChoice === 'custom') {
        const hit = await this.providers.routeModel(cfg.routing.providerPriority, {
          providerId: cfg.routing.activeProviderId || 'asemprotic', local: false,
          model: options.taskOverrideModel || cfg.routing.activeModel,
          strategy: cfg.routing.modelStrategy, maxCostPerMillion: cfg.routing.maxCostPerMillion,
          taskType: options.taskType,
          taskSpecialization: options.taskType ? cfg.routing.taskSpecializations[options.taskType] : undefined,
          dataClassification: options.dataClassification ?? cfg.routing.dataClassificationDefault,
          excludeProviders: this.providers.listProviders().filter(p => this.isCircuitOpen(`custom-api:${p.id}`)).map(p => p.id),
        });
        if (hit) return {
          mode: 'MODE_A_CUSTOM_API', primaryBrain: `custom-api:${hit.provider.id}`, activeModel: hit.model,
          supportingAgents, priorityTierUsed: tierForExplicit, reason: `Explicitly selected verified model ${hit.model} on ${hit.provider.id}.`,
        };
      }

      if (requestedChoice === 'local') {
        const localDecision = await tryLocalRecoveryRoute(tierForExplicit, true);
        if (localDecision) return localDecision;
      }

      return {
        mode: 'SETUP_REQUIRED', primaryBrain: 'none', activeModel: 'none', supportingAgents: isLocalOnlyStrategy ? [] : supportingAgents,
        priorityTierUsed: tierForExplicit, reason: `The explicitly selected ${requestedChoice} provider/agent is unavailable or does not meet policy; manual selection preserved.`,
        setupInstructions: ['Check provider/agent installation, authentication, health, and configured model name.'],
      };
    }

    // In privacy-first strategy, prefer verified local runtimes before cloud APIs or external agents.
    if (isPrivacyFirstStrategy) {
      const preferredLocal = await tryLocalRecoveryRoute(3, false);
      if (preferredLocal) return preferredLocal;
    }

    // In local-only strategy, bypass all cloud APIs and cloud external agents strictly.
    if (!isLocalOnlyStrategy) {
      // Tier 3: provider-neutral model selection with explicit billing authorization.
      if (cfg.routing.preferCustomApiWhenHealthy && cfg.agents.customLlm.enabled) {
        const excludeProviders = this.providers.listProviders().filter(p => this.isCircuitOpen(`custom-api:${p.id}`)).map(p => p.id);
        const modelRequest = {
          model: options.taskOverrideModel || cfg.routing.activeModel,
          strategy: cfg.routing.modelStrategy, maxCostPerMillion: cfg.routing.maxCostPerMillion,
          taskType: options.taskType,
          taskSpecialization: options.taskType ? cfg.routing.taskSpecializations[options.taskType] : undefined,
          dataClassification: options.dataClassification ?? cfg.routing.dataClassificationDefault,
          excludeProviders, local: false,
        };
        let hit = cfg.routing.activeProviderId ? await this.providers.routeModel(cfg.routing.providerPriority, { ...modelRequest, providerId: cfg.routing.activeProviderId }) : undefined;
        if (!hit && cfg.routing.enableAutomaticFallback) hit = await this.providers.routeModel(cfg.routing.providerPriority, {
          ...modelRequest, allowBillableFallback: cfg.routing.allowBillableFallback,
        });
        if (hit) return {
          mode: 'MODE_A_CUSTOM_API', primaryBrain: `custom-api:${hit.provider.id}`, activeModel: hit.model,
          supportingAgents, priorityTierUsed: 3, reason: `Selected verified model catalog entry ${hit.model} from authorized provider ${hit.provider.id}.`,
        };
      }

      // Tier 4: Configured preferred primary CLI agent (MODE B — Antigravity Primary Brain)
      if (
        cfg.routing.preferAntigravityWhenNoApi &&
        cfg.agents.antigravity.enabled &&
        agyStatus.installed &&
        agyStatus.authenticated &&
        !this.isCircuitOpen('antigravity')
      ) {
        return {
          mode: 'MODE_B_ANTIGRAVITY_PRIMARY',
          primaryBrain: 'antigravity',
          activeModel:
            options.taskOverrideModel ||
            cfg.routing.activeModel ||
            cfg.agents.antigravity.defaultModel ||
            agyStatus.availableModels?.[0] ||
            'configured-default',
          supportingAgents: supportingAgents.filter((a) => a !== 'antigravity'),
          priorityTierUsed: 4,
          reason: 'No primary API configured; Google Antigravity is installed, authenticated, and ready (MODE B).',
        };
      }

      // Tier 5: Healthy authenticated alternative agent (MODE C — Codex Primary Brain)
      if (
        cfg.routing.fallbackToCodex &&
        cfg.agents.codex.enabled &&
        codexStatus.installed &&
        codexStatus.authenticated &&
        !this.isCircuitOpen('codex')
      ) {
        return {
          mode: 'MODE_C_CODEX_PRIMARY',
          primaryBrain: 'codex',
          activeModel:
            options.taskOverrideModel ||
            cfg.routing.activeModel ||
            cfg.agents.codex.defaultModel ||
            codexStatus.availableModels?.[0] ||
            'configured-default',
          supportingAgents: supportingAgents.filter((a) => a !== 'codex'),
          priorityTierUsed: 5,
          reason: 'Selected authenticated OpenAI Codex as primary brain via fallback policy (MODE C).',
        };
      }

      // Tier 5.5: Hermes Agent (ACP bridge)
      if (
        cfg.routing.fallbackToHermes &&
        cfg.agents.hermes.enabled &&
        hermesStatus.installed &&
        hermesStatus.authenticated &&
        !this.isCircuitOpen('hermes')
      ) {
        return {
          mode: 'MODE_E_HERMES_PRIMARY',
          primaryBrain: 'hermes',
          activeModel:
            options.taskOverrideModel ||
            cfg.routing.activeModel ||
            cfg.agents.hermes.defaultModel ||
            'hermes-configured',
          supportingAgents: supportingAgents.filter((a) => a !== 'hermes'),
          priorityTierUsed: 5,
          reason: 'Selected authenticated Hermes Agent (ACP) as primary brain (MODE E).',
        };
      }
    }

    // Tier 6: Local Model Recovery (MODE D)
    const fallbackLocal = await tryLocalRecoveryRoute(6, false);
    if (fallbackLocal) return fallbackLocal;

    // Tier 7: Honest Setup & Authentication Guidance (Never fake operational status!)
    const asem = resolveAsemproticConfig();
    return {
      mode: 'SETUP_REQUIRED',
      primaryBrain: 'none',
      activeModel: 'none',
      supportingAgents,
      priorityTierUsed: 7,
      reason:
        'No authenticated coding agent (Antigravity/Codex/Hermes), cloud API key, or running local model server was detected in the current environment.',
      setupInstructions: [
        `1. Antigravity (MODE B): ${agyStatus.diagnostic}`,
        `2. OpenAI Codex (MODE C): ${codexStatus.diagnostic}`,
        `3. Hermes Agent (MODE E): ${hermesStatus.diagnostic}`,
        `4. Custom API / Asemprotic (MODE A): ${asem.diagnostic}`,
        `5. Local Model Recovery (MODE D): Start Ollama (http://127.0.0.1:11434), LM Studio (:1234), or llama.cpp (:8080).`,
      ],
    };
  }

  /**
   * Manually switches primary agent and generates a neutral context transfer summary.
   */
  public async switchAgent(
    target: 'auto' | 'antigravity' | 'codex' | 'hermes' | 'custom' | 'local',
    model?: string,
  ): Promise<{
    previousAgent: string;
    newRoute: RouteDecision;
    transferSummary: NeutralContextTransferSummary;
  }> {
    const previousAgent = this.activeSession.primaryAgent;
    this.configManager.update((cfg) => {
      cfg.routing.explicitAgent = target;
      if (model) cfg.routing.activeModel = model;
    });

    const newRoute = await this.resolveRoute({ taskOverrideModel: model });
    const gitStatus = this.toolkit.gitStatus();
    const policy = this.instructions.resolvePolicy();
    const transferSummary = this.memory.buildNeutralTransferSummary(
      this.activeSession.id,
      previousAgent,
      newRoute.primaryBrain,
      {
        applicableInstructions: policy.canonicalText.slice(0, 2000),
        repositoryState: {
          branch: gitStatus.branch,
          modifiedFiles: gitStatus.modified,
          untrackedFiles: gitStatus.untracked,
        },
      },
    );

    this.memory.updateSessionAgent(
      this.activeSession.id,
      newRoute.primaryBrain,
      newRoute.activeModel,
    );
    this.activeSession = this.memory.getSession(this.activeSession.id)!;

    return {
      previousAgent,
      newRoute,
      transferSummary,
    };
  }

  /**
   * Executes a single delegated task envelope on the assigned agent (Codex, Antigravity, or Custom Provider)
   * with durable Task State Machine persistence (CREATED -> QUEUED -> RUNNING -> VERIFYING -> COMPLETED)
   * and DelegationSafetyGuard checks (Phase 3 & Phase 6).
   */
  public async executeDelegatedEnvelope(
    envelope: CanonicalTaskEnvelope,
    signal?: AbortSignal,
  ): Promise<TaskExecutionOutcome> {
    const startTime = Date.now();
    const depth = envelope.depth ?? 1;

    // 1. Durable Task State Machine: CREATED
    this.memory.createTaskRecord({
      taskId: envelope.task_id,
      parentTaskId: envelope.parent_id,
      sessionId: envelope.parent_session_id,
      agentId: envelope.assigned_to,
      objective: envelope.objective,
      depth,
      priority: envelope.priority,
      retryBudget: envelope.retry_budget,
      costBudgetUsd: envelope.cost_budget_usd,
      dependencies: envelope.dependencies,
      expectedArtifacts: envelope.expected_outputs,
      validationCommands: envelope.validation_commands,
      permissionsMode: envelope.permissions,
      initialState: 'CREATED',
    });

    // 2. Delegation Safety Guard (depth, duplicate detection, session task budget)
    const safety = this.delegationSafety.validateAndAcquire({
      sessionId: envelope.parent_session_id,
      requestedBy: envelope.requested_by,
      targetAgent: envelope.assigned_to,
      objective: envelope.objective,
      allowedPaths: envelope.allowed_paths,
      depth,
    });

    if (!safety.allowed) {
      this.memory.transitionTaskState(
        envelope.task_id,
        'BLOCKED',
        safety.reason || 'Blocked by DelegationSafetyGuard',
        { error: safety.reason },
      );
      return {
        task_id: envelope.task_id,
        parent_id: envelope.parent_id,
        assigned_to: envelope.assigned_to,
        role: envelope.role,
        status: 'failed',
        summary: `Delegation blocked by safety policy: ${safety.reason}`,
        files_modified: [],
        validation_passed: false,
        validation_outputs: [],
        duration_ms: Date.now() - startTime,
        error: safety.reason,
      };
    }

    // 3. Transition CREATED -> QUEUED -> RUNNING
    this.memory.transitionTaskState(
      envelope.task_id,
      'QUEUED',
      `Queued for execution on ${envelope.assigned_to}`,
    );

    const telemetryTask = this.telemetry.startTask({
      taskId: envelope.task_id,
      parentTaskId: envelope.parent_id,
      sessionId: envelope.parent_session_id,
      activeAgent: envelope.assigned_to,
      agentRuntime: envelope.assigned_to,
      modelIdentifier: 'auto',
    });

    this.emitAgentEvent({
      type: 'agent.subagent.dispatched',
      taskId: envelope.parent_id || envelope.task_id,
      sessionId: envelope.parent_session_id,
      agentId: envelope.requested_by,
      subagentId: envelope.assigned_to,
      subagentTaskId: envelope.task_id,
      timestamp: new Date().toISOString(),
      metadata: { objective: envelope.objective, scope: envelope.scope, depth },
    });

    await this.hooks.emit('AgentDispatched', {
      conversationId: envelope.parent_session_id,
      workspacePaths: [this.workspaceDir],
      modelName: telemetryTask.modelIdentifier,
      cwd: this.workspaceDir,
      agent: envelope.assigned_to,
    });

    this.memory.transitionTaskState(
      envelope.task_id,
      'RUNNING',
      `Running on ${envelope.assigned_to}`,
    );
    this.memory.registerActiveRun(
      envelope.task_id,
      envelope.parent_session_id,
      envelope.assigned_to,
      process.pid,
    );

    try {
      let summary = '';
      const filesModified: string[] = [];
      const commandsExecuted: string[] = [];
      const toolEvents: Array<{ name: string; args: Record<string, unknown>; output?: string }> = [];
      let externalSessionRef: string | undefined;

      if (envelope.assigned_to === 'codex') {
        const res = await this.codex.executeTask({
          taskId: envelope.task_id,
          prompt: `${envelope.objective}\n\nScope: ${envelope.scope}\n\nContext:\n${envelope.context_refs.join('\n')}`,
          systemInstructions: envelope.instructions,
          readOnly: envelope.read_only,
          signal,
        });
        if (res.status !== 'completed') {
          throw new Error(res.diagnostic || `Codex task ${res.status}`);
        }
        summary = res.responseText;
        filesModified.push(...res.filesModified);
        if (res.commandsExecuted) commandsExecuted.push(...res.commandsExecuted);
        toolEvents.push(...res.toolEvents);
        externalSessionRef = res.sessionRef || res.threadId;
        this.telemetry.updateTask(envelope.task_id, (rec) => {
          rec.tokenUsage = {
            ...res.usage,
            totalTokens:
              typeof res.usage.inputTokens === 'number' &&
              typeof res.usage.outputTokens === 'number'
                ? res.usage.inputTokens + res.usage.outputTokens
                : 'unavailable',
          };
        });
      } else if (envelope.assigned_to === 'antigravity') {
        const res = await this.antigravity.executeTask({
          taskId: envelope.task_id,
          prompt: `${envelope.objective}\n\nScope: ${envelope.scope}\n\nContext:\n${envelope.context_refs.join('\n')}`,
          systemInstructions: envelope.instructions,
          readOnly: envelope.read_only,
          signal,
        });
        if (res.status !== 'completed') {
          throw new Error(res.diagnostic || `Antigravity task ${res.status}`);
        }
        summary = res.responseText;
        if (res.filesModified) {
          filesModified.push(...res.filesModified);
        }
        toolEvents.push(...res.toolEvents);
        externalSessionRef = res.conversationId;
        this.telemetry.updateTask(envelope.task_id, (rec) => {
          rec.tokenUsage = {
            ...res.usage,
            totalTokens:
              typeof res.usage.inputTokens === 'number' &&
              typeof res.usage.outputTokens === 'number'
                ? res.usage.inputTokens + res.usage.outputTokens
                : 'unavailable',
          };
        });
      } else if (envelope.assigned_to === 'hermes') {
        const hermesTask: AgentTask = {
          taskId: envelope.task_id,
          sessionId: envelope.parent_session_id,
          prompt: `${envelope.objective}\n\nScope: ${envelope.scope}\n\nContext:\n${envelope.context_refs.join('\n')}`,
          systemInstructions: envelope.instructions,
          readOnly: envelope.read_only,
          allowedPaths: envelope.allowed_paths,
          signal,
        };
        const res = await this.hermes.executeTask(hermesTask);
        if (res.status !== 'completed') {
          throw new Error(res.diagnostic || `Hermes task ${res.status}`);
        }
        summary = res.responseText;
        filesModified.push(...res.filesModified);
        commandsExecuted.push(...res.commandsExecuted);
        toolEvents.push(...res.toolEvents);
        externalSessionRef = res.externalSessionRef;
        this.telemetry.updateTask(envelope.task_id, (rec) => {
          rec.tokenUsage = {
            ...res.usage,
            totalTokens:
              typeof res.usage.inputTokens === 'number' &&
              typeof res.usage.outputTokens === 'number'
                ? res.usage.inputTokens + res.usage.outputTokens
                : 'unavailable',
          };
        });
      } else if (
        envelope.assigned_to.startsWith('custom-api:') ||
        envelope.assigned_to.startsWith('local:')
      ) {
        const providerId = envelope.assigned_to.split(':')[1];
        const provider = this.providers.getProvider(providerId);
        if (!provider) {
          throw new Error(`Provider "${providerId}" not found for delegated task.`);
        }
        const gen = await provider.generate({
          requestId: envelope.task_id,
          messages: [
            { role: 'system', content: envelope.instructions },
            {
              role: 'user',
              content: `${envelope.objective}\n\nScope: ${envelope.scope}\n\n${envelope.context_refs.join('\n')}`,
            },
          ],
          signal,
        });
        summary = gen.text;
        externalSessionRef = gen.id;
      } else {
        throw new Error(`Unsupported target agent "${envelope.assigned_to}".`);
      }

      const isAllowedPath = (relFile: string): boolean => {
        if (
          envelope.allowed_paths.length === 0 ||
          envelope.allowed_paths.includes('.') ||
          envelope.allowed_paths.includes('*')
        ) {
          return true;
        }
        const normFile = relFile.replace(/^\.\//, '').replace(/\\/g, '/');
        return envelope.allowed_paths.some((allowed) => {
          const normAllowed = allowed.replace(/^\.\//, '').replace(/\\/g, '/').replace(/\/$/, '');
          return normFile === normAllowed || normFile.startsWith(normAllowed + '/');
        });
      };

      const outOfScopeFiles = filesModified.filter((f) => !isAllowedPath(f));
      if (outOfScopeFiles.length > 0) {
        throw new Error(
          `Delegated task modified path(s) outside allowed_paths [${envelope.allowed_paths.join(', ')}]: ${outOfScopeFiles.join(', ')}`,
        );
      }

      // 4. Transition RUNNING -> VERIFYING
      this.memory.transitionTaskState(
        envelope.task_id,
        'VERIFYING',
        `Running ${envelope.validation_commands.length} verification command(s)`,
        { filesModified },
      );

      const validationOutputs: Array<{
        command: string;
        exitCode: number | null;
        output: string;
      }> = [];
      const testResults: Array<{
        command: string;
        passed: boolean;
        exitCode: number | null;
        output: string;
      }> = [];
      let validationPassed = true;

      for (const cmd of envelope.validation_commands) {
        const cmdRes = await this.toolkit.runCommand(cmd, {
          actor: envelope.assigned_to,
          signal,
        });
        const out = (cmdRes.stdout + '\n' + cmdRes.stderr).trim().slice(0, 1000);
        const passed = cmdRes.exitCode === 0;
        commandsExecuted.push(cmd);
        validationOutputs.push({
          command: cmd,
          exitCode: cmdRes.exitCode,
          output: out,
        });
        testResults.push({
          command: cmd,
          passed,
          exitCode: cmdRes.exitCode,
          output: out,
        });
        this.memory.recordTestResult({
          sessionId: envelope.parent_session_id,
          taskId: envelope.task_id,
          command: cmd,
          passed,
          exitCode: cmdRes.exitCode,
          output: out,
          durationMs: cmdRes.durationMs,
        });
        if (!passed) {
          validationPassed = false;
        }
      }

      // 5. Transition VERIFYING -> COMPLETED
      this.memory.transitionTaskState(
        envelope.task_id,
        'COMPLETED',
        `Task completed (validationPassed=${validationPassed})`,
        { filesModified },
      );
      this.memory.updateActiveRunStatus(envelope.task_id, 'completed');

      this.telemetry.completeTask(envelope.task_id, 'completed');
      this.memory.recordAgentResult({
        sessionId: envelope.parent_session_id,
        taskId: envelope.task_id,
        parentTaskId: envelope.parent_id,
        agent: envelope.assigned_to,
        status: 'completed',
        objective: envelope.objective,
        output: { summary, validationPassed, validationOutputs },
        filesChanged: filesModified,
      });

      this.emitAgentEvent({
        type: 'agent.subagent.completed',
        taskId: envelope.parent_id || envelope.task_id,
        sessionId: envelope.parent_session_id,
        agentId: envelope.requested_by,
        subagentId: envelope.assigned_to,
        subagentTaskId: envelope.task_id,
        timestamp: new Date().toISOString(),
        metadata: { status: 'completed', filesModified, validationPassed },
      });

      await this.hooks.emit('AgentCompleted', {
        conversationId: envelope.parent_session_id,
        workspacePaths: [this.workspaceDir],
        modelName: telemetryTask.modelIdentifier,
        cwd: this.workspaceDir,
        agent: envelope.assigned_to,
      });

      return {
        task_id: envelope.task_id,
        parent_id: envelope.parent_id,
        calling_runtime: envelope.requested_by,
        assigned_to: envelope.assigned_to,
        assigned_runtime: envelope.assigned_to,
        role: envelope.role,
        status: 'completed',
        execution_status: 'completed',
        summary,
        files_modified: filesModified,
        files_changed: filesModified,
        artifacts: [],
        tool_events: toolEvents,
        test_results: testResults,
        commands_executed: commandsExecuted,
        unresolved_issues: [],
        session_reference: externalSessionRef || envelope.parent_session_id,
        execution_session: externalSessionRef || envelope.parent_session_id,
        allowed_permissions: envelope.permissions,
        workspace: this.workspaceDir,
        verified_evidence:
          testResults.length > 0
            ? `${testResults.filter((t) => t.passed).length}/${testResults.length} validation command(s) passed`
            : 'Completed delegated task without extra validation commands',
        validation_passed: validationPassed,
        validation_outputs: validationOutputs,
        duration_ms: Date.now() - startTime,
      };
    } catch (err) {
      const errMsg = (err as Error).message || String(err);
      const isCancelled = Boolean(signal?.aborted || /\b(?:aborted|cancelled)\b/i.test(errMsg));
      const targetState: TaskState = isCancelled ? 'CANCELLED' : 'FAILED';
      this.memory.transitionTaskState(envelope.task_id, targetState, errMsg, {
        error: errMsg,
      });
      this.memory.updateActiveRunStatus(
        envelope.task_id,
        isCancelled ? 'cancelled' : 'failed',
      );
      this.memory.recordError({
        sessionId: envelope.parent_session_id,
        component: `agent:${envelope.assigned_to}`,
        errorType: 'delegation_failure',
        message: errMsg,
        recoverable: true,
        resolved: false,
      });
      this.telemetry.completeTask(
        envelope.task_id,
        isCancelled ? 'cancelled' : 'failed',
        errMsg,
      );
      this.memory.recordAgentResult({
        sessionId: envelope.parent_session_id,
        taskId: envelope.task_id,
        parentTaskId: envelope.parent_id,
        agent: envelope.assigned_to,
        status: isCancelled ? 'cancelled' : 'failed',
        objective: envelope.objective,
        output: { error: errMsg },
        filesChanged: [],
      });
      return {
        task_id: envelope.task_id,
        parent_id: envelope.parent_id,
        calling_runtime: envelope.requested_by,
        assigned_to: envelope.assigned_to,
        assigned_runtime: envelope.assigned_to,
        role: envelope.role,
        status: isCancelled ? 'cancelled' : 'failed',
        execution_status: isCancelled ? 'cancelled' : 'failed',
        summary: `Task ${isCancelled ? 'cancelled' : 'failed'} on ${envelope.assigned_to}: ${errMsg}`,
        files_modified: [],
        files_changed: [],
        artifacts: [],
        tool_events: [],
        test_results: [],
        commands_executed: [],
        unresolved_issues: [errMsg],
        session_reference: envelope.parent_session_id,
        execution_session: envelope.parent_session_id,
        allowed_permissions: envelope.permissions,
        workspace: this.workspaceDir,
        validation_passed: false,
        validation_outputs: [],
        duration_ms: Date.now() - startTime,
        error: errMsg,
      };
    } finally {
      this.delegationSafety.release(safety.signature);
    }
  }

  /**
   * Bounded Self-Healing Repair Engine (Section 16):
   * Detect -> Classify -> Diagnose -> Fix -> Verify -> Report
   */
  public async runSelfHealingLoop(params: {
    errorOutput: string;
    repairHandler: (
      attempt: number,
      classification: ErrorClassification,
      diagnosis: string,
    ) => Promise<{ actionTaken: string }>;
    verifyCommand: () => Promise<{ passed: boolean; evidence: string }>;
  }): Promise<SelfHealingReport> {
    const maxAttempts = this.configManager.get().orchestration.maxRepairAttempts;
    const { classification, diagnosis } = classifyExecutionError(params.errorOutput);
    const actionsTaken: string[] = [];

    let attemptsUsed = 0;
    let fixedAndVerified = false;
    let verificationEvidence = 'Verification not yet run.';

    while (attemptsUsed < maxAttempts) {
      attemptsUsed += 1;
      const fixRes = await params.repairHandler(
        attemptsUsed,
        classification,
        diagnosis,
      );
      actionsTaken.push(`Attempt ${attemptsUsed}: ${fixRes.actionTaken}`);

      const ver = await params.verifyCommand();
      verificationEvidence = ver.evidence;
      if (ver.passed) {
        fixedAndVerified = true;
        break;
      }
    }

    return {
      detected: true,
      classification,
      diagnosis,
      attemptsUsed,
      maxAttempts,
      fixedAndVerified,
      verificationEvidence,
      actionsTaken,
    };
  }

  /**
   * Permission-gated V6 Self-Healing workflow:
   * DETECT -> DIAGNOSE -> PLAN_REPAIR -> APPROVE -> REPAIR -> VERIFY -> REPORT.
   */
  public async planAndExecuteSelfHealing(params: {
    errorOutput: string;
    proposedCommands?: string[];
    repairHandler: (
      attempt: number,
      classification: ErrorClassification,
      diagnosis: string,
    ) => Promise<{ actionTaken: string }>;
    verifyCommand: () => Promise<{ passed: boolean; evidence: string }>;
    actor?: string;
  }): Promise<SelfHealingReport> {
    const maxAttempts = this.configManager.get().orchestration.maxRepairAttempts;
    const { classification, diagnosis, suggestedFixCommand } = classifyExecutionError(params.errorOutput);
    const repairPlan = [
      `Diagnosis: [${classification}] ${diagnosis}`,
      ...(params.proposedCommands && params.proposedCommands.length > 0
        ? params.proposedCommands.map((c) => `Execute repair command: ${c}`)
        : suggestedFixCommand
          ? [`Suggested fix: ${suggestedFixCommand}`]
          : ['Apply targeted code/config repair and re-run verification']),
    ];

    const target =
      params.proposedCommands?.join(' && ') || suggestedFixCommand || `self-heal:${classification}`;
    const approval = await this.permissions.checkPermission({
      id: `heal_${crypto.randomUUID().slice(0, 8)}`,
      actor: params.actor || 'self-healing-engine',
      category: 'shell_command',
      target,
      description: `Approve self-healing repair plan (${classification}): ${diagnosis}`,
      riskLevel: params.proposedCommands && params.proposedCommands.length > 0 ? 'high' : 'medium',
    });

    if (!approval.allowed) {
      return {
        detected: true,
        classification,
        diagnosis,
        attemptsUsed: 0,
        maxAttempts,
        fixedAndVerified: false,
        verificationEvidence: `Repair plan awaiting/denied permission (${approval.decision}): ${approval.reason}`,
        actionsTaken: [],
        repairPlan,
        approvalRequired: true,
        approvalGranted: false,
      };
    }

    const res = await this.runSelfHealingLoop({
      errorOutput: params.errorOutput,
      repairHandler: params.repairHandler,
      verifyCommand: params.verifyCommand,
    });
    return {
      ...res,
      repairPlan,
      approvalRequired: true,
      approvalGranted: true,
    };
  }

  /**
   * Full 17-step Native Agent Execution Lifecycle (Section 10).
   */
  public async processUserRequest(params: {
    prompt: string;
    mode?: ExecutionMode;
    overrideAgent?: string;
    overrideModel?: string;
    customSystemInstructions?: string;
    activeFilesHint?: string[];
    onStage?: (stage: LifecycleStage, detail: string) => void;
    onStreamChunk?: (chunk: string) => void;
    signal?: AbortSignal;
  }): Promise<OrchestrationResponse> {
    const requestId = `req_${crypto.randomUUID().slice(0, 10)}`;
    const turnStartedAt = Date.now();
    const detectedTaskType = classifyPromptTaskType(params.prompt);
    const sessionId = this.activeSession.id;
    const cfg = this.configManager.get();
    const executionMode = params.mode || cfg.general.executionMode;
    const lifecycleLog: Array<{
      stage: LifecycleStage;
      timestamp: string;
      detail: string;
    }> = [];
    const diagnostics: string[] = [];

    const recordStage = (stage: LifecycleStage, detail: string): void => {
      lifecycleLog.push({
        stage,
        timestamp: new Date().toISOString(),
        detail,
      });
      params.onStage?.(stage, detail);
      this.emit('lifecycle', { requestId, stage, detail });
    };

    // 1. Accept request
    const requestAbort = new AbortController();
    const onExternalAbort = () => requestAbort.abort(params.signal?.reason || new Error('Cancelled'));
    if (params.signal) {
      if (params.signal.aborted) {
        onExternalAbort();
      } else {
        params.signal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    this.activeAbortControllers.set(requestId, requestAbort);
    recordStage('ACCEPT_REQUEST', `Accepted prompt (${params.prompt.length} chars) in mode="${executionMode}".`);

    // 2. Load session context & build Canonical Context Envelope
    if (cfg.memory.contextCompaction) {
      this.memory.compactSessionContext(sessionId, cfg.memory.maxContextTokens);
    }
    this.memory.addMessage({
      sessionId,
      role: 'user',
      content: params.prompt,
    });
    const history = this.memory.getMessages(sessionId, 10);
    const mentionedFiles = Array.from(
      params.prompt.matchAll(/(?:^|\s)@([A-Za-z0-9_./-]+)/g),
    ).map((m) => m[1]);
    const targetFilesForRules =
      params.activeFilesHint ??
      (mentionedFiles.length > 0 ? mentionedFiles : undefined);
    const policy = this.instructions.resolvePolicy(
      params.customSystemInstructions,
      targetFilesForRules,
    );
    const activeSkillsSummary = this.skills.getProgressiveDisclosureSummary();
    const homeDir = path.dirname(this.configManager.getGlobalConfigDir());
    const outputStyle = resolveOutputStyleInstructions(
      cfg.general.outputStyle,
      this.workspaceDir,
      homeDir,
      cfg.compatibility.mode,
    );
    const projectMemories = this.memory.getProjectMemories().slice(0, 12);
    const memorySection =
      projectMemories.length > 0
        ? `\n\n## Persistent Project Memory\n${projectMemories.map((m) => `- **${m.key}**: ${m.content}`).join('\n')}`
        : '';
    const styleSection = outputStyle
      ? `\n\n## Output Style (${outputStyle.name})\n${outputStyle.instructions}`
      : '';
    const fullProjectInstructions = `${policy.canonicalText}${styleSection}${memorySection}\n\n## Available Skills\n${activeSkillsSummary}`;
    const canonicalContext = this.contextEngine.buildEnvelope({
      sessionId,
      objective: params.prompt,
      projectInstructions: fullProjectInstructions,
      maxContextTokens: cfg.memory.maxContextTokens,
    });
    const conversationHistory = this.contextEngine.toConversationHistory(
      sessionId,
      canonicalContext,
      10,
    );
    recordStage(
      'LOAD_SESSION_CONTEXT',
      `Loaded session ${sessionId} (${history.length} recent messages, ${canonicalContext.relevantFiles.length} relevant files, ~${canonicalContext.tokenBudget.estimatedTokens} tokens).`,
    );

    // 3. Resolve instructions
    recordStage(
      'RESOLVE_INSTRUCTIONS',
      `Resolved ${policy.sources.length} instruction sources (${policy.conflictsResolved.length} precedence conflicts resolved).`,
    );

    // 4. Select controller
    let route = await this.resolveRoute({
      taskOverrideAgent: params.overrideAgent,
      taskOverrideModel: params.overrideModel,
      taskType: detectedTaskType,
    });
    recordStage(
      'SELECT_CONTROLLER',
      `Selected mode=${route.mode}, brain=${route.primaryBrain}, model=${route.activeModel} (tier ${route.priorityTierUsed}).`,
    );
    if (route.reducedCapabilityWarning) {
      diagnostics.push(route.reducedCapabilityWarning);
    }

    try {
    let blockedByHook: { hookName: string; reason?: string } | undefined;
    if (!requestAbort.signal.aborted) {
      const promptHookResults = await this.hooks.emit(
        'UserPromptReceived',
        {
          conversationId: sessionId,
          workspacePaths: [this.workspaceDir],
          modelName: route.activeModel,
          cwd: this.workspaceDir,
          lastUserInput: params.prompt,
          agent: route.primaryBrain,
        },
        requestAbort.signal,
      );
      blockedByHook = promptHookResults.find(
        (r) => r.decision === 'deny' || r.terminationBehavior === 'terminate',
      );
    }
    if (blockedByHook) {
      throw new Error(
        `Request blocked by hook "${blockedByHook.hookName}": ${blockedByHook.reason || 'denied'}`,
      );
    }

    // 5. Analyze intent
    const isReaIntent = /\b(?:reverse[- ]engineer|rea\b|decompile|binary_session|source[- ]map|apk\b|ghidra)\b/i.test(
      params.prompt,
    );
    const isPlanOnly = executionMode === 'plan' || executionMode === 'ask' || executionMode === 'review';
    recordStage(
      'ANALYZE_INTENT',
      `Analyzed intent: rea=${isReaIntent}, readOnly=${isPlanOnly}.`,
    );

    // 6. Inspect relevant repository data
    const gitStatus = this.toolkit.gitStatus();
    const repoFiles = this.toolkit.searchFiles().slice(0, 40);
    recordStage(
      'INSPECT_REPOSITORY',
      `Workspace has ${repoFiles.length}+ files (git branch=${gitStatus.branch}, clean=${gitStatus.clean}).`,
    );

    // 7. Build task plan
    const planSteps: TaskPlanStep[] = [
      {
        id: 'step_1',
        title: isReaIntent
          ? 'Execute authorized REA MCP reverse-engineering analysis'
          : `Process request with primary controller (${route.primaryBrain})`,
        assignedAgent: isReaIntent ? 'rea-mcp' : route.primaryBrain,
        status: 'pending',
        files: [],
      },
    ];
    this.memory.saveTaskPlan({
      sessionId,
      title: params.prompt.slice(0, 80),
      steps: planSteps,
    });
    recordStage('BUILD_TASK_PLAN', `Built task plan with ${planSteps.length} primary step(s).`);

    // 8. Select tools and agents
    const mcpTools = this.mcp.getDiscoveredTools();
    recordStage(
      'SELECT_TOOLS_AND_AGENTS',
      `Available: ${mcpTools.length} MCP tools, ${this.skills.listSkills().length} skills, supporting agents=[${route.supportingAgents.join(', ')}].`,
    );

    // 9. Request permissions
    if (isPlanOnly && this.permissions.getMode() !== 'read-only') {
      diagnostics.push(`Running in "${executionMode}" mode (file modifications disabled for this turn).`);
    }
    recordStage('REQUEST_PERMISSIONS', `Active permission policy: ${this.permissions.getMode()}.`);

    // 10. Execute & 11. Collect outputs & 13. Handle recoverable failures (Scenario E Failure Recovery)
    recordStage('EXECUTE', `Executing on ${route.primaryBrain}...`);
    let responseText = '';
    const delegatedOutcomes: TaskExecutionOutcome[] = [];
    let contextTransfer: NeutralContextTransferSummary | undefined;
    let verified = false;
    const turnStats = { ranTests: false, testsPassed: true };

    if (isReaIntent && cfg.mcp.reaEnabled) {
      try {
        const targetMatch = /\b([\w./-]+\.(?:apk|ipa|so|dll|exe|bin|jar|class|wasm|js|ts|py))\b/i.exec(
          params.prompt,
        );
        const evidence = await this.rea.analyzeTarget({
          targetPath: targetMatch?.[1],
          actor: 'shellgpt',
          signal: requestAbort.signal,
        });
        const report = this.rea.generateReport([evidence]);
        responseText = report;
        planSteps[0].status = 'completed';
        verified = true;
      } catch (err) {
        diagnostics.push(`REA analysis error: ${(err as Error).message}`);
      }
    }

    let hadRecoverableFailure = false;
    let recoveryDetail = 'No recoverable failures encountered.';

    if (!responseText) {
      if (requestAbort.signal.aborted) {
        planSteps[0].status = 'skipped';
        responseText = 'Request was cancelled by user before execution.';
      } else if (route.mode === 'SETUP_REQUIRED') {
        planSteps[0].status = 'failed';
        responseText = [
          `### ShellGPT Diagnostic: Backend Configuration or Authentication Required`,
          ``,
          route.reason,
          ``,
          `#### Available Setup Paths:`,
          ...(route.setupInstructions || []).map((s) => `- ${s}`),
          ``,
          `#### Workspace Status (Verified Local Components):`,
          `- **Workspace Files**: ${repoFiles.length} indexed files (Git branch: \`${gitStatus.branch}\`)`,
          `- **Skills Loaded**: ${this.skills.listSkills().length} skills active`,
          `- **REA MCP**: ${this.rea.detectBinary().installed ? `Installed (${this.rea.detectBinary().version})` : 'Not installed'}`,
        ].join('\n');
      } else {
        // Snapshot workspace files before primary brain runs to avoid duplicate modifications on fallback
        const prePrimarySnapshot = this.toolkit.snapshotWorkspaceFingerprints();
        this.memory.createTaskRecord({
          taskId: requestId,
          sessionId,
          agentId: route.primaryBrain,
          objective: params.prompt,
          depth: 0,
          initialState: 'CREATED',
        });
        this.memory.transitionTaskState(requestId, 'QUEUED', 'Queued top-level request');
        this.memory.transitionTaskState(
          requestId,
          'RUNNING',
          `Executing on primary brain ${route.primaryBrain}`,
        );
        this.memory.registerActiveRun(requestId, sessionId, route.primaryBrain, process.pid);

        try {
          responseText = await this.executeOnSelectedBrain({
            requestId,
            route,
            prompt: params.prompt,
            instructions: fullProjectInstructions,
            canonicalContext,
            conversationHistory,
            sessionId,
            readOnly: isPlanOnly,
            delegatedOutcomes,
            turnStats,
            onStreamChunk: params.onStreamChunk,
            signal: requestAbort.signal,
          });
          const modifiedDuringPrimary =
            this.toolkit.diffWorkspaceFingerprints(prePrimarySnapshot);
          this.memory.transitionTaskState(
            requestId,
            'VERIFYING',
            'Verifying turn outputs',
            { filesModified: modifiedDuringPrimary },
          );
          this.memory.transitionTaskState(
            requestId,
            'COMPLETED',
            'Top-level turn completed',
            { filesModified: modifiedDuringPrimary },
          );
          this.memory.updateActiveRunStatus(requestId, 'completed');
          planSteps[0].status = 'completed';
          const delegationsPassed = delegatedOutcomes.every((d) => d.validation_passed);
          if (!delegationsPassed) {
            verified = false;
            diagnostics.push('One or more delegated validation commands failed.');
          } else if (modifiedDuringPrimary.length > 0 && !turnStats.ranTests) {
            verified = false;
            diagnostics.push(
              `Modified ${modifiedDuringPrimary.length} file(s) without executing verification/test checks.`,
            );
          } else if (turnStats.ranTests) {
            verified = turnStats.testsPassed;
          } else {
            verified = true;
          }
        } catch (primaryErr) {
          const errMsg = (primaryErr as Error).message || String(primaryErr);
          const alreadyModifiedFiles =
            this.toolkit.diffWorkspaceFingerprints(prePrimarySnapshot);

          // Respect explicit cancellation: never trip circuit breaker or trigger fallback
          if (
            requestAbort.signal.aborted ||
            params.signal?.aborted ||
            (primaryErr as Error)?.name === 'AbortError' ||
            /\b(?:aborted|cancelled)\b/i.test(errMsg)
          ) {
            this.memory.transitionTaskState(
              requestId,
              'CANCELLED',
              'Cancelled by user before completion',
              { filesModified: alreadyModifiedFiles, error: errMsg },
            );
            this.memory.updateActiveRunStatus(requestId, 'cancelled');
            planSteps[0].status = 'skipped';
            diagnostics.push(`Task cancelled by user (${route.primaryBrain}).`);
            responseText = 'Task execution cancelled by user.';
          } else {
            hadRecoverableFailure = true;
            const completedEffects = this.memory
              .getToolEffectsForRequest(requestId)
              .filter(
                (e) =>
                  (e.status === 'completed' ||
                    e.status === 'COMPLETED' ||
                    e.status === 'EFFECT_VERIFIED' ||
                    e.status === 'UNKNOWN_EFFECT' ||
                    e.status === 'RECONCILIATION_REQUIRED') &&
                  e.sideEffectClass !== 'read',
              );
            this.memory.transitionTaskState(
              requestId,
              'RECOVERING',
              `Primary brain ${route.primaryBrain} failed: ${errMsg}`,
              { filesModified: alreadyModifiedFiles, error: errMsg },
            );
            this.memory.recordError({
              sessionId,
              component: route.primaryBrain,
              errorType: 'primary_brain_failure',
              message: errMsg,
              recoverable: true,
              resolved: false,
            });
            diagnostics.push(`Primary brain (${route.primaryBrain}) failed: ${errMsg}`);
            recoveryDetail = `Primary brain ${route.primaryBrain} failed; executed safe failure recovery.`;

            this.recordTargetFailure(route.primaryBrain, errMsg);
            const fallbackRoute = await this.resolveRoute();
            if (
              fallbackRoute.mode !== 'SETUP_REQUIRED' &&
              fallbackRoute.primaryBrain !== route.primaryBrain
            ) {
              const curGit = this.toolkit.gitStatus();
              contextTransfer = this.memory.buildNeutralTransferSummary(
                sessionId,
                route.primaryBrain,
                fallbackRoute.primaryBrain,
                {
                  applicableInstructions: policy.canonicalText.slice(0, 2000),
                  alreadyModifiedFiles,
                  repositoryState: {
                    branch: curGit.branch,
                    modifiedFiles: curGit.modified,
                    untrackedFiles: curGit.untracked,
                  },
                },
              );
              route = fallbackRoute;
              try {
                const effectNotice =
                  completedEffects.length > 0
                    ? `\nAlready completed non-idempotent tool effects (DO NOT re-execute): ${completedEffects.map((e) => `${e.toolName}[${e.argsHash}]`).join(', ')}\n`
                    : '';
                const nonDupNotice =
                  alreadyModifiedFiles.length > 0
                    ? `\nIMPORTANT: The following files were already modified before the interruption and have been preserved on disk (DO NOT duplicate already completed edits): ${alreadyModifiedFiles.join(', ')}\n`
                    : '';
                const recoveryPrompt = `[Recovered Session Context from ${contextTransfer.previousAgent}]\nObjective: ${contextTransfer.objectiveSummary}${nonDupNotice}${effectNotice}\nContinue user request:\n${params.prompt}`;
                responseText = await this.executeOnSelectedBrain({
                  requestId,
                  route: fallbackRoute,
                  prompt: recoveryPrompt,
                  instructions: policy.canonicalText,
                  canonicalContext,
                  conversationHistory,
                  sessionId,
                  readOnly: isPlanOnly,
                  delegatedOutcomes,
                  turnStats,
                  onStreamChunk: params.onStreamChunk,
                  signal: requestAbort.signal,
                });
                const totalModified =
                  this.toolkit.diffWorkspaceFingerprints(prePrimarySnapshot);
                this.memory.transitionTaskState(
                  requestId,
                  'VERIFYING',
                  `Verified fallback recovery on ${fallbackRoute.primaryBrain}`,
                  { filesModified: totalModified },
                );
                this.memory.transitionTaskState(
                  requestId,
                  'COMPLETED',
                  `Recovered and completed on ${fallbackRoute.primaryBrain}`,
                  { filesModified: totalModified },
                );
                this.memory.updateActiveRunStatus(requestId, 'completed');
                planSteps[0].status = 'completed';
                verified =
                  delegatedOutcomes.every((d) => d.validation_passed) &&
                  (turnStats.ranTests ? turnStats.testsPassed : totalModified.length === 0);
              } catch (fallbackErr) {
                const fbMsg = (fallbackErr as Error).message || String(fallbackErr);
                const fbCancelled = Boolean(
                  requestAbort.signal.aborted || /\b(?:aborted|cancelled)\b/i.test(fbMsg),
                );
                this.memory.transitionTaskState(
                  requestId,
                  fbCancelled ? 'CANCELLED' : 'FAILED',
                  `Fallback agent ${fallbackRoute.primaryBrain} ${fbCancelled ? 'cancelled' : 'failed'}: ${fbMsg}`,
                  { error: fbMsg },
                );
                this.memory.updateActiveRunStatus(requestId, fbCancelled ? 'cancelled' : 'failed');
                planSteps[0].status = fbCancelled ? 'skipped' : 'failed';
                responseText = fbCancelled
                  ? 'Task execution cancelled during fallback recovery.'
                  : `Primary agent failed (${errMsg}) and fallback agent (${fallbackRoute.primaryBrain}) also failed: ${fbMsg}. Uncommitted workspace files were preserved.`;
              }
            } else {
              this.memory.transitionTaskState(
                requestId,
                'FAILED',
                `No healthy fallback runtime available after ${route.primaryBrain} failed`,
                { error: errMsg },
              );
              this.memory.updateActiveRunStatus(requestId, 'failed');
              planSteps[0].status = 'failed';
              responseText = `Execution failed on ${route.primaryBrain}: ${errMsg}\n\nNo authenticated fallback runtime is currently available to resume the task automatically. Any uncommitted changes have been preserved.`;
            }
          }
        }
      }
    }

    // 11. Collect outputs
    recordStage('COLLECT_OUTPUTS', `Collected response (${responseText.length} chars) and ${delegatedOutcomes.length} delegated task outcome(s).`);

    // 12. Validate changes
    const postGitStatus = this.toolkit.gitStatus();
    recordStage(
      'VALIDATE_CHANGES',
      `Workspace git status after execution: ${postGitStatus.modified.length} modified, ${postGitStatus.untracked.length} untracked.`,
    );

    // 13. Handle recoverable failures
    recordStage(
      'HANDLE_RECOVERABLE_FAILURES',
      hadRecoverableFailure ? recoveryDetail : 'No recoverable failures encountered.',
    );

    // 14. Run tests
    recordStage('RUN_TESTS', `Verification status: ${verified ? 'verified' : 'diagnostic-only'}.`);

    // 15. Summarize verified results & record honest verified routing telemetry
    if (route.primaryBrain.startsWith('custom-api:') || route.primaryBrain.startsWith('local:')) {
      const provId = route.primaryBrain.replace(/^(?:custom-api|local):/, '');
      this.memory.recordRoutingOutcome({
        providerId: provId,
        model: route.activeModel,
        taskType: detectedTaskType,
        strategy: this.configManager.get().routing.modelStrategy,
        success: !hadRecoverableFailure,
        verified,
        verificationSource: verified ? 'workspace-verification' : 'unverified-turn',
        latencyMs: Date.now() - turnStartedAt,
      });
      if (verified) {
        this.providers.recordRequestOutcome({
          providerId: provId,
          model: route.activeModel,
          taskType: detectedTaskType,
          strategy: this.configManager.get().routing.modelStrategy,
          success: true,
          verified: true,
          verificationSource: 'workspace-verification',
          latencyMs: Date.now() - turnStartedAt,
        });
      }
    }
    recordStage('SUMMARIZE_VERIFIED_RESULTS', 'Prepared final response summary.');

    // 16. Persist session
    this.memory.addMessage({
      sessionId,
      role: 'assistant',
      content: responseText,
      agent: route.primaryBrain,
      model: route.activeModel,
    });
    recordStage('PERSIST_SESSION', `Persisted turn to SQLite session ${sessionId}.`);

    // 17. Return response
    recordStage('RETURN_RESPONSE', 'Turn complete.');

    return {
      requestId,
      sessionId,
      executionMode,
      route,
      lifecycleLog,
      planSteps,
      delegatedOutcomes,
      contextTransfer,
      responseText,
      verified,
      diagnostics,
    };
    } finally {
      this.activeAbortControllers.delete(requestId);
      if (params.signal) {
        params.signal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  public async runAutonomousTeam(
    objective: string,
    options: Partial<Omit<AgentTeamSpec, 'sessionId' | 'objective' | 'requestedBy' | 'availableAgents' | 'permissions'>> & {
      signal?: AbortSignal;
    } = {},
  ): Promise<AgentTeamResult> {
    const [agy, codex, hermes] = await Promise.all([
      this.antigravity.getStatus(),
      this.codex.getStatus(),
      this.hermes.getStatus(),
    ]);
    const route = await this.resolveRoute();
    const customProviderId = route.primaryBrain.startsWith('custom-api:')
      ? route.primaryBrain.split(':')[1]
      : undefined;

    const spec: AgentTeamSpec = {
      sessionId: this.activeSession.id,
      objective,
      requestedBy: 'shellgpt-team-coordinator',
      permissions: this.permissions.getMode(),
      teamMode: options.teamMode,
      retryBudget: options.retryBudget,
      maxCostUsd: options.maxCostUsd,
      includeArchitecture: options.includeArchitecture,
      includeBackend: options.includeBackend,
      includeFrontend: options.includeFrontend,
      includeTesting: options.includeTesting,
      includeSecurityReview: options.includeSecurityReview,
      allowedPaths: options.allowedPaths,
      validationCommands: options.validationCommands,
      availableAgents: {
        antigravity: agy.installed && agy.authenticated,
        codex: codex.installed && codex.authenticated,
        hermes: hermes.installed && hermes.authenticated,
        customProviderId,
      },
    };

    return this.teamCoordinator.executeTeam(
      spec,
      async (task, worktreeDir) => {
        const scopedTask = worktreeDir ? { ...task, scope: `${task.scope} (worktree=${worktreeDir})` } : task;
        return this.executeDelegatedEnvelope(scopedTask, options.signal);
      },
      options.signal,
      (taskId, state, reason) => {
        this.memory.transitionTaskState(taskId, state as PersistedTaskState, reason);
      },
    );
  }

  public getTeamStatus(): TeamControlSnapshot {
    return this.teamCoordinator.getStatusSnapshot();
  }

  public pauseTeamDispatch(): { paused: boolean; notice: string } {
    return this.teamCoordinator.pauseDispatch();
  }

  public resumeTeamDispatch(): { paused: boolean; notice: string } {
    return this.teamCoordinator.resumeDispatch();
  }

  public reprioritizeTeamTask(taskId: string, priority: number): boolean {
    const ok = this.teamCoordinator.reprioritizePendingTask(taskId, priority);
    if (ok) this.memory.updateTaskControl(taskId, { priority });
    return ok;
  }

  public modifyTeamTask(taskId: string, newObjective: string): boolean {
    const ok = this.teamCoordinator.modifyPendingTask(taskId, newObjective);
    if (ok) this.memory.updateTaskControl(taskId, { objective: newObjective });
    return ok;
  }

  public cancelTeamRun(): boolean {
    const cancelled = this.teamCoordinator.cancelTeam();
    for (const t of this.teamCoordinator.getStatusSnapshot().plannedTasks) {
      this.memory.updateTaskControl(t.taskId, { cancellationRequested: true });
    }
    return cancelled;
  }

  public listTeamRoles() {
    return {
      roles: Object.values(BUILTIN_WORKER_ROLES),
      aliases: TEAM_ROLE_ALIASES,
    };
  }

  private async executeOnSelectedBrain(params: {
    requestId?: string;
    route: RouteDecision;
    prompt: string;
    instructions: string;
    canonicalContext?: CanonicalContextEnvelope;
    conversationHistory?: ChatMessage[];
    sessionId: string;
    readOnly: boolean;
    delegatedOutcomes: TaskExecutionOutcome[];
    turnStats?: { ranTests: boolean; testsPassed: boolean };
    onStreamChunk?: (chunk: string) => void;
    signal?: AbortSignal;
  }): Promise<string> {
    const { route } = params;
    const reqId = params.requestId || `req_${crypto.randomUUID().slice(0, 8)}`;
    const brief = params.canonicalContext
      ? this.contextEngine.toAgentTransferBrief(params.canonicalContext, route.primaryBrain)
      : '';
    const enrichedPrompt = brief ? `${brief}\n\n${params.prompt}` : params.prompt;

    if (route.mode === 'MODE_B_ANTIGRAVITY_PRIMARY') {
      const res = await this.executeWithCircuitBreaker(
        'antigravity',
        async () => {
          const out = await this.antigravity.executeTask({
            taskId: params.requestId,
            prompt: enrichedPrompt,
            systemInstructions: params.instructions,
            model: route.activeModel,
            readOnly: params.readOnly,
            allowDelegationToCodex: route.supportingAgents.includes('codex'),
            signal: params.signal,
          });
          if (out.status !== 'completed') {
            throw new Error(out.diagnostic || `Antigravity returned status ${out.status}`);
          }
          return out;
        },
        { signal: params.signal },
      );

      for (const del of res.delegationRequests) {
        if (!route.supportingAgents.includes('codex') || this.isCircuitOpen('codex')) {
          continue;
        }
        const env = this.instructions.createDelegationEnvelope({
          parentSessionId: params.sessionId,
          parentId: params.requestId,
          requestedBy: 'antigravity',
          assignedTo: 'codex',
          role: 'Backend Engineer',
          objective: del.objective,
          scope: del.scope,
          allowedPaths: del.allowedFiles,
          protectedPaths: del.protectedFiles,
          permissions: this.permissions.getMode(),
          validationCommands: del.verificationCommands,
          readOnly: params.readOnly,
          depth: 1,
        });
        const outcome = await this.executeDelegatedEnvelope(env, params.signal);
        params.delegatedOutcomes.push(outcome);
      }

      if (params.onStreamChunk && res.responseText) {
        params.onStreamChunk(res.responseText);
      }
      return res.responseText;
    }

    if (route.mode === 'MODE_C_CODEX_PRIMARY') {
      const res = await this.executeWithCircuitBreaker(
        'codex',
        async () => {
          const out = await this.codex.executeTask({
            taskId: params.requestId,
            prompt: enrichedPrompt,
            systemInstructions: params.instructions,
            model: route.activeModel,
            readOnly: params.readOnly,
            allowDelegationToAntigravity: route.supportingAgents.includes('antigravity'),
            signal: params.signal,
          });
          if (out.status !== 'completed') {
            throw new Error(out.diagnostic || `Codex returned status ${out.status}`);
          }
          return out;
        },
        { signal: params.signal },
      );

      for (const del of res.delegationRequests) {
        if (!route.supportingAgents.includes('antigravity') || this.isCircuitOpen('antigravity')) {
          continue;
        }
        const env = this.instructions.createDelegationEnvelope({
          parentSessionId: params.sessionId,
          parentId: params.requestId,
          requestedBy: 'codex',
          assignedTo: 'antigravity',
          role: 'Architect',
          objective: del.objective,
          scope: del.scope,
          allowedPaths: del.allowedFiles,
          permissions: this.permissions.getMode(),
          validationCommands: del.verificationCommands,
          readOnly: params.readOnly,
          depth: 1,
        });
        const outcome = await this.executeDelegatedEnvelope(env, params.signal);
        params.delegatedOutcomes.push(outcome);
      }

      if (params.onStreamChunk && res.responseText) {
        params.onStreamChunk(res.responseText);
      }
      return res.responseText;
    }

    if (route.mode === 'MODE_E_HERMES_PRIMARY') {
      const res = await this.executeWithCircuitBreaker(
        'hermes',
        async () => {
          const out = await this.hermes.streamTask(
            {
              taskId: reqId,
              sessionId: params.sessionId,
              prompt: enrichedPrompt,
              systemInstructions: params.instructions,
              model: route.activeModel,
              readOnly: params.readOnly,
              signal: params.signal,
            },
            (ev) => {
              this.emitAgentEvent(ev);
              if (ev.type === 'agent.message.delta' && ev.deltaText) {
                params.onStreamChunk?.(ev.deltaText);
              }
            },
          );
          if (out.status !== 'completed') {
            throw new Error(out.diagnostic || `Hermes returned status ${out.status}`);
          }
          return out;
        },
        { signal: params.signal },
      );
      for (const del of res.delegationRequests) {
        if (!route.supportingAgents.includes(del.targetAgent) || this.isCircuitOpen(del.targetAgent)) {
          continue;
        }
        const env = this.instructions.createDelegationEnvelope({
          parentSessionId: params.sessionId,
          parentId: params.requestId,
          requestedBy: 'hermes',
          assignedTo: del.targetAgent,
          role: del.targetAgent === 'antigravity' ? 'Architect' : 'Backend Engineer',
          objective: del.objective,
          scope: del.scope,
          allowedPaths: del.allowedFiles,
          permissions: this.permissions.getMode(),
          validationCommands: del.verificationCommands,
          readOnly: params.readOnly,
          depth: 1,
        });
        const outcome = await this.executeDelegatedEnvelope(env, params.signal);
        params.delegatedOutcomes.push(outcome);
      }
      return res.responseText;
    }

    if (
      route.mode === 'MODE_A_CUSTOM_API' ||
      route.mode === 'MODE_D_LOCAL_RECOVERY'
    ) {
      const providerId = route.primaryBrain.split(':')[1];
      const provider = this.providers.getProvider(providerId);
      if (!provider) {
        throw new Error(`Provider "${providerId}" is not registered.`);
      }

      const controllerTools = [
        DELEGATE_TO_AGENT_TOOL_DEFINITION,
        {
          name: 'read_file',
          description: 'Read a file within the workspace.',
          inputSchema: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              start_line: { type: 'number' },
              end_line: { type: 'number' },
            },
            required: ['path'],
          },
        },
        {
          name: 'write_file',
          description: 'Create or overwrite a file within the workspace.',
          inputSchema: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              content: { type: 'string' },
            },
            required: ['path', 'content'],
          },
        },
        {
          name: 'edit_file',
          description: 'Replace target string in an existing workspace file.',
          inputSchema: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              target: { type: 'string' },
              replacement: { type: 'string' },
            },
            required: ['path', 'target', 'replacement'],
          },
        },
        {
          name: 'multi_edit',
          description: 'Apply multiple sequential replacements atomically to a file.',
          inputSchema: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              edits: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    target: { type: 'string' },
                    replacement: { type: 'string' },
                  },
                  required: ['target', 'replacement'],
                },
              },
            },
            required: ['path', 'edits'],
          },
        },
        {
          name: 'delete_file',
          description: 'Delete a file in the workspace with checkpoint backup.',
          inputSchema: {
            type: 'object',
            properties: { path: { type: 'string' } },
            required: ['path'],
          },
        },
        {
          name: 'notebook_edit',
          description: 'Edit or insert a cell inside a Jupyter (.ipynb) notebook.',
          inputSchema: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              cell_index: { type: 'number' },
              source: { type: 'string' },
              cell_type: { type: 'string', enum: ['code', 'markdown', 'raw'] },
            },
            required: ['path', 'cell_index', 'source'],
          },
        },
        {
          name: 'glob_files',
          description: 'Find workspace files matching a glob pattern.',
          inputSchema: {
            type: 'object',
            properties: { pattern: { type: 'string' } },
          },
        },
        {
          name: 'grep_content',
          description: 'Search regex content across workspace files.',
          inputSchema: {
            type: 'object',
            properties: {
              query: { type: 'string' },
              file_filter: { type: 'string' },
              max_matches: { type: 'number' },
            },
            required: ['query'],
          },
        },
        {
          name: 'search_files',
          description: 'Search workspace file paths.',
          inputSchema: {
            type: 'object',
            properties: { pattern: { type: 'string' } },
          },
        },
        {
          name: 'search_content',
          description: 'Search file contents across the workspace.',
          inputSchema: {
            type: 'object',
            properties: { query: { type: 'string' }, file_filter: { type: 'string' } },
            required: ['query'],
          },
        },
        {
          name: 'list_directory',
          description: 'List non-protected files and directories inside a directory.',
          inputSchema: {
            type: 'object',
            properties: { path: { type: 'string' } },
          },
        },
        {
          name: 'run_command',
          description: 'Execute a command subject to sandbox and permission policy.',
          inputSchema: {
            type: 'object',
            properties: {
              command: { type: 'string' },
              cwd: { type: 'string' },
              timeout_ms: { type: 'number' },
            },
            required: ['command'],
          },
        },
        {
          name: 'git_status',
          description: 'Get Git branch and modified/staged/untracked/unmerged file status.',
          inputSchema: { type: 'object', properties: {} },
        },
        {
          name: 'git_diff',
          description: 'Get Git diff for workspace or target file.',
          inputSchema: {
            type: 'object',
            properties: { file: { type: 'string' } },
          },
        },
        {
          name: 'web_fetch',
          description: 'Fetch an external HTTPS/HTTP document subject to network policy.',
          inputSchema: {
            type: 'object',
            properties: {
              url: { type: 'string' },
              timeout_ms: { type: 'number' },
            },
            required: ['url'],
          },
        },
        {
          name: 'todo_write',
          description: 'Save or update structured session task checklist items.',
          inputSchema: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              items: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    title: { type: 'string' },
                    status: { type: 'string' },
                  },
                  required: ['id', 'title', 'status'],
                },
              },
            },
            required: ['title', 'items'],
          },
        },
        {
          name: 'lsp_symbols',
          description: 'Discover TypeScript, JavaScript, and Python symbol definitions.',
          inputSchema: {
            type: 'object',
            properties: { query: { type: 'string' } },
          },
        },
        {
          name: 'mcp_call_tool',
          description: 'Invoke a tool on a connected MCP server (such as REA).',
          inputSchema: {
            type: 'object',
            properties: {
              server: { type: 'string' },
              tool: { type: 'string' },
              arguments: { type: 'object' },
            },
            required: ['tool'],
          },
        },
        {
          name: 'run_tests',
          description: 'Execute workspace test command and record test outcome.',
          inputSchema: {
            type: 'object',
            properties: { command: { type: 'string' } },
          },
        },
      ];

      const effectiveToolset: ToolsetProfileName = params.readOnly
        ? 'read-only'
        : this.activeToolset;
      const allowedToolNames = new Set(BUILTIN_TOOLSETS[effectiveToolset].tools);
      const activeTools = controllerTools.filter((t) => allowedToolNames.has(t.name));

      const conversation: ChatMessage[] =
        params.conversationHistory && params.conversationHistory.length > 0
          ? [...params.conversationHistory, { role: 'user', content: params.prompt }]
          : [
              { role: 'system', content: params.instructions },
              { role: 'user', content: params.prompt },
            ];
      const toolOutputsSummary: string[] = [];
      let finalText = '';
      const MAX_TOOL_ROUNDS = 8;

      for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        if (params.signal?.aborted) {
          throw new DOMException('Aborted during tool loop', 'AbortError');
        }
        const callStartedAt = Date.now();
        let gen;
        try {
          gen = await this.executeWithCircuitBreaker(
            route.primaryBrain,
            () =>
              provider.stream(
                {
                  requestId: `${reqId}_r${round}`,
                  model: route.activeModel,
                  messages: conversation,
                  tools: activeTools,
                  signal: params.signal,
                },
                (delta) => {
                  if (delta.text) params.onStreamChunk?.(delta.text);
                },
              ),
            {
              signal: params.signal,
                canRetry: () =>
                  !this.memory
                    .getToolEffectsForRequest(reqId)
                    .some(
                      (e) =>
                        (e.status === 'completed' ||
                          e.status === 'COMPLETED' ||
                          e.status === 'EFFECT_VERIFIED' ||
                          e.status === 'UNKNOWN_EFFECT' ||
                          e.status === 'RECONCILIATION_REQUIRED') &&
                        e.sideEffectClass !== 'read',
                    ),
            },
          );
          const latencyMs = Date.now() - callStartedAt;
          this.providers.recordRequestOutcome({
            providerId: provider.id,
            model: route.activeModel,
            strategy: this.configManager.get().routing.modelStrategy,
            success: true,
            latencyMs,
          });
          this.memory.recordProviderUsage({
            sessionId: params.sessionId,
            provider: provider.id,
            model: route.activeModel,
            inputTokens: gen.usage.inputTokens,
            outputTokens: gen.usage.outputTokens,
            costUsd: gen.usage.estimatedCostUsd,
            measurementType: gen.usage.measurementType,
          });
          this.telemetry.recordSpan(`provider.stream:${provider.id}`, {
            providerId: provider.id,
            model: route.activeModel,
            round,
            latencyMs,
          });
        } catch (provErr) {
          const msg = (provErr as Error).message || String(provErr);
          const statusMatch = /HTTP\s+(\d{3})/.exec(msg);
          this.providers.recordRequestOutcome({
            providerId: provider.id,
            model: route.activeModel,
            strategy: this.configManager.get().routing.modelStrategy,
            success: false,
            latencyMs: Date.now() - callStartedAt,
            statusCode: statusMatch ? Number(statusMatch[1]) : undefined,
            error: msg,
          });
          throw provErr;
        }

        if (gen.text) {
          finalText = gen.text;
        }
        if (gen.toolCalls.length === 0) {
          break;
        }

        conversation.push({
          role: 'assistant',
          content: gen.text || '',
          toolCalls: gen.toolCalls,
        });

        for (const tc of gen.toolCalls) {
          if (params.signal?.aborted) {
            throw new DOMException('Aborted during tool call', 'AbortError');
          }
          const toolStart = Date.now();
          const executionId = tc.id || `call_${crypto.randomUUID().slice(0, 8)}`;
          let parsedArgs = tc.arguments || {};

          this.emitAgentEvent({
            type: 'agent.tool.requested',
            taskId: reqId,
            sessionId: params.sessionId,
            agentId: route.primaryBrain,
            timestamp: new Date().toISOString(),
            toolName: tc.name,
            toolArgs: parsedArgs,
          });
          this.emitAgentEvent({
            type: 'agent.tool.started',
            taskId: reqId,
            sessionId: params.sessionId,
            agentId: route.primaryBrain,
            timestamp: new Date().toISOString(),
            toolName: tc.name,
            toolArgs: parsedArgs,
          });

          const sideEffectClass: 'read' | 'write' | 'external' =
            tc.name === 'write_file' ||
            tc.name === 'edit_file' ||
            tc.name === 'multi_edit' ||
            tc.name === 'delete_file' ||
            tc.name === 'notebook_edit' ||
            tc.name === 'todo_write'
              ? 'write'
              : tc.name === 'run_command' ||
                  tc.name === 'run_tests' ||
                  tc.name === 'mcp_call_tool' ||
                  tc.name === 'web_fetch' ||
                  tc.name.startsWith('delegate_to_')
                ? 'external'
                : 'read';

          const idempotencyKey =
            typeof parsedArgs.idempotency_key === 'string' && parsedArgs.idempotency_key.trim()
              ? parsedArgs.idempotency_key.trim()
              : crypto
                  .createHash('sha256')
                  .update(JSON.stringify({ reqId, tool: tc.name, args: parsedArgs }))
                  .digest('hex')
                  .slice(0, 32);

          const priorEffect =
            sideEffectClass !== 'read'
              ? this.memory.getToolEffectByIdempotencyKey(idempotencyKey)
              : undefined;
          if (
            priorEffect &&
            (priorEffect.status === 'completed' ||
              priorEffect.status === 'COMPLETED' ||
              priorEffect.status === 'EFFECT_VERIFIED' ||
              priorEffect.status === 'UNKNOWN_EFFECT' ||
              priorEffect.status === 'RECONCILIATION_REQUIRED')
          ) {
            const dedupMsg = {
              deduplicated: true,
              priorStatus: priorEffect.status,
              executionId: priorEffect.executionId,
              note:
                priorEffect.reconciledNote ||
                `Skipped duplicate non-read execution because status is ${priorEffect.status}.`,
            };
            conversation.push({
              role: 'tool',
              name: tc.name,
              toolCallId: executionId,
              content: JSON.stringify(dedupMsg),
            });
            continue;
          }

          this.memory.recordToolEffect({
            executionId,
            requestId: reqId,
            sessionId: params.sessionId,
            taskId: params.requestId,
            toolName: tc.name,
            args: parsedArgs,
            sideEffectClass,
            status: 'PENDING',
            idempotencyKey,
            outputSummary:
              typeof parsedArgs.path === 'string'
                ? JSON.stringify({ targetPath: parsedArgs.path })
                : undefined,
          });

          let enteredExecution = false;
          try {
            const schema = NATIVE_TOOL_SCHEMAS[tc.name as keyof typeof NATIVE_TOOL_SCHEMAS];
            if (schema) {
              parsedArgs = schema.parse(parsedArgs) as Record<string, unknown>;
            }

            const preHooks = await this.hooks.emit(
              'PreToolUse',
              {
                conversationId: params.sessionId,
                workspacePaths: [this.workspaceDir],
                modelName: route.activeModel,
                cwd: this.workspaceDir,
                agent: route.primaryBrain,
                toolCall: { id: executionId, name: tc.name, args: parsedArgs },
              },
              params.signal,
            );
            const deniedHook = preHooks.find(
              (h) => h.decision === 'deny' || h.terminationBehavior === 'terminate',
            );
            if (deniedHook) {
              throw new Error(
                `Tool "${tc.name}" denied by trusted hook "${deniedHook.hookName}": ${deniedHook.reason || 'policy'}`,
              );
            }
            for (const h of preHooks) {
              if (h.overwrite && typeof h.overwrite === 'object') {
                parsedArgs = { ...parsedArgs, ...h.overwrite };
              }
            }

            enteredExecution = true;
            this.memory.recordToolEffect({
              executionId,
              requestId: reqId,
              sessionId: params.sessionId,
              taskId: params.requestId,
              toolName: tc.name,
              args: parsedArgs,
              sideEffectClass,
              status: 'STARTED',
              idempotencyKey,
              outputSummary:
                typeof parsedArgs.path === 'string'
                  ? JSON.stringify({ targetPath: parsedArgs.path })
                  : undefined,
            });

            let toolResultData: unknown = {};

            if (
              tc.name === 'delegate_to_agent' ||
              tc.name === 'delegate_to_codex' ||
              tc.name === 'delegate_to_antigravity'
            ) {
              const assignedTo =
                tc.name === 'delegate_to_codex'
                  ? 'codex'
                  : tc.name === 'delegate_to_antigravity'
                    ? 'antigravity'
                    : String(
                        parsedArgs.target_agent ||
                          parsedArgs.agent ||
                          'codex',
                      );
              const role =
                (parsedArgs.role as WorkerRoleName) ||
                (assignedTo === 'antigravity' ? 'Architect' : 'Backend Engineer');
              const objective = String(
                parsedArgs.task_description ||
                  parsedArgs.objective ||
                  params.prompt,
              );
              const scope = String(
                parsedArgs.scope || parsedArgs.workspace || 'workspace',
              );
              const allowedPaths = Array.isArray(parsedArgs.allowed_paths)
                ? parsedArgs.allowed_paths.map(String)
                : ['.'];
              const validationCommands = Array.isArray(
                parsedArgs.verification_requirements,
              )
                ? parsedArgs.verification_requirements.map(String)
                : [];

              const env = this.instructions.createDelegationEnvelope({
                parentSessionId: params.sessionId,
                parentId: params.requestId,
                requestedBy: route.primaryBrain,
                assignedTo,
                role: BUILTIN_WORKER_ROLES[role] ? role : 'Backend Engineer',
                objective,
                scope,
                allowedPaths,
                permissions: this.permissions.getMode(),
                validationCommands,
                timeoutMs:
                  typeof parsedArgs.timeout_ms === 'number'
                    ? parsedArgs.timeout_ms
                    : undefined,
                readOnly: params.readOnly,
                depth: 1,
              });
              const outcome = await this.executeDelegatedEnvelope(env, params.signal);
              params.delegatedOutcomes.push(outcome);
              toolResultData = outcome;
              toolOutputsSummary.push(
                `[Delegated -> ${assignedTo}]: ${outcome.summary}`,
              );
            } else if (tc.name === 'read_file') {
              toolResultData = await this.toolkit.readFile(String(parsedArgs.path || ''), {
                startLine:
                  typeof parsedArgs.start_line === 'number'
                    ? parsedArgs.start_line
                    : undefined,
                endLine:
                  typeof parsedArgs.end_line === 'number'
                    ? parsedArgs.end_line
                    : undefined,
                actor: route.primaryBrain,
              });
            } else if (tc.name === 'write_file') {
              if (params.readOnly) {
                throw new Error(`Tool "write_file" is prohibited in read-only mode.`);
              }
              toolResultData = await this.toolkit.writeFile(
                String(parsedArgs.path || ''),
                String(parsedArgs.content || ''),
                { actor: route.primaryBrain, sessionId: params.sessionId },
              );
            } else if (tc.name === 'edit_file') {
              if (params.readOnly) {
                throw new Error(`Tool "edit_file" is prohibited in read-only mode.`);
              }
              toolResultData = await this.toolkit.editFile(
                String(parsedArgs.path || ''),
                String(parsedArgs.target || ''),
                String(parsedArgs.replacement || ''),
                { actor: route.primaryBrain, sessionId: params.sessionId },
              );
            } else if (tc.name === 'multi_edit') {
              if (params.readOnly) {
                throw new Error(`Tool "multi_edit" is prohibited in read-only mode.`);
              }
              toolResultData = await this.toolkit.multiEdit(
                String(parsedArgs.path || ''),
                parsedArgs.edits as Array<{ target: string; replacement: string }>,
                { actor: route.primaryBrain, sessionId: params.sessionId },
              );
            } else if (tc.name === 'delete_file') {
              if (params.readOnly) {
                throw new Error(`Tool "delete_file" is prohibited in read-only mode.`);
              }
              toolResultData = await this.toolkit.deleteFile(String(parsedArgs.path || ''), {
                actor: route.primaryBrain,
                sessionId: params.sessionId,
              });
            } else if (tc.name === 'notebook_edit') {
              if (params.readOnly) {
                throw new Error(`Tool "notebook_edit" is prohibited in read-only mode.`);
              }
              toolResultData = await this.toolkit.notebookEdit(
                String(parsedArgs.path || ''),
                Number(parsedArgs.cell_index ?? 0),
                String(parsedArgs.source || ''),
                {
                  cellType: parsedArgs.cell_type as 'code' | 'markdown' | 'raw' | undefined,
                  actor: route.primaryBrain,
                  sessionId: params.sessionId,
                },
              );
            } else if (tc.name === 'glob_files') {
              toolResultData = this.toolkit.globFiles(String(parsedArgs.pattern || '**/*'));
            } else if (tc.name === 'grep_content') {
              toolResultData = this.toolkit.searchContent(String(parsedArgs.query || ''), {
                fileFilter: parsedArgs.file_filter ? String(parsedArgs.file_filter) : undefined,
                maxMatches:
                  typeof parsedArgs.max_matches === 'number'
                    ? parsedArgs.max_matches
                    : undefined,
              });
            } else if (tc.name === 'search_files') {
              toolResultData = this.toolkit.searchFiles(String(parsedArgs.pattern || ''));
            } else if (tc.name === 'search_content') {
              toolResultData = this.toolkit.searchContent(String(parsedArgs.query || ''), {
                fileFilter: parsedArgs.file_filter ? String(parsedArgs.file_filter) : undefined,
              });
            } else if (tc.name === 'list_directory') {
              toolResultData = await this.toolkit.listDirectory(
                String(parsedArgs.path || '.'),
                route.primaryBrain,
              );
            } else if (tc.name === 'run_command') {
              if (params.readOnly) {
                throw new Error(`Tool "run_command" is prohibited in read-only mode.`);
              }
              toolResultData = await this.toolkit.runCommand(
                String(parsedArgs.command || ''),
                {
                  cwd: parsedArgs.cwd ? String(parsedArgs.cwd) : undefined,
                  timeoutMs:
                    typeof parsedArgs.timeout_ms === 'number'
                      ? parsedArgs.timeout_ms
                      : undefined,
                  actor: route.primaryBrain,
                  signal: params.signal,
                },
              );
            } else if (tc.name === 'git_status') {
              toolResultData = this.toolkit.gitStatus();
            } else if (tc.name === 'git_diff') {
              toolResultData = this.toolkit.gitDiff(
                parsedArgs.file ? String(parsedArgs.file) : undefined,
              );
            } else if (tc.name === 'web_fetch') {
              const fetched = await this.toolkit.webFetch(String(parsedArgs.url || ''), {
                timeoutMs:
                  typeof parsedArgs.timeout_ms === 'number'
                    ? parsedArgs.timeout_ms
                    : undefined,
                actor: route.primaryBrain,
                signal: params.signal,
              });
              toolResultData = fetched;
            } else if (tc.name === 'todo_write') {
              this.toolkit.saveTodoList(
                params.sessionId,
                String(parsedArgs.title || 'Session Todo'),
                parsedArgs.items as Array<{ id: string; title: string; status: TaskPlanStep['status'] }>,
              );
              toolResultData = { saved: true, title: parsedArgs.title };
            } else if (tc.name === 'lsp_symbols') {
              toolResultData = this.toolkit.findSymbols(String(parsedArgs.query || ''));
            } else if (tc.name === 'mcp_call_tool') {
              const mcpRes = await this.mcp.invokeTool({
                serverName: parsedArgs.server ? String(parsedArgs.server) : undefined,
                toolName: String(parsedArgs.tool || ''),
                arguments: (parsedArgs.arguments as Record<string, unknown>) || {},
                actor: route.primaryBrain,
                signal: params.signal,
              });
              toolResultData = {
                serverName: mcpRes.serverName,
                toolName: mcpRes.toolName,
                sanitizedText: mcpRes.sanitizedText,
                isUntrusted: true,
              };
            } else if (tc.name === 'run_tests') {
              const cmd = String(parsedArgs.command || 'npm test');
              const cmdRes = await this.toolkit.runCommand(cmd, {
                actor: route.primaryBrain,
                signal: params.signal,
              });
              const passed = cmdRes.exitCode === 0 && !cmdRes.timedOut && !cmdRes.cancelled;
              if (params.turnStats) {
                params.turnStats.ranTests = true;
                if (!passed) params.turnStats.testsPassed = false;
              }
              this.memory.recordTestResult({
                sessionId: params.sessionId,
                taskId: params.requestId,
                command: cmd,
                passed,
                exitCode: cmdRes.exitCode,
                output: cmdRes.stdout + '\n' + cmdRes.stderr,
                durationMs: cmdRes.durationMs,
              });
              toolResultData = cmdRes;
            } else {
              throw new Error(`Unknown native tool: ${tc.name}`);
            }

            await this.hooks.emit(
              'PostToolUse',
              {
                conversationId: params.sessionId,
                workspacePaths: [this.workspaceDir],
                modelName: route.activeModel,
                cwd: this.workspaceDir,
                agent: route.primaryBrain,
                toolCall: { id: executionId, name: tc.name, args: parsedArgs },
              },
              params.signal,
            );

            let lifecycleNote = 'PENDING -> STARTED -> completed';
            if (sideEffectClass === 'write' && typeof parsedArgs.path === 'string' && parsedArgs.path) {
              const targetAbs = path.resolve(this.workspaceDir, String(parsedArgs.path));
              const existsOnDisk = fs.existsSync(targetAbs);
              const verified = tc.name === 'delete_file' ? !existsOnDisk : existsOnDisk;
              this.memory.recordToolEffect({
                executionId,
                requestId: reqId,
                sessionId: params.sessionId,
                taskId: params.requestId,
                toolName: tc.name,
                args: parsedArgs,
                sideEffectClass,
                status: 'EFFECT_VERIFIED',
                idempotencyKey,
                outputSummary: JSON.stringify(toolResultData).slice(0, 400),
                reconciledNote: verified
                  ? `Verified disk effect at ${parsedArgs.path}`
                  : `Post-write check could not confirm disk state for ${parsedArgs.path}`,
              });
              lifecycleNote = verified
                ? `PENDING -> STARTED -> EFFECT_VERIFIED (${parsedArgs.path}) -> completed`
                : `PENDING -> STARTED -> completed (disk check unconfirmed for ${parsedArgs.path})`;
            }

            this.memory.recordToolEffect({
              executionId,
              requestId: reqId,
              sessionId: params.sessionId,
              taskId: params.requestId,
              toolName: tc.name,
              args: parsedArgs,
              sideEffectClass,
              status: 'completed',
              idempotencyKey,
              outputSummary: JSON.stringify(toolResultData).slice(0, 400),
              reconciledNote: lifecycleNote,
            });
            this.memory.recordToolEvent({
              sessionId: params.sessionId,
              taskId: params.requestId,
              toolName: tc.name,
              args: parsedArgs,
              result: toolResultData,
              status: 'ok',
              durationMs: Date.now() - toolStart,
            });
            this.emitAgentEvent({
              type: 'agent.tool.completed',
              taskId: reqId,
              sessionId: params.sessionId,
              agentId: route.primaryBrain,
              timestamp: new Date().toISOString(),
              toolName: tc.name,
              toolArgs: parsedArgs,
              toolOutput: toolResultData,
            });
            const serialized =
              typeof toolResultData === 'string'
                ? toolResultData
                : JSON.stringify(toolResultData);
            conversation.push({
              role: 'tool',
              name: tc.name,
              toolCallId: executionId,
              content:
                sideEffectClass === 'external'
                  ? sanitizeUntrustedContent(serialized.slice(0, 12000), `tool:${tc.name}`).sanitized
                  : serialized.slice(0, 12000),
            });
          } catch (toolErr) {
            const errMsg = (toolErr as Error).message || String(toolErr);
            const wasCancelled =
              Boolean(params.signal?.aborted) ||
              (toolErr instanceof Error && toolErr.name === 'AbortError');
            const failureStatus = !enteredExecution
              ? wasCancelled
                ? 'CANCELLED'
                : 'FAILED'
              : sideEffectClass === 'external' || (sideEffectClass === 'write' && wasCancelled)
                ? 'UNKNOWN_EFFECT'
                : wasCancelled
                  ? 'CANCELLED'
                  : 'failed';
            this.memory.recordToolEffect({
              executionId,
              requestId: reqId,
              sessionId: params.sessionId,
              taskId: params.requestId,
              toolName: tc.name,
              args: parsedArgs,
              sideEffectClass,
              status: failureStatus,
              idempotencyKey,
              outputSummary: errMsg.slice(0, 400),
              reconciledNote:
                failureStatus === 'UNKNOWN_EFFECT'
                  ? `Interrupted or failed mid-execution for ${sideEffectClass} tool "${tc.name}"; side effect uncertain until reconciled.`
                  : undefined,
            });
            this.memory.recordToolEvent({
              sessionId: params.sessionId,
              taskId: params.requestId,
              toolName: tc.name,
              args: parsedArgs,
              result: { error: errMsg },
              status: 'error',
              durationMs: Date.now() - toolStart,
            });
            this.emitAgentEvent({
              type: 'agent.tool.completed',
              taskId: reqId,
              sessionId: params.sessionId,
              agentId: route.primaryBrain,
              timestamp: new Date().toISOString(),
              toolName: tc.name,
              toolArgs: parsedArgs,
              toolOutput: { error: errMsg },
            });
            toolOutputsSummary.push(`[${tc.name} Error]: ${errMsg}`);
            conversation.push({
              role: 'tool',
              name: tc.name,
              toolCallId: executionId,
              content: JSON.stringify({ error: errMsg }),
            });
          }
        }
      }

      return finalText || toolOutputsSummary.join('\n');
    }

    throw new Error(`Unsupported route mode: ${route.mode}`);
  }

  public async exportRedactedDiagnostics(outPath?: string): Promise<{
    outPath: string;
    redacted: true;
    excludedSensitiveArtifacts: string[];
    bundle: Record<string, unknown>;
  }> {
    const [runtimeReport, mcpDoctor, reaDoctor] = await Promise.all([
      this.runtimeRegistry.discover({ refresh: false }),
      this.mcp.runDoctor(),
      this.rea.runDoctor(),
    ]);
    return this.telemetry.exportDiagnostics({
      outPath,
      redactedConfig: this.configManager.getEffectiveRedacted(),
      runtimeReport,
      doctorSummary: {
        memory: this.memory.getMemoryStats(),
        mcpServers: mcpDoctor,
        rea: reaDoctor,
      },
    });
  }

  private reconcileStartupEffects(recoveredTasks: PersistedTaskRecord[]): number {
    const recoveredTaskIds = new Set(recoveredTasks.map((t) => t.taskId));
    const uncertain = this.memory.getUncertainToolEffects();
    let count = 0;
    for (const eff of uncertain) {
      if (eff.status === 'RECONCILIATION_REQUIRED' || eff.status === 'UNKNOWN_EFFECT') {
        continue;
      }
      const task = eff.taskId ? this.memory.getTaskRecord(eff.taskId) : undefined;
      const taskStillLive =
        task &&
        task.pid === process.pid &&
        (task.state === 'RUNNING' || task.state === 'VERIFYING' || task.state === 'QUEUED');
      if (taskStillLive && !recoveredTaskIds.has(task.taskId)) {
        continue;
      }

      if (eff.sideEffectClass === 'read') {
        if (
          this.memory.reconcileToolEffect(
            eff.executionId,
            'FAILED',
            'Interrupted read-only tool call from prior process; safe to retry.',
          )
        ) {
          count += 1;
        }
        continue;
      }

      if (eff.sideEffectClass === 'write') {
        let targetPath: string | undefined;
        try {
          const meta = JSON.parse(eff.outputSummary || '{}') as { targetPath?: string };
          if (meta.targetPath) targetPath = meta.targetPath;
        } catch {
          // Ignore malformed pre-crash summary
        }
        let diskExists = false;
        if (targetPath && this.permissions.isPathWithinWorkspace(targetPath)) {
          diskExists = fs.existsSync(path.resolve(this.workspaceDir, targetPath));
        }
        const note = targetPath
          ? diskExists
            ? `Prior process exited mid-write for "${targetPath}"; file exists on disk — inspect contents before retrying.`
            : `Prior process exited mid-write for "${targetPath}"; file missing or incomplete on disk.`
          : `Prior process exited mid-write for "${eff.toolName}"; inspect workspace diff before retrying.`;
        if (this.memory.reconcileToolEffect(eff.executionId, 'RECONCILIATION_REQUIRED', note)) {
          count += 1;
        }
        continue;
      }

      if (
        this.memory.reconcileToolEffect(
          eff.executionId,
          'RECONCILIATION_REQUIRED',
          `Prior process exited during external tool "${eff.toolName}"; external outcome uncertain — reconcile manually before retrying.`,
        )
      ) {
        count += 1;
      }
    }
    return count;
  }
}

/**
 * ShellGPT Agent Orchestration Engine — SAOE (Phase 3).
 */
export class ShellGPTAgentOrchestrationEngine extends ShellGPTOrchestrator {}
export { ShellGPTOrchestrator as SAOE };
