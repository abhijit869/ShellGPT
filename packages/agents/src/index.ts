import {
  ClaudeConfigCompatibilityEngine,
  parseMarkdown,
  safeRead,
  type CompatibilityMode,
} from '../../claude-compat/src/index.ts';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import * as os from 'node:os';
import { sanitizeUntrustedContent } from '@shellgpt/permissions';
import type { PermissionMode } from '@shellgpt/config';
import type { CodingToolkit } from '@shellgpt/tools';
export * from './runtime-registry.ts';
export * from './setup-manager.ts';
export * from './team-engine.ts';

/**
 * Standardized SAOE (ShellGPT Agent Orchestration Engine) Event Types (Phase 3).
 */
export type AgentEventType =
  | 'agent.started'
  | 'agent.message.delta'
  | 'agent.tool.requested'
  | 'agent.tool.started'
  | 'agent.tool.completed'
  | 'agent.task.completed'
  | 'agent.task.failed'
  | 'agent.permission.required'
  | 'agent.cancelled'
  | 'agent.subagent.dispatched'
  | 'agent.subagent.completed';

/**
 * Durable Task State Machine states (Phase 3).
 * Lifecycle: CREATED -> QUEUED -> RUNNING -> VERIFYING -> COMPLETED
 * Additional states: WAITING_FOR_PERMISSION, BLOCKED, FAILED, CANCELLED, RECOVERING
 */
export type TaskState =
  | 'CREATED'
  | 'QUEUED'
  | 'READY'
  | 'RUNNING'
  | 'VERIFYING'
  | 'COMPLETED'
  | 'WAITING_FOR_PERMISSION'
  | 'WAITING_FOR_APPROVAL'
  | 'BLOCKED'
  | 'FAILED'
  | 'CANCELLED'
  | 'RECOVERING'
  | 'RECONCILIATION_REQUIRED';

export interface TaskArtifact {
  id: string;
  taskId: string;
  type: 'file' | 'diff' | 'report' | 'test_result' | 'evidence';
  path?: string;
  summary: string;
  content?: string;
  createdAt: string;
}

export interface AgentPermission {
  id: string;
  taskId: string;
  actor: string;
  category: string;
  target: string;
  mode: PermissionMode;
  approved: boolean;
  reason: string;
  timestamp: string;
}

export interface AgentError {
  code: string;
  message: string;
  category: string;
  recoverable: boolean;
  details?: Record<string, unknown>;
  timestamp: string;
}

export interface AgentCapabilities {
  agentId: string;
  displayName: string;
  version?: string;
  available: boolean;
  authenticated: boolean;
  supportsStreaming: boolean;
  supportsToolCalling: boolean;
  supportsSessions: boolean;
  supportsSubagentDelegation: boolean;
  supportedModels: string[];
  specializations: string[];
  diagnostic: string;
}

export interface AgentSession {
  sessionId: string;
  agentId: string;
  workspaceDir: string;
  model: string;
  createdAt: string;
  updatedAt: string;
  externalThreadId?: string;
  metadata?: Record<string, unknown>;
}

export interface AgentTask {
  taskId: string;
  parentTaskId?: string;
  sessionId: string;
  prompt: string;
  systemInstructions?: string;
  workspaceDir?: string;
  model?: string;
  allowedPaths?: string[];
  protectedPaths?: string[];
  readOnly?: boolean;
  allowSubagentDelegation?: boolean;
  verificationCommands?: string[];
  timeoutMs?: number;
  depth?: number;
  signal?: AbortSignal;
}

export interface AgentResult {
  taskId: string;
  sessionId?: string;
  externalSessionRef?: string;
  agentId: string;
  model: string;
  state: TaskState;
  status: 'completed' | 'failed' | 'cancelled';
  summary: string;
  responseText: string;
  filesModified: string[];
  commandsExecuted: string[];
  testOutcomes: Array<{
    command: string;
    passed: boolean;
    exitCode: number | null;
    output: string;
  }>;
  errors: AgentError[];
  remainingIssues: string[];
  artifacts: TaskArtifact[];
  toolEvents: Array<{ name: string; args: Record<string, unknown>; output?: string }>;
  delegationRequests: Array<{
    targetAgent: string;
    objective: string;
    scope: string;
    allowedFiles: string[];
    verificationCommands: string[];
  }>;
  usage: {
    inputTokens: number | 'unavailable';
    outputTokens: number | 'unavailable';
    measurementType: 'measured' | 'estimated' | 'unavailable';
  };
  durationMs: number;
  diagnostic?: string;
}

export interface AgentEvent {
  type: AgentEventType;
  taskId: string;
  sessionId?: string;
  agentId: string;
  timestamp: string;
  deltaText?: string;
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  toolOutput?: unknown;
  permission?: AgentPermission;
  subagentId?: string;
  subagentTaskId?: string;
  result?: AgentResult;
  error?: AgentError;
  metadata?: Record<string, unknown>;
}

/**
 * Common SAOE Agent Runtime Contract (Phase 3).
 * Every real agent integration implements this contract.
 */
export interface AgentRuntime {
  readonly agentId: string;
  initialize(): Promise<void>;
  checkAvailability(): Promise<{
    available: boolean;
    version?: string;
    binaryPath?: string;
    detail: string;
  }>;
  checkAuthentication(): Promise<{
    authenticated: boolean;
    method?: string;
    detail: string;
  }>;
  getCapabilities(): Promise<AgentCapabilities>;
  createSession(options?: {
    sessionId?: string;
    model?: string;
    workspaceDir?: string;
  }): Promise<AgentSession>;
  resumeSession(sessionId: string): Promise<AgentSession | undefined>;
  executeTask(task: AgentTask): Promise<AgentResult>;
  streamTask(
    task: AgentTask,
    onEvent: (event: AgentEvent) => void,
  ): Promise<AgentResult>;
  cancelTask(taskId: string): boolean;
  getStatus(): Promise<unknown>;
  dispose(): Promise<void>;
}

