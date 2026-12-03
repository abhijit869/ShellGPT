import * as path from 'node:path';
import {
  estimateTokens,
  type MemoryManager,
  type TaskPlanStep,
} from '@shellgpt/memory';
import type { PermissionEngine } from '@shellgpt/permissions';
import type { CodingToolkit, RepoIndex } from '@shellgpt/tools';
import type { ChatMessage } from '@shellgpt/providers';

export interface CanonicalContextEnvelope {
  sessionId: string;
  objective: string;
  userInstructions: string;
  projectInstructions: string;
  relevantFiles: Array<{ path: string; snippet?: string; score: number }>;
  repoIndexHits: Array<{ path: string; symbols: string[] }>;
  currentTaskGraph: TaskPlanStep[];
  completedTasks: string[];
  pendingTasks: string[];
  blockedTasks: string[];
  taskGraphSummary: string;
  recentToolResults: Array<{ toolName: string; status: string; outputSummary: string }>;
  errorHistory: Array<{ component: string; message: string; resolved: boolean }>;
  gitState: {
    branch: string;
    modifiedFiles: string[];
    untrackedFiles: string[];
  };
  verificationOutcomes: Array<{ command: string; passed: boolean; exitCode: number | null }>;
  permissionRestrictions: {
    mode: string;
    networkPolicy: string;
    protectedPathsNotice: string;
  };
  sessionSummary: string;
  projectMemories: Array<{ key: string; content: string }>;
  tokenBudget: {
    maxTokens: number;
    estimatedTokens: number;
    truncatedSections: string[];
  };
}

/**
 * Canonical Context Engine assembling bounded, secret-safe, provider-neutral context
 * across Mode A/B/C/D/E sessions without leaking entire repositories or protected files.
 */
export class CanonicalContextEngine {
  private readonly workspaceDir: string;
  private readonly memory: MemoryManager;
  private readonly permissions: PermissionEngine;
  private readonly toolkit: CodingToolkit;
  private readonly repoIndex?: RepoIndex;

  constructor(deps: {
    workspaceDir: string;
    memory: MemoryManager;
    permissions: PermissionEngine;
    toolkit: CodingToolkit;
    repoIndex?: RepoIndex;
  }) {
    this.workspaceDir = path.resolve(deps.workspaceDir);
    this.memory = deps.memory;
    this.permissions = deps.permissions;
    this.toolkit = deps.toolkit;
    this.repoIndex = deps.repoIndex;
  }

  private truncateDeterministic(raw: string, maxChars: number): string {
    if (!raw || raw.length <= maxChars) return raw;
    const headChars = Math.max(40, Math.floor(maxChars * 0.6));
    const tailChars = Math.max(20, maxChars - headChars - 36);
    const omitted = raw.length - headChars - tailChars;
    return `${raw.slice(0, headChars)}\n...[truncated ${omitted} chars]...\n${raw.slice(-tailChars)}`;
  }

