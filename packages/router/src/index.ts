import { z } from 'zod';

export const RoutingStrategySchema = z.enum([
  'priority',
  'balanced',
  'fast',
  'quality',
  'max-quality',
  'adaptive',
  'low-cost',
  'local-only',
  'privacy-first',
  'custom-priority',
  'capability',
  'task-type',
  'latency',
  'cost',
  'context-length',
  'health',
  'manual',
]);
export type RoutingStrategy = z.infer<typeof RoutingStrategySchema>;

export const RoutingTaskTypeSchema = z.enum([
  'chat',
  'planning',
  'architecture',
  'coding',
  'debugging',
  'testing',
  'review',
  'documentation',
  'summarization',
  'classification',
  'fast',
  'research',
]);
export type RoutingTaskType = z.infer<typeof RoutingTaskTypeSchema>;

export const DataClassificationSchema = z.enum(['public', 'internal', 'confidential', 'restricted']);
export type DataClassification = z.infer<typeof DataClassificationSchema>;

/**
 * Classifies a prompt into one of the 10 primary V6 task specializations cleanly.
 */
export function classifyPromptTaskType(prompt: string): RoutingTaskType {
  const low = prompt.toLowerCase();
  if (/\b(?:architect|architecture|system design|schema design|component diagram)\b/.test(low)) {
    return 'architecture';
  }
  if (/\b(?:plan|roadmap|checklist|milestones?|break down|steps to)\b/.test(low)) {
    return 'planning';
  }
  if (/\b(?:debug|stack trace|crash|exception|root cause|bug|failing test|why does)\b/.test(low)) {
    return 'debugging';
  }
  if (/\b(?:test|unit test|e2e|coverage|assert|spec|vitest|pytest)\b/.test(low)) {
    return 'testing';
  }
  if (/\b(?:review|audit|red team|security check|inspect diff|pr review)\b/.test(low)) {
    return 'review';
  }
  if (/\b(?:document|docs|readme|changelog|docstring|comment|guide)\b/.test(low)) {
    return 'documentation';
  }
  if (/\b(?:summarize|summary|tldr|tl;dr|condense|digest)\b/.test(low)) {
    return 'summarization';
  }
  if (/\b(?:classify|categorize|label|triage|tag)\b/.test(low)) {
    return 'classification';
  }
  if (/\b(?:implement|write|refactor|edit|patch|fix|create|build|add|update)\b/.test(low)) {
    return 'coding';
  }
  return 'chat';
}

export const ModelCandidateSchema = z.object({
  providerId: z.string().min(1),
  model: z.string().min(1),
  credentialProfileId: z.string().optional(),
  enabled: z.boolean(),
  healthy: z.boolean(),
  authenticated: z.boolean(),
  authorized: z.boolean(),
  revoked: z.boolean().default(false),
  expired: z.boolean().default(false),
  budgetExhausted: z.boolean().default(false),
  dataSharingAllowed: z.boolean().default(true),
  allowedDataClassifications: z
    .array(DataClassificationSchema)
    .default(['public', 'internal', 'confidential']),
  enforcesExecutionRestrictions: z.boolean().default(true),
  local: z.boolean().default(false),
  priority: z.number().default(100),
  capabilities: z.array(z.string()).default([]),
  taskTypes: z.array(z.string()).default([]),
  contextTokens: z.number().positive().optional(),
  costPerMillion: z.number().nonnegative().optional(),
  costMeasurement: z.enum(['configured', 'discovered', 'unavailable']).default('unavailable'),
  latencyMs: z.number().nonnegative().optional(),
  latencyMeasurement: z.enum(['measured', 'probe', 'unavailable']).default('unavailable'),
  healthScore: z.number().min(0).max(100).default(100),
  historicalSuccessRate: z.number().min(0).max(1).optional(),
});
export type ModelCandidate = z.input<typeof ModelCandidateSchema>;
export type NormalizedModelCandidate = z.output<typeof ModelCandidateSchema>;
export type ModelCandidateInput = ModelCandidate;