/**
 * Logical tool schema for `delegate_to_agent` exposed to primary brains (Phase 6).
 */
export interface DelegateToAgentRequest {
  task_id?: string;
  parent_task_id?: string;
  target_agent: 'antigravity' | 'codex' | 'hermes' | string;
  objective?: string;
  task_description?: string;
  instructions?: string;
  workspace?: string;
  allowed_paths?: string[];
  context_references?: string[];
  expected_outputs?: string[];
  expected_output?: string;
  permissions?: PermissionMode;
  timeout?: number;
  timeout_ms?: number;
  verification_commands?: string[];
  verification_requirements?: string[];
  resource_budget?: { maxTokens?: number; maxCostUsd?: number };
  role?: WorkerRoleName;
}

export const DELEGATE_TO_AGENT_TOOL_DEFINITION = {
  name: 'delegate_to_agent',
  description:
    'Delegate a specialized coding, testing, debugging, refactoring, or architectural research task to Google Antigravity, OpenAI Codex, or Hermes through ShellGPT SAOE orchestration.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      task_id: {
        type: 'string',
        description: 'Optional deterministic task identifier.',
      },
      parent_task_id: {
        type: 'string',
        description: 'Optional parent task identifier.',
      },
      target_agent: {
        type: 'string',
        enum: ['antigravity', 'codex', 'hermes'],
        description: 'Target agent runtime to execute the delegated task.',
      },
      objective: {
        type: 'string',
        description: 'Clear objective for the delegated worker.',
      },
      task_description: {
        type: 'string',
        description: 'Legacy alias for objective.',
      },
      instructions: {
        type: 'string',
        description: 'Task-specific execution instructions.',
      },
      workspace: {
        type: 'string',
        description: 'Target workspace directory (defaults to current project root).',
      },
      allowed_paths: {
        type: 'array',
        items: { type: 'string' },
        description: 'Relative file or directory paths the worker is permitted to modify.',
      },
      context_references: {
        type: 'array',
        items: { type: 'string' },
        description: 'Relevant files, symbols, or architectural notes to attach.',
      },
      expected_outputs: {
        type: 'array',
        items: { type: 'string' },
        description: 'Expected deliverables or verification artifacts.',
      },
      expected_output: {
        type: 'string',
        description: 'Legacy singular expected deliverable.',
      },
      permissions: {
        type: 'string',
        enum: ['read-only', 'ask', 'workspace-write', 'trusted-automation', 'sandbox'],
        description: 'Requested permission ceiling (cannot exceed parent session permission).',
      },
      timeout: {
        type: 'number',
        description: 'Maximum execution time in milliseconds.',
      },
      timeout_ms: {
        type: 'number',
        description: 'Legacy alias for timeout in milliseconds.',
      },
      verification_commands: {
        type: 'array',
        items: { type: 'string' },
        description: 'Verification commands (tests, typecheck, build) to run after task completion.',
      },
      verification_requirements: {
        type: 'array',
        items: { type: 'string' },
        description: 'Legacy alias for verification_commands.',
      },
      resource_budget: {
        type: 'object',
        properties: {
          maxTokens: { type: 'number' },
          maxCostUsd: { type: 'number' },
        },
        description: 'Optional token/cost budget cap for this delegated task.',
      },
      role: {
        type: 'string',
        description: 'Optional specialized worker role (e.g. Backend Engineer, Test Engineer, Architect, Red Team Reviewer).',
      },
    },
    required: ['target_agent'],
  },
};

/**
 * Delegation Safety Guard (Phase 6):
 * Prevents uncontrolled recursive delegation, duplicate task dispatch,
 * permission escalation, and budget/depth violations.
 */
export class DelegationSafetyGuard {
  private readonly maxDepth: number;
  private readonly maxTasksPerSession: number;
  private readonly activeSignatures = new Set<string>();
  private readonly sessionTaskCounts = new Map<string, number>();

  constructor(options: { maxDepth?: number; maxTasksPerSession?: number } = {}) {
    this.maxDepth = options.maxDepth ?? 3;
    this.maxTasksPerSession = options.maxTasksPerSession ?? 25;
  }

  public computeTaskSignature(
    sessionId: string,
    targetAgent: string,
    objective: string,
    allowedPaths: string[],
  ): string {
    const raw = `${sessionId}::${targetAgent}::${objective.trim().toLowerCase()}::${[...allowedPaths].sort().join(',')}`;
    return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16);
  }

  public validateAndAcquire(params: {
    sessionId: string;
    requestedBy: string;
    targetAgent: string;
    objective: string;
    allowedPaths: string[];
    depth: number;
  }): { allowed: boolean; signature: string; reason?: string } {
    const signature = this.computeTaskSignature(
      params.sessionId,
      params.targetAgent,
      params.objective,
      params.allowedPaths,
    );

    if (params.depth > this.maxDepth) {
      return {
        allowed: false,
        signature,
        reason: `Delegation depth (${params.depth}) exceeds maximum allowed recursion depth (${this.maxDepth}).`,
      };
    }

    if (this.activeSignatures.has(signature)) {
      return {
        allowed: false,
        signature,
        reason: `Duplicate delegation task detected (${params.requestedBy} -> ${params.targetAgent}: "${params.objective.slice(0, 60)}").`,
      };
    }

    const currentCount = this.sessionTaskCounts.get(params.sessionId) || 0;
    if (currentCount >= this.maxTasksPerSession) {
      return {
        allowed: false,
        signature,
        reason: `Session ${params.sessionId} reached maximum delegated task budget (${this.maxTasksPerSession} tasks).`,
      };
    }

    this.activeSignatures.add(signature);
    this.sessionTaskCounts.set(params.sessionId, currentCount + 1);
    return { allowed: true, signature };
  }

  public release(signature: string): void {
    this.activeSignatures.delete(signature);
  }
}