  private retrieveRelevantFiles(
    objective: string,
    maxFiles = 5,
    maxSnippetChars = 600,
  ): {
    relevantFiles: Array<{ path: string; snippet?: string; score: number }>;
    repoIndexHits: Array<{ path: string; symbols: string[] }>;
  } {
    const terms = Array.from(
      new Set(
        objective
          .toLowerCase()
          .split(/[^a-z0-9_.-]+/)
          .filter((t) => t.length >= 3 && !['the', 'and', 'for', 'with', 'this', 'that'].includes(t)),
      ),
    ).slice(0, 12);

    const scoreMap = new Map<string, number>();
    const repoIndexHits: Array<{ path: string; symbols: string[] }> = [];

    // Use incremental RepoIndex if built on disk for fast symbol/dependency ranking
    const loadedIndex = this.repoIndex?.load();
    if (this.repoIndex && loadedIndex) {
      const idxHits = this.repoIndex.search(objective, maxFiles * 2);
      for (const hit of idxHits) {
        const full = path.join(this.workspaceDir, hit.path);
        if (this.permissions.isPathProtected(full) || !this.permissions.canReadPath(full)) continue;
        scoreMap.set(hit.path, Math.max(scoreMap.get(hit.path) ?? 0, hit.score));
        repoIndexHits.push({ path: hit.path, symbols: hit.matchedSymbols });
      }
    }

    const allFiles = this.toolkit.searchFiles();
    for (const rel of allFiles) {
      if (this.permissions.isPathProtected(path.join(this.workspaceDir, rel))) continue;
      const low = rel.toLowerCase();
      let score = 0;
      for (const term of terms) {
        if (low.includes(term)) score += 3;
      }
      if (score > 0) {
        scoreMap.set(rel, (scoreMap.get(rel) ?? 0) + score);
      }
    }

    const scored = Array.from(scoreMap.entries())
      .map(([rel, score]) => ({ path: rel, score }))
      .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));

    const relevantFiles: Array<{ path: string; snippet?: string; score: number }> = [];
    for (const hit of scored.slice(0, maxFiles)) {
      let snippet: string | undefined;
      try {
        const buf = this.permissions.safeReadFileSync(
          path.join(this.workspaceDir, hit.path),
          16 * 1024,
        );
        snippet = this.truncateDeterministic(buf.toString('utf8'), maxSnippetChars);
      } catch {
        snippet = undefined;
      }
      relevantFiles.push({ path: hit.path, snippet, score: hit.score });
    }
    return { relevantFiles, repoIndexHits: repoIndexHits.slice(0, 8) };
  }

  public buildEnvelope(params: {
    sessionId: string;
    objective: string;
    userInstructions?: string;
    projectInstructions?: string;
    maxContextTokens?: number;
    includeFileSnippets?: boolean;
  }): CanonicalContextEnvelope {
    const maxTokens = params.maxContextTokens ?? 24000;
    const session = this.memory.getSession(params.sessionId);
    const plan = this.memory.getLatestTaskPlan(params.sessionId);
    const tasks = this.memory.listSessionTasks(params.sessionId);
    const recentTools = this.memory.getRecentToolEvents(params.sessionId, 12);
    const recentErrors = this.memory.getRecentErrors(params.sessionId, 8);
    const gitStatus = this.toolkit.gitStatus();
    const tests = this.memory.getTestResults(params.sessionId).slice(0, 8);
    const projectMemories = this.memory
      .getProjectMemories()
      .slice(0, 8)
      .map((m) => ({ key: m.key, content: m.content }));
    const netPolicy = this.permissions.getNetworkPolicy();

    const retrieval =
      params.includeFileSnippets === false
        ? { relevantFiles: [], repoIndexHits: [] }
        : this.retrieveRelevantFiles(params.objective);
    const { relevantFiles, repoIndexHits } = retrieval;

    const completedTasks = tasks
      .filter((t) => t.state === 'COMPLETED')
      .map((t) => `[${t.agentId}] ${t.objective}`)
      .slice(-10);
    const blockedTasks = tasks
      .filter((t) =>
        ['BLOCKED', 'WAITING_FOR_PERMISSION', 'WAITING_FOR_APPROVAL', 'RECONCILIATION_REQUIRED'].includes(
          t.state,
        ),
      )
      .map((t) => `[${t.agentId}/${t.state}] ${t.objective}`)
      .slice(-10);
    const pendingTasks = tasks
      .filter(
        (t) =>
          ![
            'COMPLETED',
            'CANCELLED',
            'FAILED',
            'BLOCKED',
            'WAITING_FOR_PERMISSION',
            'WAITING_FOR_APPROVAL',
            'RECONCILIATION_REQUIRED',
          ].includes(t.state),
      )
      .map((t) => `[${t.agentId}/${t.state}] ${t.objective}`)
      .slice(-10);
    const taskGraphSummary = `${completedTasks.length} completed, ${pendingTasks.length} pending, ${blockedTasks.length} blocked (${plan?.steps.length ?? 0} planned steps)`;

    const envelope: CanonicalContextEnvelope = {
      sessionId: params.sessionId,
      objective: params.objective,
      userInstructions: params.userInstructions || '',
      projectInstructions: params.projectInstructions || '',
      relevantFiles,
      repoIndexHits,
      currentTaskGraph: plan?.steps || [],
      completedTasks,
      pendingTasks,
      blockedTasks,
      taskGraphSummary,
      recentToolResults: recentTools.map((t) => ({
        toolName: t.toolName,
        status: t.status,
        outputSummary: this.truncateDeterministic(t.resultSummary, 350),
      })),
      errorHistory: recentErrors.map((e) => ({
        component: e.component,
        message: e.message.slice(0, 240),
        resolved: e.resolved,
      })),
      gitState: {
        branch: gitStatus.branch,
        modifiedFiles: gitStatus.modified.slice(0, 30),
        untrackedFiles: gitStatus.untracked.slice(0, 30),
      },
      verificationOutcomes: tests.map((t) => ({
        command: t.command,
        passed: t.passed,
        exitCode: t.exitCode,
      })),
      permissionRestrictions: {
        mode: this.permissions.getMode(),
        networkPolicy: netPolicy.policy,
        protectedPathsNotice: 'Protected paths (.env, secrets.enc, .local-key, .git/config, .git/hooks) must never be read or modified.',
      },
      sessionSummary: session?.summary || '',
      projectMemories,
      tokenBudget: {
        maxTokens,
        estimatedTokens: 0,
        truncatedSections: [],
      },
    };

    return this.fitToBudget(envelope, maxTokens);
  }

  public fitToBudget(
    envelope: CanonicalContextEnvelope,
    maxTokens: number,
  ): CanonicalContextEnvelope {
    const truncatedSections: string[] = [];
    const copy: CanonicalContextEnvelope = {
      ...envelope,
      relevantFiles: envelope.relevantFiles.map((f) => ({ ...f })),
      repoIndexHits: envelope.repoIndexHits.map((h) => ({ ...h, symbols: [...h.symbols] })),
      recentToolResults: envelope.recentToolResults.map((r) => ({ ...r })),
      permissionRestrictions: { ...envelope.permissionRestrictions },
      tokenBudget: { maxTokens, estimatedTokens: 0, truncatedSections },
    };

    const measure = () => estimateTokens(JSON.stringify(copy));

    if (measure() > maxTokens && copy.relevantFiles.length > 0) {
      for (const f of copy.relevantFiles) {
        if (f.snippet && f.snippet.length > 200) {
          f.snippet = f.snippet.slice(0, 200) + '\n...[truncated]';
        }
      }
      truncatedSections.push('relevantFiles');
    }

    if (measure() > maxTokens && copy.recentToolResults.length > 4) {
      copy.recentToolResults = copy.recentToolResults.slice(-4);
      truncatedSections.push('recentToolResults');
    }

    if (measure() > maxTokens && copy.projectInstructions.length > 3000) {
      copy.projectInstructions = copy.projectInstructions.slice(0, 3000) + '\n...[truncated]';
      truncatedSections.push('projectInstructions');
    }

    if (measure() > maxTokens && copy.sessionSummary.length > 1500) {
      copy.sessionSummary = copy.sessionSummary.slice(-1500);
      truncatedSections.push('sessionSummary');
    }

    copy.tokenBudget.estimatedTokens = measure();
    return copy;
  }

  public toConversationHistory(
    sessionId: string,
    envelope: CanonicalContextEnvelope,
    recentLimit = 10,
  ): ChatMessage[] {
    const history = this.memory.getMessages(sessionId, recentLimit);
    const messages: ChatMessage[] = [];

    const contextHeaderParts = [
      `## Permission & Security Constraints (Non-Compactable)\nMode: ${envelope.permissionRestrictions.mode} | Network: ${envelope.permissionRestrictions.networkPolicy}\n${envelope.permissionRestrictions.protectedPathsNotice}`,
      envelope.projectInstructions,
      envelope.userInstructions ? `## User Instructions\n${envelope.userInstructions}` : '',
      envelope.sessionSummary ? `## Compacted Session Summary\n${envelope.sessionSummary}` : '',
      `## Task Graph Status\n${envelope.taskGraphSummary}`,
      envelope.blockedTasks.length > 0
        ? `## Blocked / Awaiting Approval Tasks\n${envelope.blockedTasks.map((t) => `- ${t}`).join('\n')}`
        : '',
      envelope.projectMemories.length > 0
        ? `## Project Memories\n${envelope.projectMemories.map((m) => `- ${m.key}: ${m.content}`).join('\n')}`
        : '',
      `## Repository State\nBranch: ${envelope.gitState.branch} | Modified: ${envelope.gitState.modifiedFiles.join(', ') || 'none'} | PermissionMode: ${envelope.permissionRestrictions.mode}`,
      envelope.repoIndexHits.length > 0
        ? `## Repo Index Symbol Hits\n${envelope.repoIndexHits.map((h) => `- ${h.path}${h.symbols.length ? ` (${h.symbols.join(', ')})` : ''}`).join('\n')}`
        : '',
      envelope.relevantFiles.length > 0
        ? `## Relevant Workspace Files\n${envelope.relevantFiles.map((f) => `- ${f.path}${f.snippet ? `\n\`\`\`\n${f.snippet}\n\`\`\`` : ''}`).join('\n')}`
        : '',
    ].filter(Boolean);

    messages.push({
      role: 'system',
      content: contextHeaderParts.join('\n\n'),
    });

    // Exclude the trailing user message if caller already appended current prompt and passes it separately
    const prior =
      history.length > 0 && history[history.length - 1].role === 'user'
        ? history.slice(0, -1)
        : history;

    let runningTokens = estimateTokens(messages[0].content);
    const maxHistoryTokens = Math.max(1000, Math.floor(envelope.tokenBudget.maxTokens * 0.6));
    const selected: ChatMessage[] = [];

    for (let i = prior.length - 1; i >= 0; i--) {
      const m = prior[i];
      if (m.role !== 'user' && m.role !== 'assistant') continue;
      const content = m.content.length > 2000 ? m.content.slice(0, 2000) + '...[truncated]' : m.content;
      const tok = estimateTokens(content);
      if (runningTokens + tok > maxHistoryTokens) break;
      runningTokens += tok;
      selected.unshift({ role: m.role, content });
    }

    messages.push(...selected);
    return messages;
  }

  public toAgentTransferBrief(
    envelope: CanonicalContextEnvelope,
    targetAgent: string,
  ): string {
    const sections = [
      `[Canonical Context Envelope -> ${targetAgent}]`,
      `Objective: ${envelope.objective}`,
      `Task Graph: ${envelope.taskGraphSummary}`,
      `Git Branch: ${envelope.gitState.branch} (Modified: ${envelope.gitState.modifiedFiles.join(', ') || 'none'})`,
      `Permissions: mode=${envelope.permissionRestrictions.mode}, network=${envelope.permissionRestrictions.networkPolicy}`,
      envelope.completedTasks.length > 0
        ? `Completed Tasks:\n${envelope.completedTasks.map((t) => `- ${t}`).join('\n')}`
        : '',
      envelope.pendingTasks.length > 0
        ? `Pending Tasks:\n${envelope.pendingTasks.map((t) => `- ${t}`).join('\n')}`
        : '',
      envelope.blockedTasks.length > 0
        ? `Blocked Tasks:\n${envelope.blockedTasks.map((t) => `- ${t}`).join('\n')}`
        : '',
      envelope.recentToolResults.length > 0
        ? `Recent Tool Results:\n${envelope.recentToolResults.slice(-4).map((r) => `- ${r.toolName} (${r.status}): ${r.outputSummary.slice(0, 160)}`).join('\n')}`
        : '',
      envelope.errorHistory.length > 0
        ? `Recent Errors:\n${envelope.errorHistory.slice(-3).map((e) => `- [${e.component}] ${e.message}`).join('\n')}`
        : '',
      envelope.relevantFiles.length > 0
        ? `Relevant Files: ${envelope.relevantFiles.map((f) => f.path).join(', ')}`
        : '',
    ].filter(Boolean);

    return sections.join('\n\n');
  }
}