export interface RoutingRequest {
  strategy?: RoutingStrategy;
  providerId?: string;
  model?: string;
  credentialProfileId?: string;
  taskType?: RoutingTaskType;
  taskSpecialization?: { providerId?: string; model?: string };
  agentRole?: string;
  requiredCapabilities?: string[];
  contextTokens?: number;
  maxCostPerMillion?: number;
  excludeProviders?: string[];
  local?: boolean;
  requireDataSharingAllowed?: boolean;
  dataClassification?: DataClassification;
  requireExecutionRestrictions?: boolean;
  customPriorityOrder?: string[];
  minAdaptiveSamples?: number;
}

export interface RejectedCandidate {
  providerId: string;
  model: string;
  credentialProfileId?: string;
  stage: 'capability' | 'security' | 'authentication' | 'budget' | 'health' | 'pin';
  reason: string;
}

export interface RankedCandidate {
  candidate: NormalizedModelCandidate;
  score: number;
  reasons: string[];
}

export interface RoutingExplanation {
  strategy: RoutingStrategy;
  pipelineStages: string[];
  selected?: NormalizedModelCandidate;
  ranked: RankedCandidate[];
  rejected: RejectedCandidate[];
  summary: string;
}

export interface RouteOutcomeRecord {
  timestamp: string;
  providerId: string;
  model: string;
  strategy: RoutingStrategy;
  taskType?: string;
  success: boolean;
  verified?: boolean;
  verificationSource?: string;
  latencyMs: number;
  statusCode?: number;
  error?: string;
}

export interface CandidateHealthStats {
  key: string;
  providerId: string;
  model: string;
  successCount: number;
  failureCount: number;
  verifiedCount: number;
  verifiedRate?: number;
  ewmaLatencyMs?: number;
  cooldownUntilMs?: number;
  lastError?: string;
  lastUpdatedAt: string;
  taskStats: Record<
    string,
    { total: number; success: number; verified: number; avgLatencyMs?: number }
  >;
}

const ROUTER_PIPELINE_STAGES = [
  '1_request_classification',
  '2_capability_filtering',
  '3_security_filtering',
  '4_authentication_filtering',
  '5_budget_filtering',
  '6_health_evaluation',
  '7_candidate_scoring',
  '8_backend_selection',
];

/**
 * Deterministic Model & Provider Router V5 with explicit 8-stage filtering & scoring pipeline,
 * measured EWMA latency tracking, Retry-After cooldowns, and explainability (`/route explain`).
 * Agent runtime orchestration remains owned by ShellGPTOrchestrator.
 */
export class ModelRouter {
  private readonly healthStats = new Map<string, CandidateHealthStats>();
  private readonly history: RouteOutcomeRecord[] = [];

  private candidateKey(providerId: string, model: string): string {
    return `${providerId}::${model}`;
  }

  public recordOutcome(outcome: {
    providerId: string;
    model: string;
    strategy?: RoutingStrategy;
    taskType?: string;
    success: boolean;
    verified?: boolean;
    verificationSource?: string;
    latencyMs: number;
    statusCode?: number;
    retryAfterMs?: number;
    error?: string;
    timestamp?: string;
  }): void {
    const key = this.candidateKey(outcome.providerId, outcome.model);
    const nowIso = outcome.timestamp || new Date().toISOString();
    const prev = this.healthStats.get(key) || {
      key,
      providerId: outcome.providerId,
      model: outcome.model,
      successCount: 0,
      failureCount: 0,
      verifiedCount: 0,
      lastUpdatedAt: nowIso,
      taskStats: {},
    };

    const isVerifiedPass = Boolean(outcome.success && outcome.verified);
    if (outcome.success) {
      prev.successCount += 1;
      prev.cooldownUntilMs = undefined;
      prev.lastError = undefined;
      if (isVerifiedPass) {
        prev.verifiedCount += 1;
      }
    } else {
      prev.failureCount += 1;
      prev.lastError = outcome.error;
      if (outcome.statusCode === 429 || (outcome.retryAfterMs && outcome.retryAfterMs > 0)) {
        const cooldown = outcome.retryAfterMs && outcome.retryAfterMs > 0 ? outcome.retryAfterMs : 30_000;
        prev.cooldownUntilMs = Date.now() + cooldown;
      }
    }

    if (Number.isFinite(outcome.latencyMs) && outcome.latencyMs >= 0) {
      prev.ewmaLatencyMs =
        prev.ewmaLatencyMs === undefined
          ? outcome.latencyMs
          : Math.round(0.35 * outcome.latencyMs + 0.65 * prev.ewmaLatencyMs);
    }
    const totalAll = prev.successCount + prev.failureCount;
    prev.verifiedRate = totalAll > 0 ? prev.verifiedCount / totalAll : undefined;

    if (outcome.taskType) {
      const t = prev.taskStats[outcome.taskType] || { total: 0, success: 0, verified: 0 };
      t.total += 1;
      if (outcome.success) t.success += 1;
      if (isVerifiedPass) t.verified += 1;
      if (Number.isFinite(outcome.latencyMs) && outcome.latencyMs >= 0) {
        t.avgLatencyMs =
          t.avgLatencyMs === undefined
            ? outcome.latencyMs
            : Math.round(0.35 * outcome.latencyMs + 0.65 * t.avgLatencyMs);
      }
      prev.taskStats[outcome.taskType] = t;
    }

    prev.lastUpdatedAt = nowIso;
    this.healthStats.set(key, prev);

    this.history.push({
      timestamp: nowIso,
      providerId: outcome.providerId,
      model: outcome.model,
      strategy: outcome.strategy || 'priority',
      taskType: outcome.taskType,
      success: outcome.success,
      verified: outcome.verified,
      verificationSource: outcome.verificationSource,
      latencyMs: outcome.latencyMs,
      statusCode: outcome.statusCode,
      error: outcome.error,
    });
    if (this.history.length > 500) {
      this.history.shift();
    }
  }