export interface CanonicalTaskEnvelope {
  task_id: string;
  parent_id?: string;
  parent_session_id: string;
  requested_by: string;
  assigned_to: string;
  role?: WorkerRoleName;
  objective: string;
  scope: string;
  instructions: string;
  context_refs: string[];
  allowed_paths: string[];
  protected_paths: string[];
  available_tools: string[];
  expected_outputs: string[];
  permissions: PermissionMode;
  deadline: string;
  validation_commands: string[];
  cancellation_token: string;
  read_only?: boolean;
  dependencies?: string[];
  depth?: number;
  priority?: number;
  retry_budget?: number;
  cost_budget_usd?: number;
  timeout_ms?: number;
}

export interface TaskExecutionOutcome {
  task_id: string;
  parent_id?: string;
  calling_runtime?: string;
  assigned_to: string;
  assigned_runtime?: string;
  role?: WorkerRoleName;
  status: 'completed' | 'failed' | 'cancelled';
  execution_status?: 'completed' | 'failed' | 'cancelled';
  summary: string;
  files_modified: string[];
  files_changed?: string[];
  artifacts?: TaskArtifact[];
  tool_events?: Array<{ name: string; args: Record<string, unknown>; output?: string }>;
  test_results?: Array<{ command: string; passed: boolean; exitCode: number | null; output: string }>;
  commands_executed?: string[];
  unresolved_issues?: string[];
  session_reference?: string;
  execution_session?: string;
  allowed_permissions?: PermissionMode;
  workspace?: string;
  verified_evidence?: string;
  validation_passed: boolean;
  validation_outputs: Array<{ command: string; exitCode: number | null; output: string }>;
  duration_ms: number;
  worktree_used?: string;
  error?: string;
}

export type WorkerRoleName =
  | 'Planner'
  | 'Architect'
  | 'Researcher'
  | 'Frontend Engineer'
  | 'Backend Engineer'
  | 'Database Engineer'
  | 'AI/ML Engineer'
  | 'DevOps Engineer'
  | 'Security Auditor'
  | 'Code Reviewer'
  | 'Test Engineer'
  | 'Documentation Engineer'
  | 'Debugger'
  | 'Performance Engineer'
  | 'Reverse Engineering Analyst';

export interface WorkerRoleDefinition {
  role: WorkerRoleName;
  description: string;
  preferredAgent: 'antigravity' | 'codex' | 'hermes' | 'custom-llm' | 'local';
  readOnlyDefault: boolean;
  specializations: string[];
  systemDirective: string;
}

export const BUILTIN_WORKER_ROLES: Record<WorkerRoleName, WorkerRoleDefinition> = {
  Planner: {
    role: 'Planner',
    description: 'Decomposes complex requirements into sequenced engineering milestones and DAG tasks.',
    preferredAgent: 'antigravity',
    readOnlyDefault: true,
    specializations: ['planning', 'decomposition', 'risk-analysis'],
    systemDirective: 'Produce clear, verifiable task plans with explicit file scopes and validation commands.',
  },
  Architect: {
    role: 'Architect',
    description: 'Designs modular system architectures, interfaces, and data flows.',
    preferredAgent: 'antigravity',
    readOnlyDefault: true,
    specializations: ['architecture', 'api-design', 'modularity'],
    systemDirective: 'Focus on clean module boundaries, type safety, and provider-independent abstractions.',
  },
  Researcher: {
    role: 'Researcher',
    description: 'Explores repository structure, dependencies, symbols, and documentation.',
    preferredAgent: 'antigravity',
    readOnlyDefault: true,
    specializations: ['research', 'codebase-exploration', 'dependency-analysis'],
    systemDirective: 'Gather accurate evidence with file and line references before drawing conclusions.',
  },
  'Frontend Engineer': {
    role: 'Frontend Engineer',
    description: 'Implements UI components, terminal views, accessibility, and state management.',
    preferredAgent: 'codex',
    readOnlyDefault: false,
    specializations: ['ui', 'frontend', 'tui', 'components'],
    systemDirective: 'Build responsive, accessible, well-typed user interface components.',
  },
  'Backend Engineer': {
    role: 'Backend Engineer',
    description: 'Implements services, APIs, adapters, protocols, and core business logic.',
    preferredAgent: 'codex',
    readOnlyDefault: false,
    specializations: ['backend', 'api', 'services', 'protocols'],
    systemDirective: 'Write robust, fault-tolerant backend services with strict input validation.',
  },
  'Database Engineer': {
    role: 'Database Engineer',
    description: 'Designs SQLite/PostgreSQL schemas, queries, migrations, and data retention.',
    preferredAgent: 'codex',
    readOnlyDefault: false,
    specializations: ['database', 'sql', 'sqlite', 'migrations'],
    systemDirective: 'Ensure ACID integrity, parameterized queries, and safe schema migrations.',
  },
  'AI/ML Engineer': {
    role: 'AI/ML Engineer',
    description: 'Configures LLM gateways, prompt pipelines, context compaction, and model routing.',
    preferredAgent: 'antigravity',
    readOnlyDefault: false,
    specializations: ['llm', 'routing', 'agents', 'context'],
    systemDirective: 'Optimize token budgets, tool schemas, and multi-agent coordination.',
  },
  'DevOps Engineer': {
    role: 'DevOps Engineer',
    description: 'Creates CI/CD pipelines, build scripts, packaging, and deployment automation.',
    preferredAgent: 'codex',
    readOnlyDefault: false,
    specializations: ['devops', 'ci-cd', 'packaging', 'scripts'],
    systemDirective: 'Automate reproducible builds, cross-platform scripts, and health checks.',
  },
  'Security Auditor': {
    role: 'Security Auditor',
    description: 'Audits code, permissions, secrets handling, sandboxing, and injection defenses.',
    preferredAgent: 'codex',
    readOnlyDefault: true,
    specializations: ['security', 'permissions', 'redaction', 'sandboxing'],
    systemDirective: 'Identify privilege escalation, injection risks, and secret exposure.',
  },
  'Code Reviewer': {
    role: 'Code Reviewer',
    description: 'Reviews diffs for correctness, edge cases, style adherence, and regressions.',
    preferredAgent: 'codex',
    readOnlyDefault: true,
    specializations: ['code-review', 'quality', 'static-analysis'],
    systemDirective: 'Provide actionable review findings ranked by severity with exact file locations.',
  },
  'Test Engineer': {
    role: 'Test Engineer',
    description: 'Writes and executes deterministic unit, integration, and end-to-end tests.',
    preferredAgent: 'codex',
    readOnlyDefault: false,
    specializations: ['testing', 'unit-tests', 'integration-tests', 'e2e'],
    systemDirective: 'Write deterministic tests covering happy paths, error handling, and edge cases.',
  },
  'Documentation Engineer': {
    role: 'Documentation Engineer',
    description: 'Produces clear architecture guides, CLI references, feature matrices, and examples.',
    preferredAgent: 'antigravity',
    readOnlyDefault: false,
    specializations: ['documentation', 'guides', 'examples'],
    systemDirective: 'Document real commands, verified capabilities, and honest limitations.',
  },
  Debugger: {
    role: 'Debugger',
    description: 'Diagnoses test failures, runtime exceptions, build errors, and race conditions.',
    preferredAgent: 'codex',
    readOnlyDefault: false,
    specializations: ['debugging', 'root-cause-analysis', 'self-healing'],
    systemDirective: 'Isolate the root cause with evidence and apply minimal verified fixes.',
  },
  'Performance Engineer': {
    role: 'Performance Engineer',
    description: 'Profiles latency, memory usage, concurrency bottlenecks, and token overhead.',
    preferredAgent: 'codex',
    readOnlyDefault: false,
    specializations: ['performance', 'optimization', 'caching'],
    systemDirective: 'Measure before and after optimizing latency and resource consumption.',
  },
  'Reverse Engineering Analyst': {
    role: 'Reverse Engineering Analyst',
    description: 'Executes authorized reverse engineering using REA MCP tools and evidence capture.',
    preferredAgent: 'antigravity',
    readOnlyDefault: true,
    specializations: ['rea', 'reverse-engineering', 'binary-analysis', 'js-analysis'],
    systemDirective: 'Use only genuine discovered REA MCP tools on authorized targets and capture verifiable evidence.',
  },
};

