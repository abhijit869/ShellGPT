import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { redactSecrets } from '@shellgpt/telemetry';

export interface SessionRecord {
  id: string;
  title: string;
  workspaceDir: string;
  primaryAgent: string;
  activeModel: string;
  executionMode: string;
  permissionMode: string;
  parentSessionId?: string;
  summary: string;
  createdAt: string;
  updatedAt: string;
}

export interface SessionMessage {
  id: string;
  sessionId: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  agent?: string;
  model?: string;
  tokenEstimate: number;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface CheckpointSnapshot {
  id: string;
  sessionId: string;
  label: string;
  gitHead?: string;
  filesSnapshot: Record<string, string | null>; // relative path -> content or null if did not exist
  createdAt: string;
}

export interface TaskPlanStep {
  id: string;
  title: string;
  assignedAgent: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped';
  files: string[];
  verification?: string;
}

export interface TaskPlanRecord {
  id: string;
  sessionId: string;
  title: string;
  steps: TaskPlanStep[];
  status: 'draft' | 'active' | 'completed' | 'failed';
  createdAt: string;
  updatedAt: string;
}

export interface NeutralContextTransferSummary {
  sessionId: string;
  workspaceDir: string;
  previousAgent: string;
  targetAgent: string;
  objectiveSummary: string;
  completedActions: string[];
  pendingTasks: string[];
  modifiedFiles: string[];
  recentConversation: Array<{ role: string; content: string }>;
  unresolvedErrors?: string[];
  applicableInstructions?: string;
  previousDecisions?: string[];
  relevantFilesAndArtifacts?: string[];
  repositoryState?: {
    branch?: string;
    modifiedFiles: string[];
    untrackedFiles: string[];
  };
  compactedAt: string;
}

export type CrossAgentContextEnvelope = NeutralContextTransferSummary;

export type PersistedTaskState =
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

export interface PersistedTaskRecord {
  taskId: string;
  parentTaskId?: string;
  sessionId: string;
  agentId: string;
  objective: string;
  state: PersistedTaskState;
  pid: number;
  depth: number;
  priority: number;
  retryBudget: number;
  costBudgetUsd?: number;
  dependencies: string[];
  expectedArtifacts: string[];
  validationCommands: string[];
  permissionsMode?: string;
  cancellationRequested: boolean;
  filesModified: string[];
  artifacts: Array<Record<string, unknown>>;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export interface TaskStateTransitionRecord {
  id: string;
  taskId: string;
  sessionId: string;
  fromState: PersistedTaskState | 'NONE';
  toState: PersistedTaskState;
  reason: string;
  pid: number;
  timestamp: string;
}

export interface PersistedTestResultRecord {
  id: string;
  sessionId: string;
  taskId?: string;
  command: string;
  passed: boolean;
  exitCode: number | null;
  output: string;
  durationMs: number;
  createdAt: string;
}

export type ToolEffectStatus =
  | 'started'
  | 'completed'
  | 'failed'
  | 'PENDING'
  | 'STARTED'
  | 'EFFECT_VERIFIED'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED'
  | 'UNKNOWN_EFFECT'
  | 'RECONCILIATION_REQUIRED';

export interface ToolEffectRecord {
  executionId: string;
  requestId: string;
  sessionId: string;
  taskId?: string;
  toolName: string;
  argsHash: string;
  idempotencyKey?: string;
  sideEffectClass: 'read' | 'write' | 'external';
  status: ToolEffectStatus;
  outputSummary: string;
  reconciledNote?: string;
  createdAt: string;
}

export interface PersistedRoutingOutcome {
  id: string;
  workspaceDir: string;
  timestamp: string;
  providerId: string;
  model: string;
  taskType: string;
  strategy: string;
  success: boolean;
  verified: boolean;
  verificationSource?: string;
  latencyMs: number;
  statusCode?: number;
  error?: string;
}

export interface PersistedRoutingStats {
  providerId: string;
  model: string;
  taskType: string;
  totalCount: number;
  successCount: number;
  verifiedCount: number;
  failureCount: number;
  verifiedRate: number;
  avgLatencyMs: number;
  lastTimestamp: string;
}

export interface ExternalStorageAdapter {
  name: string;
  saveSession(session: SessionRecord): Promise<void>;
  loadSession(sessionId: string): Promise<SessionRecord | undefined>;
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

export class MemoryManager {
  private readonly db: DatabaseSync;
  private readonly workspaceDir: string;
  private readonly getSecrets: () => string[];
  private externalAdapter?: ExternalStorageAdapter;
  private ftsEnabled = false;

  constructor(
    workspaceDir: string = process.cwd(),
    dbPathRelative = '.shellgpt/shellgpt.db',
    getSecrets: () => string[] = () => [],
  ) {
    this.workspaceDir = path.resolve(workspaceDir);
    this.getSecrets = getSecrets;
    const resolvedDbPath =
      dbPathRelative === ':memory:'
        ? ':memory:'
        : path.resolve(this.workspaceDir, dbPathRelative);
    if (resolvedDbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(resolvedDbPath), { recursive: true });
    }
    this.db = new DatabaseSync(resolvedDbPath);
    this.initializeSchema();
  }

  public setExternalAdapter(adapter: ExternalStorageAdapter): void {
    this.externalAdapter = adapter;
  }

  private redact(text: string): string {
    return redactSecrets(text, this.getSecrets());
  }