  public loadPersistedOutcomes(records: RouteOutcomeRecord[]): void {
    for (const r of records) {
      this.recordOutcome({
        providerId: r.providerId,
        model: r.model,
        strategy: r.strategy,
        taskType: r.taskType,
        success: r.success,
        verified: r.verified,
        verificationSource: r.verificationSource,
        latencyMs: r.latencyMs,
        statusCode: r.statusCode,
        error: r.error,
        timestamp: r.timestamp,
      });
    }
  }

  public resetLearning(): void {
    this.healthStats.clear();
    this.history.length = 0;
  }

  public getRoutingStats(): CandidateHealthStats[] {
    return this.getCandidateHealth().sort(
      (a, b) =>
        (b.verifiedRate ?? 0) - (a.verifiedRate ?? 0) ||
        b.successCount - a.successCount ||
        a.key.localeCompare(b.key),
    );
  }

  public getRouteHistory(limit = 50): RouteOutcomeRecord[] {
    return this.history.slice(-limit);
  }

  public getCandidateHealth(): CandidateHealthStats[] {
    return Array.from(this.healthStats.values());
  }

  public isInCooldown(providerId: string, model: string): boolean {
    const st = this.healthStats.get(this.candidateKey(providerId, model));
    return Boolean(st?.cooldownUntilMs && st.cooldownUntilMs > Date.now());
  }

  private enrichCandidateWithTelemetry(c: NormalizedModelCandidate): NormalizedModelCandidate {
    const st = this.healthStats.get(this.candidateKey(c.providerId, c.model));
    if (!st) return c;
    const total = st.successCount + st.failureCount;
    const rate = total > 0 ? st.successCount / total : c.historicalSuccessRate;
    return {
      ...c,
      latencyMs: st.ewmaLatencyMs ?? c.latencyMs,
      latencyMeasurement: st.ewmaLatencyMs !== undefined ? 'measured' : c.latencyMeasurement,
      historicalSuccessRate: rate,
      healthScore:
        total > 0 ? Math.max(0, Math.min(100, Math.round((st.successCount / total) * 100))) : c.healthScore,
    };
  }