export interface AgentCapabilityDescriptor {
  id: string;
  name: string;
  type: 'coding-agent' | 'autonomous-agent' | 'llm-controller' | 'local-agent';
  runtime: string;
  installed: boolean;
  authenticated: boolean;
  healthy: boolean;
  primaryCapable: boolean;
  subagentCapable: boolean;
  supportsTools: boolean;
  supportsStreaming: boolean;
  supportsSessions: boolean;
  availableModels: string[];
  specializations: string[];
  diagnostic: string;
}

export interface InstructionSourceRecord {
  source: string;
  precedence: number;
  filePath?: string;
  content: string;
  truncated: boolean;
}

export interface ResolvedInstructionPolicy {
  sources: InstructionSourceRecord[];
  canonicalText: string;
  conflictsResolved: string[];
}

const MAX_RULE_FILE_BYTES = 24000;

/**
 * Antigravity and Codex Instruction Bridge (Section 14).
 * Enforces explicit precedence:
 * 1. Per-task instruction overrides (highest)
 * 2. .shellgpt/instructions.md
 * 3. AGENTS.md & .agents/rules/*.md
 * 4. CLAUDE.md & .claude/instructions.md
 * 5. GEMINI.md
 * 6. ShellGPT global settings (lowest)
 */
export class InstructionBridge {
  private readonly workspaceDir: string;
  private globalInstructions: string;
  private compatibilityMode: CompatibilityMode;

  constructor(workspaceDir: string = process.cwd(), globalInstructions = '', compatibilityMode: CompatibilityMode = 'claude-compatible') {
    this.workspaceDir = path.resolve(workspaceDir);
    this.globalInstructions = globalInstructions;
    this.compatibilityMode = compatibilityMode;
  }

  public setGlobalInstructions(text: string): void {
    this.globalInstructions = text;
  }

  public setCompatibilityMode(mode: CompatibilityMode): void {
    this.compatibilityMode = mode;
  }

