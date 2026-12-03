import type { PermissionMode } from '@shellgpt/config';
import {
  BUILTIN_WORKER_ROLES,
  InstructionBridge,
  ParallelTaskScheduler,
  type CanonicalTaskEnvelope,
  type TaskExecutionOutcome,
  type TaskState,
  type WorkerRoleName,
} from './index.ts';

export type TeamExecutionMode = 'solo' | 'pair' | 'full' | 'review' | 'redteam' | 'auto';

export const TEAM_ROLE_ALIASES: Record<string, WorkerRoleName> = {
  'lead architect': 'Architect',
  'project planner': 'Planner',
  'research agent': 'Researcher',
  'frontend developer': 'Frontend Engineer',
  'backend developer': 'Backend Engineer',
  'database engineer': 'Database Engineer',
  'ai/ml engineer': 'AI/ML Engineer',
  'devops engineer': 'DevOps Engineer',
  debugger: 'Debugger',
  'test engineer': 'Test Engineer',
  'security reviewer': 'Security Auditor',
  'performance engineer': 'Performance Engineer',
  'documentation engineer': 'Documentation Engineer',
  'integration engineer': 'DevOps Engineer',
  'release engineer': 'DevOps Engineer',
};

export interface AgentTeamSpec {
  sessionId: string;
  parentId?: string;
  objective: string;
  requestedBy: string;
  permissions: PermissionMode;
  teamMode?: TeamExecutionMode;
  retryBudget?: number;
  maxCostUsd?: number;
  includeArchitecture?: boolean;
  includeBackend?: boolean;
  includeFrontend?: boolean;
  includeTesting?: boolean;
  includeSecurityReview?: boolean;
  allowedPaths?: string[];
  validationCommands?: string[];
  availableAgents: {
    antigravity: boolean;
    codex: boolean;
    hermes: boolean;
    customProviderId?: string;
  };
}

export interface AgentTeamResult {
  objective: string;
  teamModeSelected: Exclude<TeamExecutionMode, 'auto'>;
  tasksPlanned: number;
  activatedRoles: WorkerRoleName[];
  outcomes: TaskExecutionOutcome[];
  conflictsDetected: Array<{ taskA: string; taskB: string; conflictingPath: string }>;
  allVerified: boolean;
}

export interface TeamControlSnapshot {
  active: boolean;
  objective?: string;
  teamMode?: Exclude<TeamExecutionMode, 'auto'>;
  dispatchPaused: boolean;
  pauseNotice?: string;
  plannedTasks: Array<{
    taskId: string;
    role?: WorkerRoleName;
    assignedTo: string;
    priority: number;
    dependencies: string[];
  }>;
}

/**
 * Checks whether a prompt is a simple single-question or trivial inquiry where spawning
 * multiple agents would waste cost and latency.
 */
export function isTrivialEngineeringRequest(objective: string): boolean {
  const clean = objective.trim();
  if (!clean) return true;
  if (clean.length > 140) return false;
  const lower = clean.toLowerCase();
  if (/\b(refactor|migrate|full-stack|fullstack|multi-module|security|audit|redteam|red-team|implement|architect|database|frontend|backend)\b/.test(lower)) {
    return false;
  }
  return /^(what|why|how|explain|summarize|describe|list|show)\b/i.test(lower) || clean.endsWith('?');
}

/**
 * Dependency-aware Autonomous Agent Team Engine (V6).
 * Supports solo, pair, full, review, redteam, and auto team modes with priority DAG dispatch,
 * isolated worktrees, queue pause/reprioritize/modify controls, and cancellation propagation.
 */
export class AgentTeamCoordinator {
  private readonly instructions: InstructionBridge;
  private readonly scheduler: ParallelTaskScheduler;
  private activeObjective?: string;
  private activeTeamMode?: Exclude<TeamExecutionMode, 'auto'>;
  private activeAbort?: AbortController;
  private dispatchPaused = false;
  private plannedSnapshot: TeamControlSnapshot['plannedTasks'] = [];
  private readonly pendingUpdates = new Map<string, { priority?: number; objective?: string; instructions?: string }>();

  constructor(instructions: InstructionBridge, scheduler: ParallelTaskScheduler) {
    this.instructions = instructions;
    this.scheduler = scheduler;
  }