  public select(
    input: ModelCandidateInput[],
    request: RoutingRequest = {},
  ): { selected?: NormalizedModelCandidate; rejected: RejectedCandidate[]; ranked: RankedCandidate[] } {
    // Stage 1: Request classification
    const strategy: RoutingStrategy =
      request.strategy ?? (request.providerId || request.model ? 'manual' : 'priority');
    const rejected: RejectedCandidate[] = [];
    const eligible: NormalizedModelCandidate[] = [];

    // Stages 2–6: Hard filtering
    for (const raw of input) {
      const parsed = ModelCandidateSchema.parse(raw);
      const c = this.enrichCandidateWithTelemetry(parsed);
      const rejection = this.checkEligibility(c, strategy, request);
      if (rejection) {
        rejected.push({
          providerId: c.providerId,
          model: c.model,
          credentialProfileId: c.credentialProfileId,
          stage: rejection.stage,
          reason: rejection.reason,
        });
      } else {
        eligible.push(c);
      }
    }

    // Stage 7: Candidate scoring
    const ranked: RankedCandidate[] = eligible.map((c) => {
      const { score, reasons } = this.scoreCandidate(c, strategy, request);
      return { candidate: c, score, reasons };
    });

    ranked.sort((a, b) => {
      const scoreDiff = a.score - b.score;
      if (scoreDiff !== 0) return scoreDiff;
      const prioDiff = a.candidate.priority - b.candidate.priority;
      if (prioDiff !== 0) return prioDiff;
      const provCmp = a.candidate.providerId.localeCompare(b.candidate.providerId);
      if (provCmp !== 0) return provCmp;
      return a.candidate.model.localeCompare(b.candidate.model);
    });

    // Stage 8: Backend selection
    return {
      selected: ranked[0]?.candidate,
      ranked,
      rejected,
    };
  }

  public explain(input: ModelCandidateInput[], request: RoutingRequest = {}): RoutingExplanation {
    const strategy: RoutingStrategy =
      request.strategy ?? (request.providerId || request.model ? 'manual' : 'priority');
    const { selected, ranked, rejected } = this.select(input, request);

    const lines: string[] = [];
    if (selected) {
      const top = ranked[0];
      lines.push(
        `Selected ${selected.providerId}/${selected.model}` +
          (selected.credentialProfileId ? ` (profile=${selected.credentialProfileId})` : '') +
          ` using strategy="${strategy}" (${top.reasons.join('; ')}).`,
      );
    } else {
      lines.push(`No eligible candidate matched routing policy (strategy="${strategy}").`);
    }
    if (rejected.length > 0) {
      lines.push(
        `Rejected ${rejected.length} candidate(s): ` +
          rejected.map((r) => `${r.providerId}/${r.model} [${r.stage}]: ${r.reason}`).join(' | '),
      );
    }

    return {
      strategy,
      pipelineStages: ROUTER_PIPELINE_STAGES,
      selected,
      ranked,
      rejected,
      summary: lines.join('\n'),
    };
  }

  private checkEligibility(
    c: NormalizedModelCandidate,
    strategy: RoutingStrategy,
    request: RoutingRequest,
  ): { stage: RejectedCandidate['stage']; reason: string } | undefined {
    // Stage 2: Capability filtering
    if (!c.enabled) return { stage: 'capability', reason: 'disabled' };
    if (request.providerId && c.providerId !== request.providerId) {
      return { stage: 'pin', reason: 'manual provider pin' };
    }
    if (request.credentialProfileId && c.credentialProfileId !== request.credentialProfileId) {
      return { stage: 'pin', reason: 'manual credential profile pin' };
    }
    if (request.model && c.model !== request.model) {
      return { stage: 'pin', reason: 'manual model pin' };
    }
    if (request.local !== undefined && c.local !== request.local) {
      return { stage: 'capability', reason: 'runtime class' };
    }
    if (strategy === 'local-only' && !c.local) {
      return { stage: 'security', reason: 'local-only strategy requires local runtime' };
    }
    if (request.requiredCapabilities?.some((cap) => !c.capabilities.includes(cap))) {
      return { stage: 'capability', reason: 'missing capability' };
    }
    if (
      request.contextTokens !== undefined &&
      (c.contextTokens === undefined || c.contextTokens < request.contextTokens)
    ) {
      return { stage: 'capability', reason: 'insufficient known context capacity' };
    }

    // Stage 3: Security & data-sharing boundaries
    if (
      (request.requireDataSharingAllowed || strategy === 'privacy-first') &&
      !c.local &&
      !c.dataSharingAllowed
    ) {
      return { stage: 'security', reason: 'violates data-sharing policy' };
    }
    if (request.dataClassification && !c.local) {
      if (request.dataClassification === 'restricted') {
        return {
          stage: 'security',
          reason: 'restricted data classification requires local runtime',
        };
      }
      if (!c.allowedDataClassifications.includes(request.dataClassification)) {
        return {
          stage: 'security',
          reason: `provider disallows "${request.dataClassification}" data classification`,
        };
      }
      if (request.dataClassification !== 'public' && !c.dataSharingAllowed) {
        return {
          stage: 'security',
          reason: `data sharing disabled for "${request.dataClassification}" workload`,
        };
      }
    }
    if (request.requireExecutionRestrictions && !c.enforcesExecutionRestrictions) {
      return { stage: 'security', reason: 'cannot enforce required execution restrictions' };
    }

    // Stage 4: Authentication filtering
    if (!c.authorized) return { stage: 'authentication', reason: 'not authorized' };
    if (!c.authenticated) return { stage: 'authentication', reason: 'not authenticated' };
    if (c.revoked) return { stage: 'authentication', reason: 'credential profile revoked' };
    if (c.expired) return { stage: 'authentication', reason: 'credential profile expired' };

    // Stage 5: Budget filtering
    if (c.budgetExhausted) return { stage: 'budget', reason: 'exceeds configured budget' };
    if (
      request.maxCostPerMillion !== undefined &&
      (c.costPerMillion === undefined || c.costPerMillion > request.maxCostPerMillion)
    ) {
      return { stage: 'budget', reason: 'unknown or excessive cost' };
    }

    // Stage 6: Health evaluation
    if (!c.healthy) return { stage: 'health', reason: 'unhealthy' };
    if (request.excludeProviders?.includes(c.providerId)) {
      return { stage: 'health', reason: 'excluded after failure' };
    }
    if (this.isInCooldown(c.providerId, c.model)) {
      return { stage: 'health', reason: 'rate-limit cooldown active' };
    }

    return undefined;
  }