  private readRuleFile(relPath: string): { content: string; truncated: boolean; fullPath: string } | undefined {
    const fullPath = path.resolve(this.workspaceDir, relPath);
    if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
      return undefined;
    }
    let raw: string;
    try { raw = safeRead(this.workspaceDir, relPath); } catch { return undefined; }
    if (Buffer.byteLength(raw, 'utf8') <= MAX_RULE_FILE_BYTES) {
      return { content: raw.trim(), truncated: false, fullPath };
    }
    const sliced = raw.slice(0, MAX_RULE_FILE_BYTES);
    const lastNewline = sliced.lastIndexOf('\n');
    return {
      content: (lastNewline > 0 ? sliced.slice(0, lastNewline) : sliced).trim(),
      truncated: true,
      fullPath,
    };
  }

  private matchRuleGlob(relPath: string, pattern: string): boolean {
    const cleanTarget = relPath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
    const cleanPat = pattern.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
    if (!cleanPat) return false;
    if (!cleanPat.includes('*') && !cleanPat.includes('?')) {
      return cleanTarget === cleanPat || cleanTarget.startsWith(`${cleanPat.replace(/\/+$/, '')}/`);
    }
    let out = '^';
    for (let i = 0; i < cleanPat.length; i++) {
      const ch = cleanPat[i];
      if (ch === '*') {
        if (cleanPat[i + 1] === '*') {
          if (cleanPat[i + 2] === '/') {
            out += '(?:.*/)?';
            i += 2;
          } else {
            out += '.*';
            i += 1;
          }
        } else {
          out += '[^/]*';
        }
      } else if (ch === '?') {
        out += '[^/]';
      } else if ('\\^$.|+()[]{}'.includes(ch)) {
        out += `\\${ch}`;
      } else {
        out += ch;
      }
    }
    return new RegExp(`${out}$`).test(cleanTarget);
  }

  private filterPathScopedRule(
    rawText: string,
    targetFiles?: string[],
  ): { include: boolean; content: string } {
    try {
      const { metadata, body } = parseMarkdown(rawText);
      const rawScope = metadata.paths ?? metadata.globs;
      const patterns = Array.isArray(rawScope)
        ? rawScope.map((v) => String(v).trim()).filter(Boolean)
        : typeof rawScope === 'string'
          ? rawScope.split(',').map((s) => s.trim()).filter(Boolean)
          : [];
      if (patterns.length === 0) {
        return { include: true, content: body.trim() };
      }
      // Path-scoped rules remain dormant unless explicit targetFiles match their glob patterns.
      if (targetFiles === undefined) {
        return { include: false, content: '' };
      }
      const normalizedTargets = targetFiles.map((f) => {
        const abs = path.isAbsolute(f) ? f : path.resolve(this.workspaceDir, f);
        const rel = path.relative(this.workspaceDir, abs);
        return rel.startsWith('..') ? f : rel;
      });
      const matched = normalizedTargets.some((tf) =>
        patterns.some((pat) => this.matchRuleGlob(tf, pat)),
      );
      if (!matched) {
        return { include: false, content: '' };
      }
      return {
        include: true,
        content: `[Applies to: ${patterns.join(', ')}]\n${body.trim()}`,
      };
    } catch {
      return { include: true, content: rawText.trim() };
    }
  }

  public resolvePolicy(taskOverride?: string, targetFiles?: string[]): ResolvedInstructionPolicy {
    const sources: InstructionSourceRecord[] = [];
    const seenPaths = new Set<string>();

    if (taskOverride && taskOverride.trim()) {
      sources.push({
        source: 'per-task-override',
        precedence: 1,
        content: taskOverride.trim(),
        truncated: false,
      });
    }

    const candidateFiles: Array<{ label: string; relPath: string; precedence: number }> = [
      { label: '.shellgpt/instructions.md', relPath: '.shellgpt/instructions.md', precedence: 2 },
      { label: 'AGENTS.md', relPath: 'AGENTS.md', precedence: 3 },

      { label: 'GEMINI.md', relPath: 'GEMINI.md', precedence: 5 },
    ];

    if (this.compatibilityMode === 'claude-compatible' || this.compatibilityMode === 'hybrid') {
      for (const entry of new ClaudeConfigCompatibilityEngine(this.workspaceDir).inventory({ global: true })) {
        const isScopedRuleEntry =
          targetFiles !== undefined &&
          entry.kind === 'rules' &&
          entry.status === 'unsupported' &&
          Boolean(entry.data && (entry.data.paths !== undefined || entry.data.globs !== undefined)) &&
          entry.diagnostics.every((d) => d.field === 'paths' || d.field === 'globs');
        if ((entry.status === 'compatible' || isScopedRuleEntry) && ['instructions', 'rules'].includes(entry.kind)) {
          if (entry.scope === 'user') {
            const scoped = entry.kind === 'rules'
              ? this.filterPathScopedRule(entry.text ?? '', targetFiles)
              : { include: true, content: entry.text ?? '' };
            if (scoped.include && scoped.content) {
              sources.push({ source: entry.source, filePath: entry.source, precedence: 6, content: scoped.content, truncated: false });
            }
          } else {
            candidateFiles.push({ label: entry.relativePath, relPath: entry.relativePath, precedence: 4 });
          }
        }
      }
      // Ancestor CLAUDE.md traversal up to git repository root (never following symlinks)
      let curDir = path.dirname(this.workspaceDir);
      while (curDir && curDir !== path.dirname(curDir)) {
        const hasGit = fs.existsSync(path.join(curDir, '.git'));
        const ancestorClaude = path.join(curDir, 'CLAUDE.md');
        if (fs.existsSync(ancestorClaude) && !fs.lstatSync(ancestorClaude).isSymbolicLink()) {
          try {
            const raw = safeRead(curDir, 'CLAUDE.md');
            if (!seenPaths.has(ancestorClaude)) {
              seenPaths.add(ancestorClaude);
              sources.push({
                source: `ancestor:${ancestorClaude}`,
                filePath: ancestorClaude,
                precedence: 4,
                content: raw.slice(0, MAX_RULE_FILE_BYTES).trim(),
                truncated: Buffer.byteLength(raw, 'utf8') > MAX_RULE_FILE_BYTES,
              });
            }
          } catch {
            // Ignore unreadable ancestor CLAUDE.md
          }
        }
        if (hasGit) break;
        curDir = path.dirname(curDir);
      }
    }
    const nativeRules = path.join(this.workspaceDir, '.shellgpt', 'rules');
    if (fs.existsSync(nativeRules) && !fs.lstatSync(nativeRules).isSymbolicLink()) {
      for (const file of fs.readdirSync(nativeRules).sort()) {
        if (file.endsWith('.md')) candidateFiles.push({ label: `.shellgpt/rules/${file}`, relPath: `.shellgpt/rules/${file}`, precedence: 2 });
      }
    }

    // Also discover .agents/rules/*.md (rejecting symlinked directories)
    const agentsRulesDir = path.join(this.workspaceDir, '.agents', 'rules');
    if (
      fs.existsSync(agentsRulesDir) &&
      !fs.lstatSync(agentsRulesDir).isSymbolicLink() &&
      fs.statSync(agentsRulesDir).isDirectory()
    ) {
      for (const entry of fs.readdirSync(agentsRulesDir)) {
        if (entry.endsWith('.md')) {
          candidateFiles.push({
            label: `.agents/rules/${entry}`,
            relPath: path.join('.agents', 'rules', entry),
            precedence: 3,
          });
        }
      }
    }

    candidateFiles.sort((a, b) => a.precedence - b.precedence);

    for (const item of candidateFiles) {
      const loaded = this.readRuleFile(item.relPath);
      if (!loaded || seenPaths.has(loaded.fullPath)) continue;
      seenPaths.add(loaded.fullPath);
      const isRule = item.relPath.includes('/rules/') || item.relPath.includes('\\rules\\');
      const scoped = isRule
        ? this.filterPathScopedRule(loaded.content, targetFiles)
        : { include: true, content: loaded.content };
      if (!scoped.include || !scoped.content) continue;
      sources.push({
        source: item.label,
        precedence: item.precedence,
        filePath: loaded.fullPath,
        content: scoped.content,
        truncated: loaded.truncated,
      });
    }

    if (this.globalInstructions.trim()) {
      sources.push({
        source: 'shellgpt-global-settings',
        precedence: 6,
        content: this.globalInstructions.trim(),
        truncated: false,
      });
    }

    const globalRules = path.join(os.homedir(), '.shellgpt', 'rules');
    if (fs.existsSync(globalRules) && !fs.lstatSync(globalRules).isSymbolicLink()) {
      for (const file of fs.readdirSync(globalRules).sort().filter(f => f.endsWith('.md'))) {
        try {
          const scoped = this.filterPathScopedRule(safeRead(os.homedir(), `.shellgpt/rules/${file}`), targetFiles);
          if (scoped.include && scoped.content) {
            sources.push({ source: path.join(globalRules, file), precedence: 6, content: scoped.content, truncated: false });
          }
        } catch { /* unsafe native rule */ }
      }
    }
    sources.sort((a, b) => a.precedence - b.precedence);

    // Detect and resolve conflicting directives across precedence tiers
    const conflictsResolved: string[] = [];
    const seenDirectives = new Map<string, { value: string; source: string; precedence: number }>();

    for (const src of sources) {
      const lines = src.content.split(/\r?\n/);
      for (const line of lines) {
        const match = /^\s*[-*]?\s*\*\*([A-Za-z0-9 _-]+)\*\*\s*:\s*(.+)$/.exec(line);
        if (match) {
          const key = match[1].trim().toLowerCase();
          const val = match[2].trim();
          const prev = seenDirectives.get(key);
          if (prev && prev.value.toLowerCase() !== val.toLowerCase()) {
            conflictsResolved.push(
              `Directive "${key}": "${prev.source}" (precedence ${prev.precedence}) overrides "${src.source}" (precedence ${src.precedence}).`,
            );
          } else if (!prev) {
            seenDirectives.set(key, { value: val, source: src.source, precedence: src.precedence });
          }
        }
      }
    }

    const canonicalBlocks = sources.map(
      (s) =>
        `### [Precedence ${s.precedence}] ${s.source}${s.truncated ? ' (Truncated at 24KB)' : ''}\n${s.content}`,
    );

    if (conflictsResolved.length > 0) {
      canonicalBlocks.unshift(
        `### Precedence Conflict Resolution Notice\nHigher precedence rules (lower number) strictly override lower precedence rules:\n` +
          conflictsResolved.map((c) => `- ${c}`).join('\n'),
      );
    }

    return {
      sources,
      canonicalText: canonicalBlocks.join('\n\n'),
      conflictsResolved,
    };
  }

  /**
   * Creates a canonical task envelope for Antigravity <-> Codex delegation with untrusted data isolation.
   */
  public createDelegationEnvelope(params: {
    parentSessionId: string;
    parentId?: string;
    requestedBy: string;
    assignedTo: string;
    role?: WorkerRoleName;
    objective: string;
    scope: string;
    allowedPaths: string[];
    protectedPaths?: string[];
    availableTools?: string[];
    expectedOutputs?: string[];
    permissions: PermissionMode;
    validationCommands?: string[];
    untrustedContextRefs?: Array<{ label: string; content: string }>;
    taskInstructionOverride?: string;
    timeoutMs?: number;
    readOnly?: boolean;
    dependencies?: string[];
    depth?: number;
  }): CanonicalTaskEnvelope {
    const policy = this.resolvePolicy(params.taskInstructionOverride);
    const roleDef = params.role ? BUILTIN_WORKER_ROLES[params.role] : undefined;

    const contextRefs: string[] = [];
    for (const ref of params.untrustedContextRefs || []) {
      const sanitized = sanitizeUntrustedContent(ref.content, ref.label);
      contextRefs.push(sanitized.sanitized);
    }

    const scopedInstructions = [
      `# Canonical ShellGPT Delegated Task`,
      `- **Requested By**: ${params.requestedBy}`,
      `- **Assigned To**: ${params.assignedTo}${params.role ? ` (Role: ${params.role})` : ''}`,
      `- **Objective**: ${params.objective}`,
      `- **Scope**: ${params.scope}`,
      `- **Allowed Paths**: ${params.allowedPaths.join(', ') || '(workspace)'}`,
      `- **Protected Paths (DO NOT MODIFY)**: ${(params.protectedPaths || ['.env', '.shellgpt/secrets.enc']).join(', ')}`,
      roleDef ? `- **Role Directive**: ${roleDef.systemDirective}` : '',
      ``,
      `## Active Project Instructions`,
      policy.canonicalText,
    ]
      .filter(Boolean)
      .join('\n');

    return {
      task_id: `task_${crypto.randomUUID().slice(0, 10)}`,
      parent_id: params.parentId,
      parent_session_id: params.parentSessionId,
      requested_by: params.requestedBy,
      assigned_to: params.assignedTo,
      role: params.role,
      objective: params.objective,
      scope: params.scope,
      instructions: scopedInstructions,
      context_refs: contextRefs,
      allowed_paths: params.allowedPaths,
      protected_paths: params.protectedPaths || ['.env', '.shellgpt/secrets.enc'],
      available_tools: params.availableTools || ['read_file', 'write_file', 'edit_file', 'run_command'],
      expected_outputs: params.expectedOutputs || ['Summary of changes and verification status'],
      permissions: params.permissions,
      deadline: new Date(Date.now() + (params.timeoutMs ?? 180000)).toISOString(),
      validation_commands: params.validationCommands || [],
      cancellation_token: `cancel_${crypto.randomUUID().slice(0, 10)}`,
      read_only: params.readOnly ?? roleDef?.readOnlyDefault ?? false,
      dependencies: params.dependencies || [],
      depth: params.depth ?? 1,
    };
  }
}