  private pickAgentForRole(
    role: WorkerRoleName,
    available: AgentTeamSpec['availableAgents'],
  ): string {
    const preferred = BUILTIN_WORKER_ROLES[role].preferredAgent;
    if (preferred === 'antigravity' && available.antigravity) return 'antigravity';
    if (preferred === 'codex' && available.codex) return 'codex';
    if (preferred === 'hermes' && available.hermes) return 'hermes';
    if (available.customProviderId) return `custom-api:${available.customProviderId}`;
    if (available.codex) return 'codex';
    if (available.antigravity) return 'antigravity';
    if (available.hermes) return 'hermes';
    return preferred;
  }

  public resolveTeamMode(spec: AgentTeamSpec): Exclude<TeamExecutionMode, 'auto'> {
    if (spec.teamMode && spec.teamMode !== 'auto') return spec.teamMode;
    const explicitFlags =
      spec.includeArchitecture !== undefined ||
      spec.includeBackend !== undefined ||
      spec.includeFrontend !== undefined ||
      spec.includeTesting !== undefined ||
      spec.includeSecurityReview !== undefined;
    if (explicitFlags) return 'full';

    const lower = spec.objective.toLowerCase();
    if (/\b(red\s*team|vulnerability|penetration|security audit)\b/.test(lower)) return 'redteam';
    if (/\b(code review|review pr|review changes|inspect diff)\b/.test(lower)) return 'review';
    if (isTrivialEngineeringRequest(spec.objective)) return 'solo';
    if (/\b(full-stack|fullstack|end-to-end|multi-module|migration|team)\b/.test(lower)) return 'full';
    if (/\b(pair|fix bug|quick fix|test)\b/.test(lower)) return 'pair';
    return 'full';
  }