  /** Lower score wins. Hard security/capability eligibility already ran before scoring. */
  private scoreCandidate(
    c: NormalizedModelCandidate,
    strategy: RoutingStrategy,
    request: RoutingRequest,
  ): { score: number; reasons: string[] } {
    const reasons: string[] = [];

    if (strategy === 'cost' || strategy === 'low-cost') {
      const score = c.costPerMillion ?? Number.POSITIVE_INFINITY;
      reasons.push(`costPerMillion=${c.costPerMillion ?? 'unknown'} (${c.costMeasurement})`);
      return { score, reasons };
    }
    if (strategy === 'latency' || strategy === 'fast') {
      const score = c.latencyMs ?? Number.POSITIVE_INFINITY;
      reasons.push(`latencyMs=${c.latencyMs ?? 'unknown'} (${c.latencyMeasurement})`);
      return { score, reasons };
    }
    if (strategy === 'context-length') {
      const score = c.contextTokens !== undefined ? -c.contextTokens : Number.POSITIVE_INFINITY;
      reasons.push(`contextTokens=${c.contextTokens ?? 'unknown'}`);
      return { score, reasons };
    }
    if (strategy === 'health') {
      const score = -c.healthScore + (c.latencyMs ?? 1000) / 10000;
      reasons.push(`healthScore=${c.healthScore}`);
      return { score, reasons };
    }
    if (strategy === 'capability' || strategy === 'quality') {
      const ctxBonus = c.contextTokens ? Math.min(20, c.contextTokens / 32000) : 0;
      const score = -(c.capabilities.length * 10 + ctxBonus + c.healthScore * 0.1);
      reasons.push(`capabilities=${c.capabilities.length}, healthScore=${c.healthScore}`);
      return { score, reasons };
    }
    if (strategy === 'max-quality') {
      const ctxBonus = c.contextTokens ? Math.min(40, c.contextTokens / 16000) : 0;
      const reasoningBonus = c.capabilities.includes('reasoning') ? 25 : 0;
      const toolBonus = c.capabilities.includes('tools') ? 15 : 0;
      const st = this.healthStats.get(this.candidateKey(c.providerId, c.model));
      const verifiedBonus = st?.verifiedRate !== undefined ? st.verifiedRate * 30 : 0;
      const score = Number(
        -(
          c.capabilities.length * 12 +
          reasoningBonus +
          toolBonus +
          ctxBonus +
          c.healthScore * 0.25 +
          verifiedBonus
        ).toFixed(3),
      );
      reasons.push(
        `max-quality(caps=${c.capabilities.length}, ctx=${c.contextTokens ?? 'unknown'}, health=${c.healthScore}, verifiedRate=${st?.verifiedRate !== undefined ? st.verifiedRate.toFixed(2) : 'n/a'})`,
      );
      return { score, reasons };
    }
    if (strategy === 'adaptive') {
      const minSamples = request.minAdaptiveSamples ?? 3;
      const st = this.healthStats.get(this.candidateKey(c.providerId, c.model));
      const totalAll = st ? st.successCount + st.failureCount : 0;
      const taskEntry = request.taskType && st ? st.taskStats[request.taskType] : undefined;
      const specMatch =
        request.taskSpecialization &&
        (!request.taskSpecialization.providerId ||
          request.taskSpecialization.providerId === c.providerId) &&
        (!request.taskSpecialization.model || request.taskSpecialization.model === c.model)
          ? 25
          : 0;
      const taskTagMatch =
        request.taskType && c.taskTypes.includes(request.taskType) ? 15 : 0;

      let outcomeBonus = 0;
      let outcomeSource = `insufficient-samples(${totalAll}<${minSamples})`;
      if (taskEntry && taskEntry.total >= minSamples) {
        const rate =
          taskEntry.verified > 0
            ? taskEntry.verified / taskEntry.total
            : taskEntry.success / taskEntry.total;
        outcomeBonus = (rate - 0.5) * 80;
        outcomeSource = `task(${request.taskType}) n=${taskEntry.total} rate=${rate.toFixed(2)}`;
      } else if (st && totalAll >= minSamples) {
        const rate =
          st.verifiedCount > 0
            ? st.verifiedCount / totalAll
            : st.successCount / totalAll;
        outcomeBonus = (rate - 0.5) * 60;
        outcomeSource = `overall n=${totalAll} rate=${rate.toFixed(2)}`;
      }

      const hasEnoughOverall = Boolean(st && totalAll >= minSamples);
      const effectiveLatency = hasEnoughOverall ? c.latencyMs : undefined;
      const latencyPenalty =
        effectiveLatency !== undefined ? Math.min(20, effectiveLatency / 250) : 10;
      const healthBonus = hasEnoughOverall ? (c.healthScore - 50) * 0.25 : 0;
      const score = Number(
        (
          c.priority * 0.25 +
          latencyPenalty -
          outcomeBonus -
          specMatch -
          taskTagMatch -
          healthBonus
        ).toFixed(3),
      );
      reasons.push(
        `adaptive(${outcomeSource}, spec=${specMatch + taskTagMatch}, latency=${c.latencyMs ?? 'unknown'}, score=${score})`,
      );
      return { score, reasons };
    }
    if (strategy === 'privacy-first') {
      const localBias = c.local ? 0 : 1000;
      const score = localBias + c.priority;
      reasons.push(c.local ? 'local runtime preferred for privacy-first' : `cloud priority=${c.priority}`);
      return { score, reasons };
    }
    if (strategy === 'local-only') {
      reasons.push(`local priority=${c.priority}`);
      return { score: c.priority, reasons };
    }
    if (strategy === 'balanced') {
      const latencyPenalty = c.latencyMs !== undefined ? Math.min(50, c.latencyMs / 100) : 25;
      const costPenalty = c.costPerMillion !== undefined ? Math.min(50, c.costPerMillion * 2) : 15;
      const capBonus = c.capabilities.length * 3;
      const healthPenalty = (100 - c.healthScore) * 0.5;
      const score = Number((c.priority * 0.5 + latencyPenalty + costPenalty + healthPenalty - capBonus).toFixed(3));
      reasons.push(`balanced(priority=${c.priority}, latency=${c.latencyMs ?? 'unknown'}, cost=${c.costPerMillion ?? 'unknown'})`);
      return { score, reasons };
    }
    if (strategy === 'custom-priority' && request.customPriorityOrder?.length) {
      const idx = request.customPriorityOrder.indexOf(c.providerId);
      const score = idx >= 0 ? idx : request.customPriorityOrder.length + c.priority;
      reasons.push(`customPriorityRank=${score}`);
      return { score, reasons };
    }
    if (strategy === 'task-type') {
      const matched = request.taskType && c.taskTypes.includes(request.taskType) ? 0 : 100;
      reasons.push(
        matched === 0
          ? `taskType=${request.taskType} matched`
          : `taskType=${request.taskType || 'general'} fallback priority=${c.priority}`,
      );
      return { score: matched + c.priority, reasons };
    }

    reasons.push(`priority=${c.priority}`);
    return { score: c.priority, reasons };
  }
}