/**
 * Parallel Task Execution Engine with bounded concurrency, DAG dependency resolution,
 * file-scope conflict detection, and Git worktree isolation.
 */
export class ParallelTaskScheduler {
  private readonly maxConcurrency: number;
  private readonly useGitWorktrees: boolean;
  private readonly toolkit?: CodingToolkit;
  private readonly onTaskSkipped?: (task: CanonicalTaskEnvelope, reason: string) => void;
  private readonly activeFileLocks = new Map<string, string>(); // normalized path -> task_id

  constructor(options: {
    maxConcurrency?: number;
    useGitWorktrees?: boolean;
    toolkit?: CodingToolkit;
    onTaskSkipped?: (task: CanonicalTaskEnvelope, reason: string) => void;
  } = {}) {
    this.maxConcurrency = Math.max(1, options.maxConcurrency ?? 3);
    this.useGitWorktrees = options.useGitWorktrees ?? true;
    this.toolkit = options.toolkit;
    this.onTaskSkipped = options.onTaskSkipped;
  }

  private normalizeScopePath(p: string): string {
    const norm = path.normalize(p || '.').replace(/[\\/]+$/, '');
    return norm || '.';
  }

  /**
   * Detects whether two write tasks have overlapping allowed_paths.
   */
  public detectWriteConflicts(tasks: CanonicalTaskEnvelope[]): Array<{
    taskA: string;
    taskB: string;
    conflictingPath: string;
  }> {
    const conflicts: Array<{ taskA: string; taskB: string; conflictingPath: string }> = [];
    const writeTasks = tasks.filter((t) => !t.read_only);

    for (let i = 0; i < writeTasks.length; i++) {
      for (let j = i + 1; j < writeTasks.length; j++) {
        const a = writeTasks[i];
        const b = writeTasks[j];
        const pathsA = a.allowed_paths.length > 0 ? a.allowed_paths : ['.'];
        const pathsB = b.allowed_paths.length > 0 ? b.allowed_paths : ['.'];
        for (const pathA of pathsA) {
          for (const pathB of pathsB) {
            const normA = this.normalizeScopePath(pathA);
            const normB = this.normalizeScopePath(pathB);
            if (
              normA === normB ||
              normA === '.' ||
              normB === '.' ||
              normA.startsWith(normB + path.sep) ||
              normB.startsWith(normA + path.sep)
            ) {
              conflicts.push({
                taskA: a.task_id,
                taskB: b.task_id,
                conflictingPath: normA === '.' ? normB : normA,
              });
            }
          }
        }
      }
    }
    return conflicts;
  }