  public planTeamEnvelopes(spec: AgentTeamSpec): {
    selectedMode: Exclude<TeamExecutionMode, 'auto'>;
    envelopes: CanonicalTaskEnvelope[];
  } {
    const selectedMode = this.resolveTeamMode(spec);
    const lower = spec.objective.toLowerCase();
    const allowedPaths = spec.allowedPaths?.length ? spec.allowedPaths : ['.'];
    const retryBudget = spec.retryBudget ?? 0;
    const perTaskCost = spec.maxCostUsd !== undefined ? spec.maxCostUsd : undefined;
    const tasks: CanonicalTaskEnvelope[] = [];

    const makeTask = (p: {
      role: WorkerRoleName;
      objective: string;
      scope: string;
      readOnly: boolean;
      dependencies?: string[];
      priority: number;
      validationCommands?: string[];
    }): CanonicalTaskEnvelope => {
      const env = this.instructions.createDelegationEnvelope({
        parentSessionId: spec.sessionId,
        parentId: spec.parentId,
        requestedBy: spec.requestedBy,
        assignedTo: this.pickAgentForRole(p.role, spec.availableAgents),
        role: p.role,
        objective: p.objective,
        scope: p.scope,
        allowedPaths,
        permissions: p.readOnly ? 'read-only' : spec.permissions,
        validationCommands: p.validationCommands ?? [],
        readOnly: p.readOnly || spec.permissions === 'read-only',
        dependencies: p.dependencies,
        depth: 1,
      });
      env.priority = p.priority;
      env.retry_budget = retryBudget;
      env.cost_budget_usd = perTaskCost;
      return env;
    };

    if (selectedMode === 'solo') {
      const readOnly = spec.permissions === 'read-only' || isTrivialEngineeringRequest(spec.objective);
      const role: WorkerRoleName = readOnly ? 'Architect' : 'Backend Engineer';
      tasks.push(
        makeTask({
          role,
          objective: spec.objective,
          scope: readOnly ? 'Single-agent read-only analysis' : 'Single-agent implementation',
          readOnly,
          priority: 100,
          validationCommands: readOnly ? [] : spec.validationCommands,
        }),
      );
      return { selectedMode, envelopes: tasks };
    }

    if (selectedMode === 'pair') {
      const primary = makeTask({
        role: /\b(debug|bug|error)\b/.test(lower) ? 'Debugger' : 'Backend Engineer',
        objective: `Implement/resolve: ${spec.objective}`,
        scope: 'Primary pair worker implementation',
        readOnly: false,
        priority: 120,
        validationCommands: spec.validationCommands,
      });
      const partnerRole: WorkerRoleName = /\b(test|qa|verify)\b/.test(lower) ? 'Test Engineer' : 'Code Reviewer';
      const partner = makeTask({
        role: partnerRole,
        objective: `Independently review and verify: ${spec.objective}`,
        scope: 'Pair review & verification',
        readOnly: partnerRole === 'Code Reviewer',
        dependencies: [primary.task_id],
        priority: 110,
        validationCommands: spec.validationCommands,
      });
      tasks.push(primary, partner);
      return { selectedMode, envelopes: tasks };
    }

    if (selectedMode === 'review') {
      const reviewer = makeTask({
        role: 'Code Reviewer',
        objective: `Perform independent code review for: ${spec.objective}`,
        scope: 'Read-only code review',
        readOnly: true,
        priority: 130,
      });
      const secReviewer = makeTask({
        role: 'Security Auditor',
        objective: `Evaluate security implications of: ${spec.objective}`,
        scope: 'Read-only security audit',
        readOnly: true,
        priority: 125,
      });
      tasks.push(reviewer, secReviewer);
      return { selectedMode, envelopes: tasks };
    }

    if (selectedMode === 'redteam') {
      const audit = makeTask({
        role: 'Security Auditor',
        objective: `Perform authorized V6 security inspection of repository controls for: ${spec.objective}`,
        scope: 'Read-only authorized security audit',
        readOnly: true,
        priority: 140,
      });
      const regressionTests = makeTask({
        role: 'Test Engineer',
        objective: `Add security regression tests confirming remediations for: ${spec.objective}`,
        scope: 'Security regression test creation',
        readOnly: false,
        dependencies: [audit.task_id],
        priority: 120,
        validationCommands: spec.validationCommands,
      });
      tasks.push(audit, regressionTests);
      return { selectedMode, envelopes: tasks };
    }

    // 'full' mode: dependency-aware role selection
    const needArch =
      spec.includeArchitecture ?? /\b(architect|design|plan|spec|structure|module)\b/.test(lower);
    const needBackend =
      spec.includeBackend ??
      (/\b(backend|api|server|db|sqlite|endpoint|implement|refactor|build)\b/.test(lower) ||
        (!needArch && !/\b(frontend|ui|css|security|audit|test only)\b/.test(lower)));
    const needFrontend =
      spec.includeFrontend ?? /\b(frontend|ui|tui|react|css|component|dashboard)\b/.test(lower);
    const needTesting =
      spec.includeTesting ?? /\b(test|spec|verify|qa|regression|coverage)\b/.test(lower);
    const needSecurity =
      spec.includeSecurityReview ?? /\b(security|audit|redteam|vulnerability|auth|sandbox)\b/.test(lower);

    let archTaskId: string | undefined;
    if (needArch) {
      const arch = makeTask({
        role: 'Architect',
        objective: `Analyze architecture and interface boundaries for: ${spec.objective}`,
        scope: 'Read-only architectural analysis',
        readOnly: true,
        priority: 150,
      });
      archTaskId = arch.task_id;
      tasks.push(arch);
    }

    const implDeps = archTaskId ? [archTaskId] : [];
    const implIds: string[] = [];

    if (needBackend) {
      const backend = makeTask({
        role: 'Backend Engineer',
        objective: `Implement backend/core changes for: ${spec.objective}`,
        scope: 'Backend implementation',
        readOnly: false,
        dependencies: implDeps,
        priority: 120,
      });
      implIds.push(backend.task_id);
      tasks.push(backend);
    }

    if (needFrontend) {
      const frontend = makeTask({
        role: 'Frontend Engineer',
        objective: `Implement UI/CLI changes for: ${spec.objective}`,
        scope: 'Frontend / CLI implementation',
        readOnly: false,
        dependencies: implDeps,
        priority: 115,
      });
      implIds.push(frontend.task_id);
      tasks.push(frontend);
    }

    const verifyDeps = implIds.length > 0 ? implIds : implDeps;
    if (needTesting) {
      tasks.push(
        makeTask({
          role: 'Test Engineer',
          objective: `Verify implementation and run tests for: ${spec.objective}`,
          scope: 'Automated testing & verification',
          readOnly: false,
          dependencies: verifyDeps,
          priority: 100,
          validationCommands: spec.validationCommands,
        }),
      );
    }

    if (needSecurity) {
      tasks.push(
        makeTask({
          role: 'Security Auditor',
          objective: `Audit permissions, secrets, and sandbox safety for: ${spec.objective}`,
          scope: 'Read-only security audit',
          readOnly: true,
          dependencies: verifyDeps,
          priority: 95,
        }),
      );
    }

    return { selectedMode, envelopes: tasks };
  }