  private initializeSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        workspace_dir TEXT NOT NULL,
        primary_agent TEXT NOT NULL,
        active_model TEXT NOT NULL,
        execution_mode TEXT NOT NULL,
        permission_mode TEXT NOT NULL,
        parent_session_id TEXT,
        summary TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        agent TEXT,
        model TEXT,
        token_estimate INTEGER NOT NULL DEFAULT 0,
        metadata_json TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agent_results (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        parent_task_id TEXT,
        agent TEXT NOT NULL,
        status TEXT NOT NULL,
        objective TEXT NOT NULL,
        output_json TEXT NOT NULL,
        files_changed_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tool_events (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        task_id TEXT,
        tool_name TEXT NOT NULL,
        args_json TEXT NOT NULL,
        result_json TEXT NOT NULL,
        status TEXT NOT NULL,
        duration_ms INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS task_plans (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        title TEXT NOT NULL,
        steps_json TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS checkpoints (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        label TEXT NOT NULL,
        git_head TEXT,
        files_snapshot_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS permission_decisions (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        actor TEXT NOT NULL,
        category TEXT NOT NULL,
        target TEXT NOT NULL,
        decision TEXT NOT NULL,
        reason TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS provider_usage (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        input_tokens TEXT NOT NULL,
        output_tokens TEXT NOT NULL,
        cost_usd TEXT NOT NULL,
        measurement_type TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS error_history (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        component TEXT NOT NULL,
        error_type TEXT NOT NULL,
        message TEXT NOT NULL,
        recoverable INTEGER NOT NULL,
        resolved INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS project_memories (
        id TEXT PRIMARY KEY,
        workspace_dir TEXT NOT NULL,
        key TEXT NOT NULL,
        content TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tasks (
        task_id TEXT PRIMARY KEY,
        parent_task_id TEXT,
        session_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        objective TEXT NOT NULL,
        state TEXT NOT NULL,
        pid INTEGER NOT NULL,
        depth INTEGER NOT NULL DEFAULT 0,
        priority INTEGER NOT NULL DEFAULT 100,
        retry_budget INTEGER NOT NULL DEFAULT 0,
        cost_budget_usd REAL,
        dependencies_json TEXT NOT NULL DEFAULT '[]',
        expected_artifacts_json TEXT NOT NULL DEFAULT '[]',
        validation_commands_json TEXT NOT NULL DEFAULT '[]',
        permissions_mode TEXT,
        cancellation_requested INTEGER NOT NULL DEFAULT 0,
        files_modified_json TEXT NOT NULL DEFAULT '[]',
        artifacts_json TEXT NOT NULL DEFAULT '[]',
        error_text TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    const existingCols = new Set(
      (
        this.db.prepare('PRAGMA table_info(tasks)').all() as Array<{ name?: string }>
      ).map((c) => String(c.name || '')),
    );
    const taskColumnMigrations: Array<[string, string]> = [
      ['priority', 'INTEGER NOT NULL DEFAULT 100'],
      ['retry_budget', 'INTEGER NOT NULL DEFAULT 0'],
      ['cost_budget_usd', 'REAL'],
      ['dependencies_json', "TEXT NOT NULL DEFAULT '[]'"],
      ['expected_artifacts_json', "TEXT NOT NULL DEFAULT '[]'"],
      ['validation_commands_json', "TEXT NOT NULL DEFAULT '[]'"],
      ['permissions_mode', 'TEXT'],
      ['cancellation_requested', 'INTEGER NOT NULL DEFAULT 0'],
    ];
    for (const [col, def] of taskColumnMigrations) {
      if (!existingCols.has(col)) {
        this.db.exec(`ALTER TABLE tasks ADD COLUMN ${col} ${def};`);
      }
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS task_transitions (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        from_state TEXT NOT NULL,
        to_state TEXT NOT NULL,
        reason TEXT NOT NULL,
        pid INTEGER NOT NULL,
        timestamp TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS test_results (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        task_id TEXT,
        command TEXT NOT NULL,
        passed INTEGER NOT NULL,
        exit_code INTEGER,
        output TEXT NOT NULL,
        duration_ms INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tool_effects (
        execution_id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        task_id TEXT,
        tool_name TEXT NOT NULL,
        args_hash TEXT NOT NULL,
        side_effect_class TEXT NOT NULL,
        status TEXT NOT NULL,
        output_summary TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS active_runs (
        task_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        pid INTEGER NOT NULL,
        agent_id TEXT NOT NULL,
        status TEXT NOT NULL,
        started_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS routing_outcomes (
        id TEXT PRIMARY KEY,
        workspace_dir TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        model TEXT NOT NULL,
        task_type TEXT NOT NULL DEFAULT 'general',
        strategy TEXT NOT NULL DEFAULT 'priority',
        success INTEGER NOT NULL,
        verified INTEGER NOT NULL DEFAULT 0,
        verification_source TEXT,
        latency_ms REAL NOT NULL DEFAULT 0,
        status_code INTEGER,
        error_text TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_routing_outcomes_ws_cand
        ON routing_outcomes(workspace_dir, provider_id, model);
    `);

    for (const alterSql of [
      `ALTER TABLE tool_effects ADD COLUMN idempotency_key TEXT`,
      `ALTER TABLE tool_effects ADD COLUMN reconciled_note TEXT`,
    ]) {
      try {
        this.db.exec(alterSql);
      } catch {
        // Column already exists
      }
    }

    try {
      this.db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
          message_id UNINDEXED,
          session_id UNINDEXED,
          workspace_dir UNINDEXED,
          content
        );
      `);
      this.ftsEnabled = true;
    } catch {
      this.ftsEnabled = false;
    }
  }

  public createSession(params: {
    title?: string;
    primaryAgent?: string;
    activeModel?: string;
    executionMode?: string;
    permissionMode?: string;
    parentSessionId?: string;
  } = {}): SessionRecord {
    const now = new Date().toISOString();
    const record: SessionRecord = {
      id: `sess_${crypto.randomUUID().slice(0, 12)}`,
      title: this.redact(params.title || 'New ShellGPT Session'),
      workspaceDir: this.workspaceDir,
      primaryAgent: params.primaryAgent || 'auto',
      activeModel: params.activeModel || 'default',
      executionMode: params.executionMode || 'auto',
      permissionMode: params.permissionMode || 'ask',
      parentSessionId: params.parentSessionId,
      summary: '',
      createdAt: now,
      updatedAt: now,
    };

    this.db
      .prepare(
        `INSERT INTO sessions (
          id, title, workspace_dir, primary_agent, active_model,
          execution_mode, permission_mode, parent_session_id, summary, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.title,
        record.workspaceDir,
        record.primaryAgent,
        record.activeModel,
        record.executionMode,
        record.permissionMode,
        record.parentSessionId ?? null,
        record.summary,
        record.createdAt,
        record.updatedAt,
      );

    if (this.externalAdapter) {
      void this.externalAdapter.saveSession(record);
    }
    return record;
  }

  public getSession(sessionId: string, enforceWorkspace = true): SessionRecord | undefined {
    const row = this.db
      .prepare(`SELECT * FROM sessions WHERE id = ?`)
      .get(sessionId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    if (enforceWorkspace && row.workspace_dir !== this.workspaceDir) {
      return undefined;
    }
    return {
      id: String(row.id),
      title: String(row.title),
      workspaceDir: String(row.workspace_dir),
      primaryAgent: String(row.primary_agent),
      activeModel: String(row.active_model),
      executionMode: String(row.execution_mode),
      permissionMode: String(row.permission_mode),
      parentSessionId: row.parent_session_id ? String(row.parent_session_id) : undefined,
      summary: String(row.summary || ''),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  public listSessions(includeAllWorkspaces = false): SessionRecord[] {
    const rows = (
      includeAllWorkspaces
        ? this.db.prepare(`SELECT * FROM sessions ORDER BY updated_at DESC`).all()
        : this.db
            .prepare(`SELECT * FROM sessions WHERE workspace_dir = ? ORDER BY updated_at DESC`)
            .all(this.workspaceDir)
    ) as Array<Record<string, unknown>>;

    return rows.map((row) => ({
      id: String(row.id),
      title: String(row.title),
      workspaceDir: String(row.workspace_dir),
      primaryAgent: String(row.primary_agent),
      activeModel: String(row.active_model),
      executionMode: String(row.execution_mode),
      permissionMode: String(row.permission_mode),
      parentSessionId: row.parent_session_id ? String(row.parent_session_id) : undefined,
      summary: String(row.summary || ''),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    }));
  }

  public renameSession(sessionId: string, newTitle: string): boolean {
    const existing = this.getSession(sessionId);
    if (!existing) return false;
    const now = new Date().toISOString();
    this.db
      .prepare(`UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?`)
      .run(this.redact(newTitle), now, sessionId);
    return true;
  }

  public updateSessionAgent(sessionId: string, primaryAgent: string, activeModel?: string): void {
    const now = new Date().toISOString();
    if (activeModel) {
      this.db
        .prepare(
          `UPDATE sessions SET primary_agent = ?, active_model = ?, updated_at = ? WHERE id = ?`,
        )
        .run(primaryAgent, activeModel, now, sessionId);
    } else {
      this.db
        .prepare(`UPDATE sessions SET primary_agent = ?, updated_at = ? WHERE id = ?`)
        .run(primaryAgent, now, sessionId);
    }
  }

  public forkSession(sourceSessionId: string, newTitle?: string): SessionRecord | undefined {
    const source = this.getSession(sourceSessionId);
    if (!source) return undefined;

    const forked = this.createSession({
      title: newTitle || `${source.title} (Fork)`,
      primaryAgent: source.primaryAgent,
      activeModel: source.activeModel,
      executionMode: source.executionMode,
      permissionMode: source.permissionMode,
      parentSessionId: source.id,
    });

    if (source.summary) {
      this.db
        .prepare(`UPDATE sessions SET summary = ? WHERE id = ?`)
        .run(source.summary, forked.id);
      forked.summary = source.summary;
    }

    const messages = this.getMessages(sourceSessionId);
    for (const msg of messages) {
      this.addMessage({
        sessionId: forked.id,
        role: msg.role,
        content: msg.content,
        agent: msg.agent,
        model: msg.model,
        metadata: msg.metadata,
      });
    }

    return forked;
  }

  public deleteSession(sessionId: string): boolean {
    const existing = this.getSession(sessionId);
    if (!existing) return false;
    const tables = [
      'messages',
      'agent_results',
      'tool_events',
      'task_plans',
      'checkpoints',
      'permission_decisions',
      'provider_usage',
      'error_history',
      'tasks',
      'task_transitions',
      'test_results',
    ];
    for (const table of tables) {
      this.db.prepare(`DELETE FROM ${table} WHERE session_id = ?`).run(sessionId);
    }
    if (this.ftsEnabled) {
      try {
        this.db.prepare(`DELETE FROM messages_fts WHERE session_id = ?`).run(sessionId);
      } catch {
        // Ignore FTS cleanup error
      }
    }
    this.db.prepare(`DELETE FROM sessions WHERE id = ?`).run(sessionId);
    return true;
  }

  public addMessage(params: {
    sessionId: string;
    role: 'user' | 'assistant' | 'system' | 'tool';
    content: string;
    agent?: string;
    model?: string;
    metadata?: Record<string, unknown>;
  }): SessionMessage {
    const safeContent = this.redact(params.content);
    const now = new Date().toISOString();
    const msg: SessionMessage = {
      id: `msg_${crypto.randomUUID().slice(0, 12)}`,
      sessionId: params.sessionId,
      role: params.role,
      content: safeContent,
      agent: params.agent,
      model: params.model,
      tokenEstimate: estimateTokens(safeContent),
      metadata: params.metadata,
      createdAt: now,
    };

    this.db
      .prepare(
        `INSERT INTO messages (
          id, session_id, role, content, agent, model, token_estimate, metadata_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        msg.id,
        msg.sessionId,
        msg.role,
        msg.content,
        msg.agent ?? null,
        msg.model ?? null,
        msg.tokenEstimate,
        msg.metadata ? this.redact(JSON.stringify(msg.metadata)) : null,
        msg.createdAt,
      );

    this.db
      .prepare(`UPDATE sessions SET updated_at = ? WHERE id = ?`)
      .run(now, params.sessionId);

    if (this.ftsEnabled) {
      try {
        this.db
          .prepare(
            `INSERT INTO messages_fts (message_id, session_id, workspace_dir, content) VALUES (?, ?, ?, ?)`,
          )
          .run(msg.id, msg.sessionId, this.workspaceDir, msg.content);
      } catch {
        // Ignore FTS insert error
      }
    }

    return msg;
  }

  public getMessages(sessionId: string, limit?: number): SessionMessage[] {
    const rows = (
      limit
        ? this.db
            .prepare(
              `SELECT * FROM (SELECT * FROM messages WHERE session_id = ? ORDER BY created_at DESC LIMIT ?) ORDER BY created_at ASC`,
            )
            .all(sessionId, limit)
        : this.db
            .prepare(`SELECT * FROM messages WHERE session_id = ? ORDER BY created_at ASC`)
            .all(sessionId)
    ) as Array<Record<string, unknown>>;

    return rows.map((row) => ({
      id: String(row.id),
      sessionId: String(row.session_id),
      role: row.role as SessionMessage['role'],
      content: String(row.content),
      agent: row.agent ? String(row.agent) : undefined,
      model: row.model ? String(row.model) : undefined,
      tokenEstimate: Number(row.token_estimate || 0),
      metadata: row.metadata_json
        ? (JSON.parse(String(row.metadata_json)) as Record<string, unknown>)
        : undefined,
      createdAt: String(row.created_at),
    }));
  }

  public searchHistory(query: string): SessionMessage[] {
    const mapRow = (row: Record<string, unknown>): SessionMessage => ({
      id: String(row.id),
      sessionId: String(row.session_id),
      role: row.role as SessionMessage['role'],
      content: String(row.content),
      agent: row.agent ? String(row.agent) : undefined,
      model: row.model ? String(row.model) : undefined,
      tokenEstimate: Number(row.token_estimate || 0),
      createdAt: String(row.created_at),
    });

    if (this.ftsEnabled) {
      const tokens = query
        .trim()
        .split(/\s+/)
        .map((t) => t.replace(/["*^():]/g, '').trim())
        .filter(Boolean);
      if (tokens.length > 0) {
        const ftsExpr = tokens.map((t) => `"${t}"`).join(' AND ');
        try {
          const ftsRows = this.db
            .prepare(
              `SELECT m.* FROM messages_fts f
               JOIN messages m ON m.id = f.message_id
               WHERE f.workspace_dir = ? AND messages_fts MATCH ?
               ORDER BY bm25(messages_fts), m.created_at DESC LIMIT 50`,
            )
            .all(this.workspaceDir, ftsExpr) as Array<Record<string, unknown>>;
          if (ftsRows.length > 0) {
            return ftsRows.map(mapRow);
          }
        } catch {
          // Fall back to LIKE query
        }
      }
    }

    const rows = this.db
      .prepare(
        `SELECT m.* FROM messages m
         JOIN sessions s ON s.id = m.session_id
         WHERE s.workspace_dir = ? AND m.content LIKE ?
         ORDER BY m.created_at DESC LIMIT 50`,
      )
      .all(this.workspaceDir, `%${query}%`) as Array<Record<string, unknown>>;

    return rows.map(mapRow);
  }

  /**
   * Automatic context compaction when session tokens exceed budget.
   */
  public compactSessionContext(
    sessionId: string,
    maxTokens = 4000,
    keepRecentMessages = 6,
  ): { compacted: boolean; tokensBefore: number; tokensAfter: number; summary: string } {
    const messages = this.getMessages(sessionId);
    const tokensBefore = messages.reduce((acc, m) => acc + m.tokenEstimate, 0);
    const session = this.getSession(sessionId);
    if (!session) {
      return { compacted: false, tokensBefore: 0, tokensAfter: 0, summary: '' };
    }

    if (tokensBefore <= maxTokens || messages.length <= keepRecentMessages) {
      return {
        compacted: false,
        tokensBefore,
        tokensAfter: tokensBefore,
        summary: session.summary,
      };
    }

    const toCompact = messages.slice(0, messages.length - keepRecentMessages);
    const kept = messages.slice(messages.length - keepRecentMessages);

    const summaryLines: string[] = [];
    if (session.summary) {
      summaryLines.push(session.summary);
    }
    for (const msg of toCompact) {
      const snippet = msg.content.replace(/\s+/g, ' ').slice(0, 180);
      summaryLines.push(`[${msg.role}${msg.agent ? `/${msg.agent}` : ''}]: ${snippet}`);
    }
    const newSummary = this.redact(summaryLines.join('\n').slice(-4000));

    for (const msg of toCompact) {
      this.db.prepare(`DELETE FROM messages WHERE id = ?`).run(msg.id);
      if (this.ftsEnabled) {
        try {
          this.db.prepare(`DELETE FROM messages_fts WHERE message_id = ?`).run(msg.id);
        } catch {
          // Ignore
        }
      }
    }
    this.db
      .prepare(`UPDATE sessions SET summary = ?, updated_at = ? WHERE id = ?`)
      .run(newSummary, new Date().toISOString(), sessionId);

    const tokensAfter =
      estimateTokens(newSummary) + kept.reduce((acc, m) => acc + m.tokenEstimate, 0);

    return {
      compacted: true,
      tokensBefore,
      tokensAfter,
      summary: newSummary,
    };
  }

  /**
   * Builds a provider-neutral context summary when switching between Antigravity, Codex, and Custom APIs.
   */
  public buildNeutralTransferSummary(
    sessionId: string,
    previousAgent: string,
    targetAgent: string,
    extra: {
      applicableInstructions?: string;
      repositoryState?: {
        branch?: string;
        modifiedFiles: string[];
        untrackedFiles: string[];
      };
      alreadyModifiedFiles?: string[];
    } = {},
  ): NeutralContextTransferSummary {
    const session = this.getSession(sessionId);
    const messages = this.getMessages(sessionId, 12);
    const results = this.db
      .prepare(`SELECT * FROM agent_results WHERE session_id = ? ORDER BY created_at ASC`)
      .all(sessionId) as Array<Record<string, unknown>>;

    const completedActions: string[] = [];
    const pendingTasks: string[] = [];
    const modifiedFilesSet = new Set<string>(extra.alreadyModifiedFiles || []);

    for (const r of results) {
      const status = String(r.status);
      const obj = String(r.objective);
      if (status === 'completed') {
        completedActions.push(`[${r.agent}] ${obj}`);
      } else {
        pendingTasks.push(`[${r.agent}/${status}] ${obj}`);
      }
      try {
        const files = JSON.parse(String(r.files_changed_json || '[]')) as string[];
        for (const f of files) modifiedFilesSet.add(f);
      } catch {
        // Ignore parse error
      }
    }

    // Also include tasks from durable task state machine
    const taskRows = this.listSessionTasks(sessionId);
    const artifactsList: string[] = [];
    for (const t of taskRows) {
      for (const f of t.filesModified) modifiedFilesSet.add(f);
      for (const a of t.artifacts) {
        if (typeof a.path === 'string') artifactsList.push(a.path);
        else if (typeof a.summary === 'string') artifactsList.push(a.summary);
      }
      if (t.state === 'COMPLETED') {
        const label = `[${t.agentId}] ${t.objective}`;
        if (!completedActions.includes(label)) completedActions.push(label);
      } else if (t.state !== 'CANCELLED') {
        const label = `[${t.agentId}/${t.state}] ${t.objective}`;
        if (!pendingTasks.includes(label)) pendingTasks.push(label);
      }
    }

    const unresolvedErrors = this.getUnresolvedErrors(sessionId).map(
      (e) => `[${e.component}:${e.errorType}] ${e.message}`,
    );

    const userPrompts = messages.filter((m) => m.role === 'user').map((m) => m.content);
    const assistantTurns = messages
      .filter((m) => m.role === 'assistant')
      .map((m) => m.content.replace(/\s+/g, ' ').slice(0, 160));
    const objectiveSummary =
      session?.summary ||
      (userPrompts.length > 0
        ? `User objectives: ${userPrompts.map((p) => p.slice(0, 160)).join(' | ')}`
        : 'Interactive coding session');

    return {
      sessionId,
      workspaceDir: this.workspaceDir,
      previousAgent,
      targetAgent,
      objectiveSummary,
      completedActions,
      pendingTasks,
      modifiedFiles: Array.from(modifiedFilesSet),
      recentConversation: messages.slice(-6).map((m) => ({
        role: m.role,
        content: m.content.slice(0, 500),
      })),
      unresolvedErrors,
      applicableInstructions: extra.applicableInstructions,
      previousDecisions: assistantTurns.slice(-5),
      relevantFilesAndArtifacts: Array.from(
        new Set([...Array.from(modifiedFilesSet), ...artifactsList]),
      ),
      repositoryState: extra.repositoryState,
      compactedAt: new Date().toISOString(),
    };
  }

  private withTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure when transaction never opened
      }
      throw err;
    }
  }

  private rowToTaskRecord(row: Record<string, unknown>): PersistedTaskRecord {
    return {
      taskId: String(row.task_id),
      parentTaskId: row.parent_task_id ? String(row.parent_task_id) : undefined,
      sessionId: String(row.session_id),
      agentId: String(row.agent_id),
      objective: String(row.objective),
      state: row.state as PersistedTaskState,
      pid: Number(row.pid),
      depth: Number(row.depth || 0),
      priority: Number(row.priority ?? 100),
      retryBudget: Number(row.retry_budget ?? 0),
      costBudgetUsd:
        row.cost_budget_usd !== null && row.cost_budget_usd !== undefined
          ? Number(row.cost_budget_usd)
          : undefined,
      dependencies: JSON.parse(String(row.dependencies_json || '[]')) as string[],
      expectedArtifacts: JSON.parse(String(row.expected_artifacts_json || '[]')) as string[],
      validationCommands: JSON.parse(String(row.validation_commands_json || '[]')) as string[],
      permissionsMode: row.permissions_mode ? String(row.permissions_mode) : undefined,
      cancellationRequested: Number(row.cancellation_requested || 0) === 1,
      filesModified: JSON.parse(String(row.files_modified_json || '[]')) as string[],
      artifacts: JSON.parse(String(row.artifacts_json || '[]')) as Array<
        Record<string, unknown>
      >,
      error: row.error_text ? String(row.error_text) : undefined,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  /**
   * Durable Task State Machine persistence (Phase 3 / V6 DAG).
   */
  public createTaskRecord(params: {
    taskId: string;
    parentTaskId?: string;
    sessionId: string;
    agentId: string;
    objective: string;
    depth?: number;
    priority?: number;
    retryBudget?: number;
    costBudgetUsd?: number;
    dependencies?: string[];
    expectedArtifacts?: string[];
    validationCommands?: string[];
    permissionsMode?: string;
    initialState?: PersistedTaskState;
    pid?: number;
  }): PersistedTaskRecord {
    const now = new Date().toISOString();
    const state: PersistedTaskState = params.initialState || 'CREATED';
    const pid = params.pid ?? process.pid;
    const rec: PersistedTaskRecord = {
      taskId: params.taskId,
      parentTaskId: params.parentTaskId,
      sessionId: params.sessionId,
      agentId: params.agentId,
      objective: this.redact(params.objective),
      state,
      pid,
      depth: params.depth ?? 0,
      priority: params.priority ?? 100,
      retryBudget: params.retryBudget ?? 0,
      costBudgetUsd: params.costBudgetUsd,
      dependencies: params.dependencies ?? [],
      expectedArtifacts: params.expectedArtifacts ?? [],
      validationCommands: params.validationCommands ?? [],
      permissionsMode: params.permissionsMode,
      cancellationRequested: false,
      filesModified: [],
      artifacts: [],
      createdAt: now,
      updatedAt: now,
    };

    return this.withTransaction(() => {
      this.db
        .prepare(
          `INSERT OR REPLACE INTO tasks (
            task_id, parent_task_id, session_id, agent_id, objective,
            state, pid, depth, priority, retry_budget, cost_budget_usd,
            dependencies_json, expected_artifacts_json, validation_commands_json,
            permissions_mode, cancellation_requested,
            files_modified_json, artifacts_json, error_text, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          rec.taskId,
          rec.parentTaskId ?? null,
          rec.sessionId,
          rec.agentId,
          rec.objective,
          rec.state,
          rec.pid,
          rec.depth,
          rec.priority,
          rec.retryBudget,
          rec.costBudgetUsd ?? null,
          JSON.stringify(rec.dependencies),
          JSON.stringify(rec.expectedArtifacts),
          JSON.stringify(rec.validationCommands),
          rec.permissionsMode ?? null,
          0,
          '[]',
          '[]',
          null,
          rec.createdAt,
          rec.updatedAt,
        );

      this.db
        .prepare(
          `INSERT INTO task_transitions (
            id, task_id, session_id, from_state, to_state, reason, pid, timestamp
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          `tr_${crypto.randomUUID().slice(0, 12)}`,
          rec.taskId,
          rec.sessionId,
          'NONE',
          state,
          'Task initialized',
          pid,
          now,
        );

      return rec;
    });
  }

  public updateTaskControl(
    taskId: string,
    patch: {
      priority?: number;
      objective?: string;
      cancellationRequested?: boolean;
    },
  ): PersistedTaskRecord | undefined {
    const current = this.getTaskRecord(taskId);
    if (!current) return undefined;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE tasks
         SET priority = ?, objective = ?, cancellation_requested = ?, updated_at = ?
         WHERE task_id = ?`,
      )
      .run(
        patch.priority ?? current.priority,
        patch.objective !== undefined ? this.redact(patch.objective) : current.objective,
        patch.cancellationRequested !== undefined
          ? patch.cancellationRequested
            ? 1
            : 0
          : current.cancellationRequested
            ? 1
            : 0,
        now,
        taskId,
      );
    return this.getTaskRecord(taskId);
  }

  public transitionTaskState(
    taskId: string,
    toState: PersistedTaskState,
    reason = '',
    extra: {
      filesModified?: string[];
      artifacts?: Array<Record<string, unknown>>;
      error?: string;
    } = {},
  ): PersistedTaskRecord | undefined {
    return this.withTransaction(() => {
      const current = this.getTaskRecord(taskId);
      if (!current) return undefined;
      const now = new Date().toISOString();
      const mergedFiles = extra.filesModified
        ? Array.from(new Set([...current.filesModified, ...extra.filesModified]))
        : current.filesModified;
      const mergedArtifacts = extra.artifacts
        ? [...current.artifacts, ...extra.artifacts]
        : current.artifacts;
      const errorText = extra.error ? this.redact(extra.error) : current.error;

      this.db
        .prepare(
          `UPDATE tasks
           SET state = ?, files_modified_json = ?, artifacts_json = ?, error_text = ?, updated_at = ?
           WHERE task_id = ?`,
        )
        .run(
          toState,
          JSON.stringify(mergedFiles),
          this.redact(JSON.stringify(mergedArtifacts)),
          errorText ?? null,
          now,
          taskId,
        );

      this.db
        .prepare(
          `INSERT INTO task_transitions (
            id, task_id, session_id, from_state, to_state, reason, pid, timestamp
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          `tr_${crypto.randomUUID().slice(0, 12)}`,
          taskId,
          current.sessionId,
          current.state,
          toState,
          this.redact(reason || `Transitioned ${current.state} -> ${toState}`),
          process.pid,
          now,
        );

      return this.getTaskRecord(taskId);
    });
  }

  public getTaskRecord(taskId: string): PersistedTaskRecord | undefined {
    const row = this.db
      .prepare(`SELECT * FROM tasks WHERE task_id = ?`)
      .get(taskId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return this.rowToTaskRecord(row);
  }

  public getTaskTransitions(taskId: string): TaskStateTransitionRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM task_transitions WHERE task_id = ? ORDER BY timestamp ASC`,
      )
      .all(taskId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      taskId: String(r.task_id),
      sessionId: String(r.session_id),
      fromState: r.from_state as TaskStateTransitionRecord['fromState'],
      toState: r.to_state as PersistedTaskState,
      reason: String(r.reason),
      pid: Number(r.pid),
      timestamp: String(r.timestamp),
    }));
  }

  public listSessionTasks(sessionId: string): PersistedTaskRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM tasks WHERE session_id = ? ORDER BY created_at ASC`)
      .all(sessionId) as Array<Record<string, unknown>>;
    return rows.map((row) => this.rowToTaskRecord(row));
  }

  /**
   * Recovers orphaned tasks left in active states by an unexpected CLI exit (Phase 3 / V6).
   * Never claims that terminated external processes are still running.
   */
  public recoverOrphanedTasks(currentPid: number = process.pid): PersistedTaskRecord[] {
    const activeStates = [
      'CREATED',
      'QUEUED',
      'READY',
      'RUNNING',
      'VERIFYING',
      'WAITING_FOR_PERMISSION',
      'WAITING_FOR_APPROVAL',
    ];
    const placeholders = activeStates.map(() => '?').join(', ');
    const rows = this.db
      .prepare(`SELECT * FROM tasks WHERE state IN (${placeholders})`)
      .all(...activeStates) as Array<Record<string, unknown>>;

    const recovered: PersistedTaskRecord[] = [];
    for (const row of rows) {
      const taskId = String(row.task_id);
      const taskPid = Number(row.pid);
      let isAlive = false;
      if (taskPid === currentPid) {
        isAlive = true;
      } else if (taskPid > 0) {
        try {
          process.kill(taskPid, 0);
          isAlive = true;
        } catch {
          isAlive = false;
        }
      }

      if (!isAlive) {
        this.transitionTaskState(
          taskId,
          'RECOVERING',
          `Detected unexpected exit of previous CLI process (PID ${taskPid}).`,
        );
        const finalRec = this.transitionTaskState(
          taskId,
          'FAILED',
          `External process (PID ${taskPid}) terminated unexpectedly before completion; marked failed for clean recovery.`,
          {
            error: `Process PID ${taskPid} is no longer running.`,
          },
        );
        if (finalRec) recovered.push(finalRec);
      }
    }
    return recovered;
  }

  public recordTestResult(params: {
    sessionId: string;
    taskId?: string;
    command: string;
    passed: boolean;
    exitCode: number | null;
    output: string;
    durationMs: number;
  }): PersistedTestResultRecord {
    const rec: PersistedTestResultRecord = {
      id: `test_${crypto.randomUUID().slice(0, 12)}`,
      sessionId: params.sessionId,
      taskId: params.taskId,
      command: this.redact(params.command),
      passed: params.passed,
      exitCode: params.exitCode,
      output: this.redact(params.output.slice(0, 4000)),
      durationMs: params.durationMs,
      createdAt: new Date().toISOString(),
    };

    this.db
      .prepare(
        `INSERT INTO test_results (
          id, session_id, task_id, command, passed, exit_code, output, duration_ms, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        rec.id,
        rec.sessionId,
        rec.taskId ?? null,
        rec.command,
        rec.passed ? 1 : 0,
        rec.exitCode,
        rec.output,
        rec.durationMs,
        rec.createdAt,
      );

    return rec;
  }

  public getTestResults(sessionId: string): PersistedTestResultRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM test_results WHERE session_id = ? ORDER BY created_at DESC`)
      .all(sessionId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      sessionId: String(r.session_id),
      taskId: r.task_id ? String(r.task_id) : undefined,
      command: String(r.command),
      passed: Number(r.passed) === 1,
      exitCode: r.exit_code !== null ? Number(r.exit_code) : null,
      output: String(r.output),
      durationMs: Number(r.duration_ms),
      createdAt: String(r.created_at),
    }));
  }

  public recordError(params: {
    sessionId: string;
    component: string;
    errorType: string;
    message: string;
    recoverable?: boolean;
    resolved?: boolean;
  }): string {
    const id = `err_${crypto.randomUUID().slice(0, 12)}`;
    this.db
      .prepare(
        `INSERT INTO error_history (
          id, session_id, component, error_type, message, recoverable, resolved, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        params.sessionId,
        params.component,
        params.errorType,
        this.redact(params.message),
        params.recoverable !== false ? 1 : 0,
        params.resolved ? 1 : 0,
        new Date().toISOString(),
      );
    return id;
  }

  public getUnresolvedErrors(sessionId: string): Array<{
    id: string;
    component: string;
    errorType: string;
    message: string;
    recoverable: boolean;
    createdAt: string;
  }> {
    const rows = this.db
      .prepare(
        `SELECT * FROM error_history WHERE session_id = ? AND resolved = 0 ORDER BY created_at DESC`,
      )
      .all(sessionId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      component: String(r.component),
      errorType: String(r.error_type),
      message: String(r.message),
      recoverable: Number(r.recoverable) === 1,
      createdAt: String(r.created_at),
    }));
  }

  public recordAgentResult(params: {
    sessionId: string;
    taskId: string;
    parentTaskId?: string;
    agent: string;
    status: string;
    objective: string;
    output: unknown;
    filesChanged: string[];
  }): void {
    this.db
      .prepare(
        `INSERT INTO agent_results (
          id, session_id, task_id, parent_task_id, agent, status, objective, output_json, files_changed_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        `res_${crypto.randomUUID().slice(0, 12)}`,
        params.sessionId,
        params.taskId,
        params.parentTaskId ?? null,
        params.agent,
        params.status,
        this.redact(params.objective),
        this.redact(JSON.stringify(params.output)),
        JSON.stringify(params.filesChanged),
        new Date().toISOString(),
      );
  }

  public recordToolEvent(params: {
    sessionId: string;
    taskId?: string;
    toolName: string;
    args: unknown;
    result: unknown;
    status: 'ok' | 'error';
    durationMs: number;
  }): void {
    this.db
      .prepare(
        `INSERT INTO tool_events (
          id, session_id, task_id, tool_name, args_json, result_json, status, duration_ms, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        `tev_${crypto.randomUUID().slice(0, 12)}`,
        params.sessionId,
        params.taskId ?? null,
        params.toolName,
        this.redact(JSON.stringify(params.args)),
        this.redact(JSON.stringify(params.result)),
        params.status,
        params.durationMs,
        new Date().toISOString(),
      );
  }

  public saveTaskPlan(params: {
    sessionId: string;
    title: string;
    steps: TaskPlanStep[];
    status?: TaskPlanRecord['status'];
  }): TaskPlanRecord {
    const now = new Date().toISOString();
    const plan: TaskPlanRecord = {
      id: `plan_${crypto.randomUUID().slice(0, 12)}`,
      sessionId: params.sessionId,
      title: this.redact(params.title),
      steps: params.steps,
      status: params.status || 'active',
      createdAt: now,
      updatedAt: now,
    };

    this.db
      .prepare(
        `INSERT INTO task_plans (id, session_id, title, steps_json, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        plan.id,
        plan.sessionId,
        plan.title,
        this.redact(JSON.stringify(plan.steps)),
        plan.status,
        plan.createdAt,
        plan.updatedAt,
      );

    return plan;
  }

  public recordToolEffect(params: {
    executionId: string;
    requestId: string;
    sessionId: string;
    taskId?: string;
    toolName: string;
    args: unknown;
    sideEffectClass: 'read' | 'write' | 'external';
    status: ToolEffectStatus;
    idempotencyKey?: string;
    outputSummary?: string;
    reconciledNote?: string;
  }): void {
    const argsHash = crypto
      .createHash('sha256')
      .update(JSON.stringify(params.args ?? {}))
      .digest('hex')
      .slice(0, 24);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO tool_effects (
          execution_id, request_id, session_id, task_id, tool_name, args_hash,
          side_effect_class, status, output_summary, created_at, idempotency_key, reconciled_note
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        params.executionId,
        params.requestId,
        params.sessionId,
        params.taskId ?? null,
        params.toolName,
        argsHash,
        params.sideEffectClass,
        params.status,
        this.redact((params.outputSummary ?? '').slice(0, 2000)),
        new Date().toISOString(),
        params.idempotencyKey ?? null,
        params.reconciledNote ? this.redact(params.reconciledNote) : null,
      );
  }

  public getToolEffectsForRequest(requestId: string): ToolEffectRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM tool_effects WHERE request_id = ? ORDER BY created_at ASC`)
      .all(requestId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      executionId: String(r.execution_id),
      requestId: String(r.request_id),
      sessionId: String(r.session_id),
      taskId: r.task_id ? String(r.task_id) : undefined,
      toolName: String(r.tool_name),
      argsHash: String(r.args_hash),
      idempotencyKey: r.idempotency_key ? String(r.idempotency_key) : undefined,
      sideEffectClass: String(r.side_effect_class) as 'read' | 'write' | 'external',
      status: String(r.status) as ToolEffectStatus,
      outputSummary: String(r.output_summary),
      reconciledNote: r.reconciled_note ? String(r.reconciled_note) : undefined,
      createdAt: String(r.created_at),
    }));
  }

  public getToolEffectByIdempotencyKey(idempotencyKey: string): ToolEffectRecord | undefined {
    const row = this.db
      .prepare(`SELECT * FROM tool_effects WHERE idempotency_key = ? ORDER BY created_at DESC LIMIT 1`)
      .get(idempotencyKey) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      executionId: String(row.execution_id),
      requestId: String(row.request_id),
      sessionId: String(row.session_id),
      taskId: row.task_id ? String(row.task_id) : undefined,
      toolName: String(row.tool_name),
      argsHash: String(row.args_hash),
      idempotencyKey: row.idempotency_key ? String(row.idempotency_key) : undefined,
      sideEffectClass: String(row.side_effect_class) as 'read' | 'write' | 'external',
      status: String(row.status) as ToolEffectStatus,
      outputSummary: String(row.output_summary),
      reconciledNote: row.reconciled_note ? String(row.reconciled_note) : undefined,
      createdAt: String(row.created_at),
    };
  }

  public getUncertainToolEffects(sessionId?: string): ToolEffectRecord[] {
    const states = ['started', 'STARTED', 'PENDING', 'UNKNOWN_EFFECT', 'RECONCILIATION_REQUIRED'];
    const ph = states.map(() => '?').join(', ');
    const sql = sessionId
      ? `SELECT * FROM tool_effects WHERE session_id = ? AND status IN (${ph}) ORDER BY created_at ASC`
      : `SELECT * FROM tool_effects WHERE status IN (${ph}) ORDER BY created_at ASC`;
    const rows = (
      sessionId ? this.db.prepare(sql).all(sessionId, ...states) : this.db.prepare(sql).all(...states)
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      executionId: String(r.execution_id),
      requestId: String(r.request_id),
      sessionId: String(r.session_id),
      taskId: r.task_id ? String(r.task_id) : undefined,
      toolName: String(r.tool_name),
      argsHash: String(r.args_hash),
      idempotencyKey: r.idempotency_key ? String(r.idempotency_key) : undefined,
      sideEffectClass: String(r.side_effect_class) as 'read' | 'write' | 'external',
      status: String(r.status) as ToolEffectStatus,
      outputSummary: String(r.output_summary),
      reconciledNote: r.reconciled_note ? String(r.reconciled_note) : undefined,
      createdAt: String(r.created_at),
    }));
  }

  public reconcileToolEffect(
    executionId: string,
    newStatus: ToolEffectStatus,
    reconciledNote: string,
  ): boolean {
    const res = this.db
      .prepare(`UPDATE tool_effects SET status = ?, reconciled_note = ? WHERE execution_id = ?`)
      .run(newStatus, this.redact(reconciledNote), executionId);
    return Number(res.changes) > 0;
  }

  public getRecentToolEvents(
    sessionId: string,
    limit = 20,
  ): Array<{ toolName: string; status: string; durationMs: number; resultSummary: string; createdAt: string }> {
    const rows = this.db
      .prepare(
        `SELECT * FROM tool_events WHERE session_id = ? ORDER BY created_at DESC LIMIT ?`,
      )
      .all(sessionId, limit) as Array<Record<string, unknown>>;
    return rows.reverse().map((r) => ({
      toolName: String(r.tool_name),
      status: String(r.status),
      durationMs: Number(r.duration_ms || 0),
      resultSummary: String(r.result_json || '').slice(0, 400),
      createdAt: String(r.created_at),
    }));
  }

  public getRecentErrors(
    sessionId: string,
    limit = 10,
  ): Array<{ component: string; errorType: string; message: string; resolved: boolean; createdAt: string }> {
    const rows = this.db
      .prepare(
        `SELECT * FROM error_history WHERE session_id = ? ORDER BY created_at DESC LIMIT ?`,
      )
      .all(sessionId, limit) as Array<Record<string, unknown>>;
    return rows.reverse().map((r) => ({
      component: String(r.component),
      errorType: String(r.error_type),
      message: String(r.message),
      resolved: Number(r.resolved) === 1,
      createdAt: String(r.created_at),
    }));
  }

  public getLatestTaskPlan(sessionId: string): TaskPlanRecord | undefined {
    const row = this.db
      .prepare(`SELECT * FROM task_plans WHERE session_id = ? ORDER BY updated_at DESC LIMIT 1`)
      .get(sessionId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      id: String(row.id),
      sessionId: String(row.session_id),
      title: String(row.title),
      steps: JSON.parse(String(row.steps_json || '[]')) as TaskPlanStep[],
      status: String(row.status) as TaskPlanRecord['status'],
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  public recordProviderUsage(params: {
    sessionId: string;
    provider: string;
    model: string;
    inputTokens: number | 'unavailable';
    outputTokens: number | 'unavailable';
    costUsd: number | 'unavailable';
    measurementType: 'measured' | 'estimated' | 'unavailable';
  }): void {
    this.db
      .prepare(
        `INSERT INTO provider_usage (id, session_id, provider, model, input_tokens, output_tokens, cost_usd, measurement_type, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        `pusg_${crypto.randomUUID().slice(0, 12)}`,
        params.sessionId,
        params.provider,
        params.model,
        String(params.inputTokens),
        String(params.outputTokens),
        String(params.costUsd),
        params.measurementType,
        new Date().toISOString(),
      );
  }

  public listProviderUsage(sessionId?: string): Array<{
    id: string;
    sessionId: string;
    provider: string;
    model: string;
    inputTokens: string;
    outputTokens: string;
    costUsd: string;
    measurementType: string;
    createdAt: string;
  }> {
    const rows = (
      sessionId
        ? this.db
            .prepare(`SELECT * FROM provider_usage WHERE session_id = ? ORDER BY created_at DESC LIMIT 100`)
            .all(sessionId)
        : this.db
            .prepare(`SELECT * FROM provider_usage ORDER BY created_at DESC LIMIT 100`)
            .all()
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      sessionId: String(r.session_id),
      provider: String(r.provider),
      model: String(r.model),
      inputTokens: String(r.input_tokens),
      outputTokens: String(r.output_tokens),
      costUsd: String(r.cost_usd),
      measurementType: String(r.measurement_type),
      createdAt: String(r.created_at),
    }));
  }

  public recordPermissionDecision(params: {
    sessionId: string;
    actor: string;
    category: string;
    target: string;
    decision: string;
    reason: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO permission_decisions (id, session_id, actor, category, target, decision, reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        `pdec_${crypto.randomUUID().slice(0, 12)}`,
        params.sessionId,
        params.actor,
        params.category,
        this.redact(params.target),
        params.decision,
        this.redact(params.reason),
        new Date().toISOString(),
      );
  }

  public listPermissionDecisions(sessionId?: string): Array<{
    id: string;
    sessionId: string;
    actor: string;
    category: string;
    target: string;
    decision: string;
    reason: string;
    createdAt: string;
  }> {
    const rows = (
      sessionId
        ? this.db
            .prepare(`SELECT * FROM permission_decisions WHERE session_id = ? ORDER BY created_at DESC LIMIT 100`)
            .all(sessionId)
        : this.db
            .prepare(`SELECT * FROM permission_decisions ORDER BY created_at DESC LIMIT 100`)
            .all()
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      sessionId: String(r.session_id),
      actor: String(r.actor),
      category: String(r.category),
      target: String(r.target),
      decision: String(r.decision),
      reason: String(r.reason),
      createdAt: String(r.created_at),
    }));
  }

  public registerActiveRun(taskId: string, sessionId: string, agentId: string, pid = process.pid): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT OR REPLACE INTO active_runs (task_id, session_id, pid, agent_id, status, started_at, updated_at)
         VALUES (?, ?, ?, ?, 'running', ?, ?)`,
      )
      .run(taskId, sessionId, pid, agentId, now, now);
  }

  public updateActiveRunStatus(taskId: string, status: 'running' | 'completed' | 'cancelled' | 'failed'): void {
    this.db
      .prepare(`UPDATE active_runs SET status = ?, updated_at = ? WHERE task_id = ?`)
      .run(status, new Date().toISOString(), taskId);
  }

  public getActiveRun(taskId: string): { taskId: string; pid: number; agentId: string; status: string } | undefined {
    const r = this.db.prepare(`SELECT * FROM active_runs WHERE task_id = ?`).get(taskId) as
      | Record<string, unknown>
      | undefined;
    if (!r) return undefined;
    return {
      taskId: String(r.task_id),
      pid: Number(r.pid),
      agentId: String(r.agent_id),
      status: String(r.status),
    };
  }

  private isSafeCheckpointPath(filePath: string): { safe: boolean; abs: string; rel: string } {
    const abs = path.resolve(this.workspaceDir, filePath);
    const rel = path.relative(this.workspaceDir, abs).replace(/\\/g, '/');
    if (
      !rel ||
      rel === '..' ||
      rel.startsWith('../') ||
      path.isAbsolute(rel) ||
      !(abs === this.workspaceDir || abs.startsWith(this.workspaceDir + path.sep))
    ) {
      return { safe: false, abs, rel };
    }
    if (
      /(?:^|\/)\.env(?:\.(?!example$|sample$|template$)[a-z0-9_.-]+)?$/i.test(rel) ||
      /(?:^|\/)\.shellgpt\/(?:secrets\.enc|\.local-key)$/i.test(rel) ||
      /(?:^|\/)\.git\/config$/i.test(rel) ||
      /(?:^|\/)id_(?:rsa|ed25519)(?:\.pub)?$/i.test(rel)
    ) {
      return { safe: false, abs, rel };
    }
    let cur = this.workspaceDir;
    for (const part of rel.split('/').filter(Boolean)) {
      cur = path.join(cur, part);
      try {
        if (fs.lstatSync(cur).isSymbolicLink()) return { safe: false, abs, rel };
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') break;
        return { safe: false, abs, rel };
      }
    }
    return { safe: true, abs, rel };
  }

  public createCheckpoint(
    sessionId: string,
    label: string,
    filePaths: string[],
    gitHead?: string,
  ): CheckpointSnapshot {
    const filesSnapshot: Record<string, string | null> = {};
    for (const filePath of filePaths) {
      const check = this.isSafeCheckpointPath(filePath);
      if (!check.safe) {
        throw new Error(`Unsafe or protected path refused in checkpoint: "${filePath}"`);
      }
      if (fs.existsSync(check.abs) && fs.statSync(check.abs).isFile()) {
        const fd = fs.openSync(check.abs, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
        try {
          filesSnapshot[check.rel] = this.redact(fs.readFileSync(fd, 'utf8'));
        } finally {
          fs.closeSync(fd);
        }
      } else {
        filesSnapshot[check.rel] = null;
      }
    }

    const safeLabel = this.redact(label);
    const cp: CheckpointSnapshot = {
      id: `chk_${crypto.randomUUID().slice(0, 12)}`,
      sessionId,
      label: safeLabel,
      gitHead,
      filesSnapshot,
      createdAt: new Date().toISOString(),
    };

    this.db
      .prepare(
        `INSERT INTO checkpoints (id, session_id, label, git_head, files_snapshot_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        cp.id,
        cp.sessionId,
        cp.label,
        cp.gitHead ?? null,
        this.redact(JSON.stringify(cp.filesSnapshot)),
        cp.createdAt,
      );

    return cp;
  }

  public listCheckpoints(sessionId: string): CheckpointSnapshot[] {
    const rows = this.db
      .prepare(`SELECT * FROM checkpoints WHERE session_id = ? ORDER BY created_at DESC`)
      .all(sessionId) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      sessionId: String(r.session_id),
      label: String(r.label),
      gitHead: r.git_head ? String(r.git_head) : undefined,
      filesSnapshot: JSON.parse(String(r.files_snapshot_json)) as Record<string, string | null>,
      createdAt: String(r.created_at),
    }));
  }

  public restoreCheckpoint(checkpointId: string): {
    restoredFiles: string[];
    deletedFiles: string[];
  } {
    const row = this.db
      .prepare(`SELECT * FROM checkpoints WHERE id = ?`)
      .get(checkpointId) as Record<string, unknown> | undefined;
    if (!row) {
      throw new Error(`Checkpoint "${checkpointId}" not found.`);
    }

    const snapshot = JSON.parse(String(row.files_snapshot_json)) as Record<string, string | null>;
    const restoredFiles: string[] = [];
    const deletedFiles: string[] = [];

    for (const [relPath, content] of Object.entries(snapshot)) {
      const check = this.isSafeCheckpointPath(relPath);
      if (!check.safe) continue;
      if (content === null) {
        if (fs.existsSync(check.abs) && !fs.lstatSync(check.abs).isSymbolicLink()) {
          fs.unlinkSync(check.abs);
          deletedFiles.push(relPath);
        }
      } else {
        fs.mkdirSync(path.dirname(check.abs), { recursive: true });
        const fd = fs.openSync(
          check.abs,
          fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | (fs.constants.O_NOFOLLOW ?? 0),
          0o644,
        );
        try {
          fs.writeFileSync(fd, content, 'utf8');
        } finally {
          fs.closeSync(fd);
        }
        restoredFiles.push(relPath);
      }
    }

    return { restoredFiles, deletedFiles };
  }

  public getMemoryStats(): {
    sessions: number;
    messages: number;
    projectMemories: number;
    checkpoints: number;
    toolEffects: number;
  } {
    const count = (table: string) =>
      Number((this.db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c);
    return {
      sessions: count('sessions'),
      messages: count('messages'),
      projectMemories: count('project_memories'),
      checkpoints: count('checkpoints'),
      toolEffects: count('tool_effects'),
    };
  }

  public purgeExpiredSessions(retentionDays: number): number {
    const cutoff = new Date(Date.now() - retentionDays * 86_400_000).toISOString();
    const res = this.db
      .prepare(`DELETE FROM sessions WHERE workspace_dir = ? AND updated_at < ?`)
      .run(this.workspaceDir, cutoff);
    return Number(res.changes);
  }

  public saveProjectMemory(key: string, content: string, tags: string[] = []): void {
    const id = `${this.workspaceDir}::${key}`;
    this.db
      .prepare(
        `INSERT OR REPLACE INTO project_memories (id, workspace_dir, key, content, tags_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        this.workspaceDir,
        key,
        this.redact(content),
        JSON.stringify(tags),
        new Date().toISOString(),
      );
  }

  public getProjectMemories(): Array<{ key: string; content: string; tags: string[]; updatedAt: string }> {
    const rows = this.db
      .prepare(`SELECT * FROM project_memories WHERE workspace_dir = ? ORDER BY updated_at DESC`)
      .all(this.workspaceDir) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      key: String(r.key),
      content: String(r.content),
      tags: JSON.parse(String(r.tags_json || '[]')) as string[],
      updatedAt: String(r.updated_at),
    }));
  }

  public deleteProjectMemory(key: string): boolean {
    const id = `${this.workspaceDir}::${key}`;
    const res = this.db.prepare(`DELETE FROM project_memories WHERE id = ?`).run(id);
    return Number(res.changes) > 0;
  }

  public exportSessionJson(sessionId: string): string {
    const session = this.getSession(sessionId);
    if (!session) throw new Error(`Session "${sessionId}" not found.`);
    const messages = this.getMessages(sessionId);
    const checkpoints = this.listCheckpoints(sessionId);
    return JSON.stringify({ session, messages, checkpoints }, null, 2);
  }

  public exportSessionMarkdown(sessionId: string): string {
    const session = this.getSession(sessionId);
    if (!session) throw new Error(`Session "${sessionId}" not found.`);
    const messages = this.getMessages(sessionId);
    const lines: string[] = [
      `# ${session.title}`,
      ``,
      `- **Session ID**: \`${session.id}\``,
      `- **Workspace**: \`${session.workspaceDir}\``,
      `- **Primary Agent**: \`${session.primaryAgent}\``,
      `- **Active Model**: \`${session.activeModel}\``,
      `- **Created**: ${session.createdAt}`,
      ``,
    ];
    if (session.summary) {
      lines.push(`## Compacted Context Summary`, ``, session.summary, ``);
    }
    lines.push(`## Transcript`, ``);
    for (const m of messages) {
      lines.push(`### ${m.role.toUpperCase()}${m.agent ? ` (${m.agent})` : ''} — ${m.createdAt}`);
      lines.push(``);
      lines.push(m.content);
      lines.push(``);
    }
    return lines.join('\n');
  }

  public recordRoutingOutcome(params: {
    providerId: string;
    model: string;
    taskType?: string;
    strategy?: string;
    success: boolean;
    verified?: boolean;
    verificationSource?: string;
    latencyMs: number;
    statusCode?: number;
    error?: string;
    timestamp?: string;
  }): PersistedRoutingOutcome {
    const id = `rout_${crypto.randomUUID().slice(0, 12)}`;
    const timestamp = params.timestamp || new Date().toISOString();
    const record: PersistedRoutingOutcome = {
      id,
      workspaceDir: this.workspaceDir,
      timestamp,
      providerId: params.providerId,
      model: params.model,
      taskType: params.taskType || 'general',
      strategy: params.strategy || 'priority',
      success: Boolean(params.success),
      verified: Boolean(params.success && params.verified),
      verificationSource: params.verificationSource,
      latencyMs: Number.isFinite(params.latencyMs) ? Math.max(0, params.latencyMs) : 0,
      statusCode: params.statusCode,
      error: params.error ? this.redact(params.error).slice(0, 500) : undefined,
    };

    this.db
      .prepare(
        `INSERT INTO routing_outcomes (
          id, workspace_dir, timestamp, provider_id, model, task_type, strategy,
          success, verified, verification_source, latency_ms, status_code, error_text
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.workspaceDir,
        record.timestamp,
        record.providerId,
        record.model,
        record.taskType,
        record.strategy,
        record.success ? 1 : 0,
        record.verified ? 1 : 0,
        record.verificationSource ?? null,
        record.latencyMs,
        record.statusCode ?? null,
        record.error ?? null,
      );

    return record;
  }

  public getRoutingOutcomes(limit = 50, workspaceOnly = true): PersistedRoutingOutcome[] {
    const sql = workspaceOnly
      ? `SELECT * FROM routing_outcomes WHERE workspace_dir = ? ORDER BY timestamp DESC LIMIT ?`
      : `SELECT * FROM routing_outcomes ORDER BY timestamp DESC LIMIT ?`;
    const rows = (
      workspaceOnly
        ? this.db.prepare(sql).all(this.workspaceDir, limit)
        : this.db.prepare(sql).all(limit)
    ) as Array<Record<string, unknown>>;

    return rows
      .map((r) => ({
        id: String(r.id),
        workspaceDir: String(r.workspace_dir),
        timestamp: String(r.timestamp),
        providerId: String(r.provider_id),
        model: String(r.model),
        taskType: String(r.task_type || 'general'),
        strategy: String(r.strategy || 'priority'),
        success: Number(r.success) === 1,
        verified: Number(r.verified) === 1,
        verificationSource: r.verification_source ? String(r.verification_source) : undefined,
        latencyMs: Number(r.latency_ms || 0),
        statusCode: r.status_code !== null && r.status_code !== undefined ? Number(r.status_code) : undefined,
        error: r.error_text ? String(r.error_text) : undefined,
      }))
      .reverse();
  }

  public getRoutingStats(workspaceOnly = true): PersistedRoutingStats[] {
    const sql = workspaceOnly
      ? `SELECT provider_id, model, task_type,
                COUNT(*) AS total_count,
                SUM(success) AS success_count,
                SUM(verified) AS verified_count,
                AVG(latency_ms) AS avg_latency_ms,
                MAX(timestamp) AS last_timestamp
         FROM routing_outcomes
         WHERE workspace_dir = ?
         GROUP BY provider_id, model, task_type
         ORDER BY verified_count DESC, success_count DESC, provider_id ASC`
      : `SELECT provider_id, model, task_type,
                COUNT(*) AS total_count,
                SUM(success) AS success_count,
                SUM(verified) AS verified_count,
                AVG(latency_ms) AS avg_latency_ms,
                MAX(timestamp) AS last_timestamp
         FROM routing_outcomes
         GROUP BY provider_id, model, task_type
         ORDER BY verified_count DESC, success_count DESC, provider_id ASC`;
    const rows = (
      workspaceOnly
        ? this.db.prepare(sql).all(this.workspaceDir)
        : this.db.prepare(sql).all()
    ) as Array<Record<string, unknown>>;

    return rows.map((r) => {
      const total = Number(r.total_count || 0);
      const success = Number(r.success_count || 0);
      const verified = Number(r.verified_count || 0);
      return {
        providerId: String(r.provider_id),
        model: String(r.model),
        taskType: String(r.task_type || 'general'),
        totalCount: total,
        successCount: success,
        verifiedCount: verified,
        failureCount: Math.max(0, total - success),
        verifiedRate: total > 0 ? Number((verified / total).toFixed(4)) : 0,
        avgLatencyMs: Math.round(Number(r.avg_latency_ms || 0)),
        lastTimestamp: String(r.last_timestamp || ''),
      };
    });
  }

  public clearRoutingLearning(workspaceOnly = true): number {
    const res = workspaceOnly
      ? this.db.prepare(`DELETE FROM routing_outcomes WHERE workspace_dir = ?`).run(this.workspaceDir)
      : this.db.prepare(`DELETE FROM routing_outcomes`).run();
    return Number(res.changes || 0);
  }
}