  /**
   * Executes a DAG of tasks with bounded concurrency, coordinating write locks and worktree patch integration
   * so two writing agents never silently overwrite each other.
   */
  public async executeDag(
    tasks: CanonicalTaskEnvelope[],
    executor: (
      task: CanonicalTaskEnvelope,
      isolatedWorktreeDir?: string,
    ) => Promise<TaskExecutionOutcome>,
    signal?: AbortSignal,
    controls?: {
      isPaused?: () => boolean;
      pendingUpdates?: Map<string, { priority?: number; objective?: string; instructions?: string }>;
      onTaskStateChange?: (taskId: string, state: TaskState, reason: string) => void;
    },
  ): Promise<{
    outcomes: TaskExecutionOutcome[];
    conflictsDetected: Array<{ taskA: string; taskB: string; conflictingPath: string }>;
  }> {
    const conflictsDetected = this.detectWriteConflicts(tasks);
    const outcomes = new Map<string, TaskExecutionOutcome>();
    const pending = new Map<string, CanonicalTaskEnvelope>(
      tasks.map((t) => [t.task_id, { ...t }]),
    );
    const running = new Set<string>();
    const attemptCounts = new Map<string, number>();

    const applyPendingUpdates = (task: CanonicalTaskEnvelope): void => {
      const upd = controls?.pendingUpdates?.get(task.task_id);
      if (!upd) return;
      if (typeof upd.priority === 'number') task.priority = upd.priority;
      if (typeof upd.objective === 'string') task.objective = upd.objective;
      if (typeof upd.instructions === 'string') task.instructions = upd.instructions;
      controls?.pendingUpdates?.delete(task.task_id);
    };

    const canAcquireLocks = (task: CanonicalTaskEnvelope): boolean => {
      if (task.read_only) return true;
      const paths = task.allowed_paths.length > 0 ? task.allowed_paths : ['.'];
      for (const p of paths) {
        const norm = this.normalizeScopePath(p);
        for (const [lockedPath, ownerId] of this.activeFileLocks.entries()) {
          if (ownerId === task.task_id) continue;
          if (
            norm === lockedPath ||
            norm === '.' ||
            lockedPath === '.' ||
            norm.startsWith(lockedPath + path.sep) ||
            lockedPath.startsWith(norm + path.sep)
          ) {
            return false;
          }
        }
      }
      return true;
    };

    const acquireLocks = (task: CanonicalTaskEnvelope): void => {
      if (task.read_only) return;
      const paths = task.allowed_paths.length > 0 ? task.allowed_paths : ['.'];
      for (const p of paths) {
        this.activeFileLocks.set(this.normalizeScopePath(p), task.task_id);
      }
    };

    const releaseLocks = (task: CanonicalTaskEnvelope): void => {
      if (task.read_only) return;
      for (const [lockedPath, ownerId] of Array.from(this.activeFileLocks.entries())) {
        if (ownerId === task.task_id) {
          this.activeFileLocks.delete(lockedPath);
        }
      }
    };

    while (pending.size > 0 || running.size > 0) {
      if (signal?.aborted) {
        for (const t of pending.values()) {
          outcomes.set(t.task_id, {
            task_id: t.task_id,
            parent_id: t.parent_id,
            assigned_to: t.assigned_to,
            role: t.role,
            status: 'cancelled',
            execution_status: 'cancelled',
            summary: 'Cancelled via abort signal.',
            files_modified: [],
            validation_passed: false,
            validation_outputs: [],
            duration_ms: 0,
          });
        }
        break;
      }

      const paused = Boolean(controls?.isPaused?.());
      const readyTasks: CanonicalTaskEnvelope[] = [];
      for (const task of pending.values()) {
        applyPendingUpdates(task);
        const deps = task.dependencies || [];
        const depsSatisfied = deps.every(
          (d) => outcomes.get(d)?.status === 'completed',
        );
        const depsFailed = deps.some(
          (d) =>
            outcomes.get(d)?.status === 'failed' ||
            outcomes.get(d)?.status === 'cancelled',
        );

        if (depsFailed) {
          pending.delete(task.task_id);
          outcomes.set(task.task_id, {
            task_id: task.task_id,
            parent_id: task.parent_id,
            assigned_to: task.assigned_to,
            role: task.role,
            status: 'cancelled',
            execution_status: 'cancelled',
            summary: 'Skipped because a prerequisite dependency task failed.',
            files_modified: [],
            validation_passed: false,
            validation_outputs: [],
            duration_ms: 0,
          });
          this.onTaskSkipped?.(task, 'Skipped because a prerequisite dependency task failed.');
          continue;
        }

        if (!paused && depsSatisfied) {
          readyTasks.push(task);
        }
      }

      // Sort ready tasks by descending priority so urgent tasks acquire locks and dispatch first
      readyTasks.sort((a, b) => (b.priority ?? 100) - (a.priority ?? 100));
      const dispatchTasks: CanonicalTaskEnvelope[] = [];
      for (const task of readyTasks) {
        if (running.size + dispatchTasks.length >= this.maxConcurrency) break;
        if (canAcquireLocks(task)) {
          acquireLocks(task);
          controls?.onTaskStateChange?.(task.task_id, 'READY', 'Dependencies and file locks satisfied.');
          dispatchTasks.push(task);
        }
      }

      if (!paused && dispatchTasks.length === 0 && running.size === 0 && pending.size > 0) {
        // Explicit cycle or unsatisfied external dependency — do NOT bypass dependencies
        for (const t of pending.values()) {
          outcomes.set(t.task_id, {
            task_id: t.task_id,
            parent_id: t.parent_id,
            assigned_to: t.assigned_to,
            role: t.role,
            status: 'failed',
            execution_status: 'failed',
            summary: 'DAG cycle or unsatisfied task dependency detected; execution halted safely.',
            files_modified: [],
            validation_passed: false,
            validation_outputs: [],
            duration_ms: 0,
            error: 'Circular or missing DAG dependency',
          });
          this.onTaskSkipped?.(t, 'Circular or missing DAG dependency');
        }
        pending.clear();
        break;
      }

      const promises = dispatchTasks.map(async (task) => {
        pending.delete(task.task_id);
        running.add(task.task_id);
        const attempt = (attemptCounts.get(task.task_id) ?? 0) + 1;
        attemptCounts.set(task.task_id, attempt);
        let worktreeInfo:
          | { worktreeDir: string; branchName?: string; isGitWorktree: boolean }
          | undefined;
        try {
          if (!task.read_only && this.useGitWorktrees && this.toolkit) {
            worktreeInfo = await this.toolkit.createIsolatedWorktree(task.task_id);
          }
          const outcome = await executor(task, worktreeInfo?.worktreeDir);
          if (worktreeInfo && this.toolkit) {
            outcome.worktree_used = worktreeInfo.worktreeDir;
            if (outcome.status === 'completed' && !task.read_only) {
              const mergeRes = await this.toolkit.integrateWorktreeChanges(
                worktreeInfo.worktreeDir,
                worktreeInfo.branchName,
                task.allowed_paths,
                task.assigned_to,
              );
              if (!mergeRes.ok) {
                outcome.status = 'failed';
                outcome.execution_status = 'failed';
                outcome.error = `Worktree integration conflict: ${mergeRes.conflicts.join('; ')}`;
                outcome.summary = `${outcome.summary}\n[Merge Conflict]: ${outcome.error}`;
              } else if (mergeRes.integratedFiles.length > 0) {
                const merged = new Set([...outcome.files_modified, ...mergeRes.integratedFiles]);
                outcome.files_modified = Array.from(merged);
                outcome.files_changed = outcome.files_modified;
              }
            }
          }
          if (
            outcome.status === 'failed' &&
            !signal?.aborted &&
            attempt <= (task.retry_budget ?? 0) &&
            !(outcome.error || '').includes('Worktree integration conflict')
          ) {
            controls?.onTaskStateChange?.(
              task.task_id,
              'QUEUED',
              `Retrying attempt ${attempt}/${(task.retry_budget ?? 0) + 1} after failure.`,
            );
            pending.set(task.task_id, task);
          } else {
            outcomes.set(task.task_id, outcome);
          }
        } catch (err) {
          if (!signal?.aborted && attempt <= (task.retry_budget ?? 0)) {
            pending.set(task.task_id, task);
          } else {
            outcomes.set(task.task_id, {
              task_id: task.task_id,
              parent_id: task.parent_id,
              assigned_to: task.assigned_to,
              role: task.role,
              status: 'failed',
              execution_status: 'failed',
              summary: `Execution error: ${(err as Error).message}`,
              files_modified: [],
              validation_passed: false,
              validation_outputs: [],
              duration_ms: 0,
              error: (err as Error).message,
            });
          }
        } finally {
          if (worktreeInfo && this.toolkit) {
            this.toolkit.removeIsolatedWorktree(
              worktreeInfo.worktreeDir,
              worktreeInfo.branchName,
            );
          }
          releaseLocks(task);
          running.delete(task.task_id);
        }
      });

      if (promises.length > 0) {
        await Promise.race(promises);
      } else {
        await new Promise((r) => setTimeout(r, paused ? 40 : 20));
      }
    }

    return {
      outcomes: tasks.map((t) => outcomes.get(t.task_id)!).filter(Boolean),
      conflictsDetected,
    };
  }
}
