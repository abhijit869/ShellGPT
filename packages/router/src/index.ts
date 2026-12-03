import { z } from 'zod';

export const RoutingStrategySchema = z.enum([
  'priority',
  'capability',
  'task-type',
  'latency',
  'cost',
  'context-length',
  'health',
  'manual',
]);
export type RoutingStrategy = z.infer<typeof RoutingStrategySchema>;

export const ModelCandidateSchema = z.object({
  providerId: z.string().min(1),
  model: z.string().min(1),
  credentialProfileId: z.string().optional(),
  enabled: z.boolean(),
  healthy: z.boolean(),
  authenticated: z.boolean(),
  authorized: z.boolean(),
  revoked: z.boolean().default(false),
  budgetExhausted: z.boolean().default(false),
  dataSharingAllowed: z.boolean().default(true),
  enforcesExecutionRestrictions: z.boolean().default(true),
  local: z.boolean().default(false),
  priority: z.number().default(100),
  capabilities: z.array(z.string()).default([]),
  taskTypes: z.array(z.string()).default([]),
  contextTokens: z.number().positive().optional(),
  costPerMillion: z.number().nonnegative().optional(),
  latencyMs: z.number().nonnegative().optional(),
  healthScore: z.number().min(0).max(100).default(100),
});
export type ModelCandidate = z.input<typeof ModelCandidateSchema>;
export type NormalizedModelCandidate = z.output<typeof ModelCandidateSchema>;
export type ModelCandidateInput = ModelCandidate;

export interface RoutingRequest {
  strategy?: RoutingStrategy;
  providerId?: string;
  model?: string;
  credentialProfileId?: string;
  taskType?: 'chat' | 'coding' | 'planning' | 'review' | 'fast' | 'research';
  agentRole?: string;
  requiredCapabilities?: string[];
  contextTokens?: number;
  maxCostPerMillion?: number;
  excludeProviders?: string[];
  local?: boolean;
  requireDataSharingAllowed?: boolean;
  requireExecutionRestrictions?: boolean;
}

export interface RejectedCandidate {
  providerId: string;
  model: string;
  credentialProfileId?: string;
  reason: string;
}

export interface RankedCandidate {
  candidate: NormalizedModelCandidate;
  score: number;
  reasons: string[];
}

export interface RoutingExplanation {
  strategy: RoutingStrategy;
  selected?: NormalizedModelCandidate;
  ranked: RankedCandidate[];
  rejected: RejectedCandidate[];
  summary: string;
}

/**
 * Pure deterministic model & provider router with hard security/capability eligibility gates
 * followed by policy-aware ranking and explainability (`/route explain`).
 * Agent runtime orchestration remains owned by ShellGPTOrchestrator.
 */
export class ModelRouter {
  public select(
    input: ModelCandidateInput[],
    request: RoutingRequest = {},
  ): { selected?: NormalizedModelCandidate; rejected: RejectedCandidate[]; ranked: RankedCandidate[] } {
    const strategy: RoutingStrategy = request.strategy ?? (request.providerId || request.model ? 'manual' : 'priority');
    const rejected: RejectedCandidate[] = [];
    const eligible: NormalizedModelCandidate[] = [];

    for (const raw of input) {
      const c = ModelCandidateSchema.parse(raw);
      const reason = this.checkEligibility(c, request);
      if (reason) {
        rejected.push({
          providerId: c.providerId,
          model: c.model,
          credentialProfileId: c.credentialProfileId,
          reason,
        });
      } else {
        eligible.push(c);
      }
    }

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

    return {
      selected: ranked[0]?.candidate,
      ranked,
      rejected,
    };
  }

  public explain(input: ModelCandidateInput[], request: RoutingRequest = {}): RoutingExplanation {
    const strategy: RoutingStrategy = request.strategy ?? (request.providerId || request.model ? 'manual' : 'priority');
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
          rejected.map((r) => `${r.providerId}/${r.model}: ${r.reason}`).join(' | '),
      );
    }

    return {
      strategy,
      selected,
      ranked,
      rejected,
      summary: lines.join('\n'),
    };
  }

  private checkEligibility(c: NormalizedModelCandidate, request: RoutingRequest): string | undefined {
    if (!c.enabled) return 'disabled';
    if (!c.authorized) return 'not authorized';
    if (!c.authenticated) return 'not authenticated';
    if (c.revoked) return 'credential profile revoked';
    if (c.budgetExhausted) return 'exceeds configured budget';
    if (!c.healthy) return 'unhealthy';
    if (request.requireDataSharingAllowed && !c.dataSharingAllowed) return 'violates data-sharing policy';
    if (request.requireExecutionRestrictions && !c.enforcesExecutionRestrictions) {
      return 'cannot enforce required execution restrictions';
    }
    if (request.excludeProviders?.includes(c.providerId)) return 'excluded after failure';
    if (request.providerId && c.providerId !== request.providerId) return 'manual provider pin';
    if (request.credentialProfileId && c.credentialProfileId !== request.credentialProfileId) {
      return 'manual credential profile pin';
    }
    if (request.model && c.model !== request.model) return 'manual model pin';
    if (request.local !== undefined && c.local !== request.local) return 'runtime class';
    if (request.requiredCapabilities?.some((cap) => !c.capabilities.includes(cap))) {
      return 'missing capability';
    }
    if (
      request.contextTokens !== undefined &&
      (c.contextTokens === undefined || c.contextTokens < request.contextTokens)
    ) {
      return 'insufficient known context capacity';
    }
    if (
      request.maxCostPerMillion !== undefined &&
      (c.costPerMillion === undefined || c.costPerMillion > request.maxCostPerMillion)
    ) {
      return 'unknown or excessive cost';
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

    if (strategy === 'cost') {
      const score = c.costPerMillion ?? Number.POSITIVE_INFINITY;
      reasons.push(`costPerMillion=${c.costPerMillion ?? 'unknown'}`);
      return { score, reasons };
    }
    if (strategy === 'latency') {
      const score = c.latencyMs ?? Number.POSITIVE_INFINITY;
      reasons.push(`latencyMs=${c.latencyMs ?? 'unknown'}`);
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
    if (strategy === 'capability') {
      const score = -c.capabilities.length;
      reasons.push(`capabilities=${c.capabilities.length}`);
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