  public getStatusSnapshot(): TeamControlSnapshot {
    return {
      active: Boolean(this.activeAbort),
      objective: this.activeObjective,
      teamMode: this.activeTeamMode,
      dispatchPaused: this.dispatchPaused,
      pauseNotice: this.dispatchPaused
        ? 'New pending DAG task dispatch is paused. Any already-running external runtime subprocesses cannot pause mid-step; use /team cancel to abort active runtimes.'
        : undefined,
      plannedTasks: [...this.plannedSnapshot],
    };
  }

  public pauseDispatch(): { paused: boolean; notice: string } {
    this.dispatchPaused = true;
    return {
      paused: true,
      notice:
        'Paused scheduling of pending DAG tasks. Running external child processes cannot be suspended safely mid-call; cancel active tasks separately if immediate termination is required.',
    };
  }

  public resumeDispatch(): { paused: boolean; notice: string } {
    this.dispatchPaused = false;
    return { paused: false, notice: 'Resumed pending DAG task scheduling.' };
  }

  public reprioritizePendingTask(taskId: string, priority: number): boolean {
    const item = this.plannedSnapshot.find((t) => t.taskId === taskId);
    if (!item || !Number.isFinite(priority)) return false;
    item.priority = priority;
    const prev = this.pendingUpdates.get(taskId) || {};
    this.pendingUpdates.set(taskId, { ...prev, priority });
    return true;
  }

  public modifyPendingTask(taskId: string, newObjective: string): boolean {
    const item = this.plannedSnapshot.find((t) => t.taskId === taskId);
    if (!item || !newObjective.trim()) return false;
    const prev = this.pendingUpdates.get(taskId) || {};
    this.pendingUpdates.set(taskId, { ...prev, objective: newObjective.trim() });
    return true;
  }

  public cancelTeam(): boolean {
    if (!this.activeAbort) return false;
    this.dispatchPaused = false;
    this.activeAbort.abort(new Error('Autonomous team workflow cancelled by user.'));
    return true;
  }

  public async executeTeam(
    spec: AgentTeamSpec,
    executor: (task: CanonicalTaskEnvelope, worktreeDir?: string) => Promise<TaskExecutionOutcome>,
    signal?: AbortSignal,
    onTaskStateChange?: (taskId: string, state: TaskState, reason: string) => void,
  ): Promise<AgentTeamResult> {
    const { selectedMode, envelopes } = this.planTeamEnvelopes(spec);
    const localAbort = new AbortController();
    const forwardAbort = () => localAbort.abort(signal?.reason || new Error('Team signal aborted'));
    if (signal) {
      if (signal.aborted) forwardAbort();
      else signal.addEventListener('abort', forwardAbort, { once: true });
    }

    this.activeAbort = localAbort;
    this.activeObjective = spec.objective;
    this.activeTeamMode = selectedMode;
    this.dispatchPaused = false;
    this.plannedSnapshot = envelopes.map((e) => ({
      taskId: e.task_id,
      role: e.role,
      assignedTo: e.assigned_to,
      priority: e.priority ?? 100,
      dependencies: e.dependencies ?? [],
    }));

    try {
      const { outcomes, conflictsDetected } = await this.scheduler.executeDag(
        envelopes,
        executor,
        localAbort.signal,
        {
          isPaused: () => this.dispatchPaused,
          pendingUpdates: this.pendingUpdates,
          onTaskStateChange,
        },
      );
      return {
        objective: spec.objective,
        teamModeSelected: selectedMode,
        tasksPlanned: envelopes.length,
        activatedRoles: envelopes
          .map((e) => e.role)
          .filter((r): r is WorkerRoleName => Boolean(r)),
        outcomes,
        conflictsDetected,
        allVerified:
          outcomes.length > 0 &&
          outcomes.every((o) => o.status === 'completed' && o.validation_passed !== false),
      };
    } finally {
      if (signal) signal.removeEventListener('abort', forwardAbort);
      this.activeAbort = undefined;
      this.dispatchPaused = false;
      this.pendingUpdates.clear();
    }
  }
}
