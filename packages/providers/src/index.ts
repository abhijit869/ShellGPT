import { streamOpenAI, openAIHistory } from './openai-stream.ts';
import {
  streamAnthropic,
  streamGemini,
  streamOpenAIResponses,
  type ProtocolPluginHandler,
} from './multi-stream.ts';
export type { ProtocolPluginHandler } from './multi-stream.ts';
import {
  ModelRouter,
  type ModelCandidate,
  type RoutingRequest,
  type RoutingExplanation,
  type RouteOutcomeRecord,
  type CandidateHealthStats,
} from '../../router/src/index.ts';
import {
  ModelRegistry,
  type DiscoveredModelMetadata,
  type ModelCatalogEntry,
} from './model-registry.ts';
export * from './model-registry.ts';
import * as crypto from 'node:crypto';
import {
  type ProviderProfile,
  type CredentialProfile,
  type ProviderCapabilityFlags,
  type ApiFormat,
  resolveAsemproticConfig,
  type SecretStore,
} from '@shellgpt/config';
import { estimateTokens } from '@shellgpt/memory';

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ToolCallRequest {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface MessageAttachment {
  type: 'image_url' | 'image_base64';
  url?: string;
  mimeType?: string;
  data?: string;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  name?: string;
  toolCallId?: string;
  toolCalls?: ToolCallRequest[];
  attachments?: MessageAttachment[];
}

export interface GenerateRequest {
  requestId?: string;
  model?: string;
  credentialProfileId?: string;
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  toolChoice?: 'auto' | 'none' | 'required' | { name: string };
  maxTokens?: number;
  temperature?: number;
  reasoningEffort?: 'low' | 'medium' | 'high';
  responseFormat?: { type: 'json_object' | 'json_schema'; schema?: Record<string, unknown> };
  stream?: boolean;
  signal?: AbortSignal;
}

export interface GenerateResponse {
  id: string;
  providerId: string;
  credentialProfileId?: string;
  model: string;
  text: string;
  toolCalls: ToolCallRequest[];
  finishReason: 'stop' | 'tool_calls' | 'length' | 'error';
  usage: {
    inputTokens: number | 'unavailable';
    outputTokens: number | 'unavailable';
    totalTokens: number | 'unavailable';
    measurementType: 'measured' | 'estimated' | 'unavailable';
    estimatedCostUsd: number | 'unavailable';
  };
  reducedCapabilityWarning?: string;
}

export interface ProviderHealthStatus {
  providerId: string;
  healthy: boolean;
  authenticated: boolean;
  availableModels: string[];
  supportsTools: boolean;
  supportsStreaming: boolean;
  capabilities: ProviderCapabilityFlags;
  activeCredentialProfileId?: string;
  latencyMs?: number;
  diagnostic: string;
  lastError?: string;
}

export interface ModelProvider {
  readonly id: string;
  readonly profile: ProviderProfile;
  initialize(): Promise<void>;
  getCapabilities(): ProviderCapabilityFlags;
  authenticate(credentialProfileId?: string): Promise<{ authenticated: boolean; detail: string; profileId?: string }>;
  listModels(options?: { refresh?: boolean }): Promise<string[]>;
  listModelMetadata?(): Promise<DiscoveredModelMetadata[]>;
  validateModel(model: string): Promise<boolean>;
  generate(request: GenerateRequest): Promise<GenerateResponse>;
  stream(
    request: GenerateRequest,
    onChunk: (delta: { text?: string; toolCall?: ToolCallRequest }) => void,
  ): Promise<GenerateResponse>;
  executeToolCalls(
    toolCalls: ToolCallRequest[],
    executor: (call: ToolCallRequest) => Promise<string>,
  ): Promise<Array<{ toolCallId: string; name: string; output: string }>>;
  cancel(requestId: string): void;
  estimateUsage(
    request: GenerateRequest,
    responseText: string,
  ): GenerateResponse['usage'];
  healthCheck(): Promise<ProviderHealthStatus>;
}

const DEFAULT_CAPABILITY_PROFILES: Record<string, Partial<ProviderCapabilityFlags>> = {
  openai: { streaming: true, toolCalls: true, parallelTools: true, structuredOutput: true, images: true, reasoningControls: true, promptCaching: true, usageReporting: true, cancellation: true },
  anthropic: { streaming: true, toolCalls: true, parallelTools: true, structuredOutput: false, images: true, reasoningControls: true, promptCaching: true, usageReporting: true, cancellation: true },
  gemini: { streaming: true, toolCalls: true, parallelTools: true, structuredOutput: true, images: true, reasoningControls: true, promptCaching: true, usageReporting: true, cancellation: true },
  openrouter: { streaming: true, toolCalls: true, parallelTools: true, structuredOutput: true, images: true, reasoningControls: false, promptCaching: false, usageReporting: true, cancellation: true },
  'azure-openai': { streaming: true, toolCalls: true, parallelTools: true, structuredOutput: true, images: true, reasoningControls: false, promptCaching: false, usageReporting: true, cancellation: true },
  deepseek: { streaming: true, toolCalls: true, parallelTools: false, structuredOutput: true, images: false, reasoningControls: true, promptCaching: true, usageReporting: true, cancellation: true },
  groq: { streaming: true, toolCalls: true, parallelTools: true, structuredOutput: true, images: false, reasoningControls: false, promptCaching: false, usageReporting: true, cancellation: true },
  together: { streaming: true, toolCalls: true, parallelTools: false, structuredOutput: true, images: false, reasoningControls: false, promptCaching: false, usageReporting: true, cancellation: true },
  fireworks: { streaming: true, toolCalls: true, parallelTools: false, structuredOutput: true, images: false, reasoningControls: false, promptCaching: false, usageReporting: true, cancellation: true },
  mistral: { streaming: true, toolCalls: true, parallelTools: true, structuredOutput: true, images: true, reasoningControls: false, promptCaching: false, usageReporting: true, cancellation: true },
  qwen: { streaming: true, toolCalls: true, parallelTools: true, structuredOutput: true, images: true, reasoningControls: true, promptCaching: false, usageReporting: true, cancellation: true },
  nvidia: { streaming: true, toolCalls: true, parallelTools: false, structuredOutput: false, images: false, reasoningControls: false, promptCaching: false, usageReporting: true, cancellation: true },
  ollama: { streaming: true, toolCalls: true, parallelTools: false, structuredOutput: true, images: true, reasoningControls: false, promptCaching: false, usageReporting: true, cancellation: true },
  lmstudio: { streaming: true, toolCalls: true, parallelTools: false, structuredOutput: false, images: false, reasoningControls: false, promptCaching: false, usageReporting: true, cancellation: true },
  llamacpp: { streaming: true, toolCalls: false, parallelTools: false, structuredOutput: true, images: false, reasoningControls: false, promptCaching: false, usageReporting: true, cancellation: true },
  vllm: { streaming: true, toolCalls: true, parallelTools: true, structuredOutput: true, images: false, reasoningControls: false, promptCaching: false, usageReporting: true, cancellation: true },
};

export class UniversalHttpProvider implements ModelProvider {
  public readonly id: string;
  public readonly profile: ProviderProfile;
  private readonly secrets?: SecretStore;
  private readonly credentialProfiles: CredentialProfile[] = [];
  private readonly defaultCredentialProfileId?: string;
  private readonly resolveProtocolHandler?: (key: string) => ProtocolPluginHandler | undefined;
  private readonly activeControllers = new Map<string, AbortController>();
  private totalSpendUsd = 0;
  private cachedModels?: { atMs: number; models: DiscoveredModelMetadata[]; listingUnsupported?: boolean };

  constructor(
    profile: ProviderProfile,
    secrets?: SecretStore,
    credentialProfiles: CredentialProfile[] = [],
    defaultCredentialProfileId?: string,
    resolveProtocolHandler?: (key: string) => ProtocolPluginHandler | undefined,
  ) {
    this.id = profile.id;
    this.profile = profile;
    this.secrets = secrets;
    this.defaultCredentialProfileId = defaultCredentialProfileId;
    this.resolveProtocolHandler = resolveProtocolHandler;
    this.credentialProfiles = credentialProfiles
      .filter((c) => c.providerId === profile.id)
      .sort((a, b) => a.priority - b.priority);
  }

  private getCustomProtocolHandler(resolvedFormat: ApiFormat): ProtocolPluginHandler | undefined {
    return (
      this.resolveProtocolHandler?.(this.profile.type) ||
      this.resolveProtocolHandler?.(resolvedFormat) ||
      this.resolveProtocolHandler?.(this.id)
    );
  }

  private finalizeUsageAndSpend(
    inTok: number | undefined,
    outTok: number | undefined,
    totalTok: number | undefined,
    request: GenerateRequest,
    text: string,
    credProfile?: CredentialProfile,
  ): GenerateResponse['usage'] {
    const usage: GenerateResponse['usage'] =
      typeof inTok === 'number'
        ? {
            inputTokens: inTok,
            outputTokens: outTok ?? 0,
            totalTokens: totalTok ?? inTok + (outTok ?? 0),
            measurementType: 'measured',
            estimatedCostUsd: this.computeCostUsd(totalTok ?? inTok + (outTok ?? 0)),
          }
        : this.estimateUsage(request, text);
    this.recordSpend(usage.estimatedCostUsd, credProfile);
    return usage;
  }

  public async initialize(): Promise<void> {
    // No-op initialization hook
  }

  public getCapabilities(): ProviderCapabilityFlags {
    const base = DEFAULT_CAPABILITY_PROFILES[this.profile.type] || {};
    const m = this.profile.capabilityMatrix;
    return {
      streaming: m?.streaming ?? (this.profile.streaming && (base.streaming ?? true)),
      toolCalls: m?.toolCalls ?? (this.profile.capabilities.includes('tools') || (base.toolCalls ?? false)),
      parallelTools: m?.parallelTools ?? (this.profile.capabilities.includes('parallel-tools') || (base.parallelTools ?? false)),
      structuredOutput: m?.structuredOutput ?? (this.profile.capabilities.includes('structured-output') || (base.structuredOutput ?? false)),
      images: m?.images ?? (this.profile.capabilities.includes('images') || (base.images ?? false)),
      reasoningControls: m?.reasoningControls ?? (this.profile.capabilities.includes('reasoning') || (base.reasoningControls ?? false)),
      contextLimit: m?.contextLimit ?? this.profile.contextBudget,
      promptCaching: m?.promptCaching ?? (this.profile.capabilities.includes('prompt-caching') || (base.promptCaching ?? false)),
      usageReporting: m?.usageReporting ?? (base.usageReporting ?? true),
      cancellation: m?.cancellation ?? true,
    };
  }

  public getCredentialProfiles(): CredentialProfile[] {
    return [...this.credentialProfiles];
  }

  private isCredentialExpired(c: CredentialProfile): boolean {
    if (!c.expiresAt) return false;
    const ms = Date.parse(c.expiresAt);
    return Number.isFinite(ms) && ms <= Date.now();
  }

  private resolveCredential(requestedProfileId?: string): {
    key?: string;
    profile?: CredentialProfile;
    error?: string;
  } {
    const matchedGlobal =
      this.defaultCredentialProfileId &&
      this.credentialProfiles.some((c) => c.id === this.defaultCredentialProfileId)
        ? this.defaultCredentialProfileId
        : undefined;
    const targetId =
      requestedProfileId || this.profile.activeCredentialProfileId || matchedGlobal;
    if (this.credentialProfiles.length > 0) {
      if (targetId) {
        const chosen = this.credentialProfiles.find((c) => c.id === targetId);
        if (!chosen) return { error: `Credential profile "${targetId}" is not registered for "${this.id}".` };
        if (chosen.revoked || !chosen.enabled) return { profile: chosen, error: `Credential profile "${chosen.id}" is revoked or disabled.` };
        if (this.isCredentialExpired(chosen)) return { profile: chosen, error: `Credential profile "${chosen.id}" has expired.` };
        if (chosen.budgetLimitUsd !== undefined && chosen.spentUsd >= chosen.budgetLimitUsd) {
          if (!chosen.allowFailover) {
            return { profile: chosen, error: `Credential profile "${chosen.id}" reached its budget limit ($${chosen.budgetLimitUsd}).` };
          }
        } else {
          const key = this.secrets?.getSecret(chosen.secretRef) || process.env[chosen.secretRef];
          if (key) return { key, profile: chosen };
          if (!chosen.allowFailover) {
            return { profile: chosen, error: `Missing credential secret "${chosen.secretRef}" for profile "${chosen.id}".` };
          }
        }
      }

      for (const candidate of this.credentialProfiles) {
        if (candidate.revoked || !candidate.enabled) continue;
        if (this.isCredentialExpired(candidate)) continue;
        if (candidate.budgetLimitUsd !== undefined && candidate.spentUsd >= candidate.budgetLimitUsd) continue;
        const key = this.secrets?.getSecret(candidate.secretRef) || process.env[candidate.secretRef];
        if (key) return { key, profile: candidate };
      }
      return { error: `No active, non-revoked, non-expired, within-budget credential profile found for "${this.id}".` };
    }

    if (this.profile.type === 'asemprotic') {
      return {
        key: this.secrets?.getSecret('ASEMPROTIC_API_KEY') || process.env.ASEMPROTIC_API_KEY,
      };
    }
    if (this.profile.apiKeyEnv) {
      return {
        key: this.secrets?.getSecret(this.profile.apiKeyEnv) || process.env[this.profile.apiKeyEnv],
      };
    }
    return {};
  }

  private resolveEffectiveFormat(): {
    valid: boolean;
    format: ApiFormat;
    baseUrl?: string;
    diagnostic: string;
  } {
    if (this.profile.type === 'asemprotic') {
      const asem = resolveAsemproticConfig(process.env, this.profile);
      return {
        valid: asem.valid,
        format: asem.apiFormat,
        baseUrl: asem.baseUrl?.replace(/\/+$/, ''),
        diagnostic: asem.diagnostic,
      };
    }

    if (!this.profile.baseUrl) {
      return {
        valid: false,
        format: this.profile.apiFormat,
        diagnostic: `Provider "${this.id}" has no baseUrl configured.`,
      };
    }

    return {
      valid: true,
      format: this.profile.apiFormat,
      baseUrl: this.profile.baseUrl.replace(/\/+$/, ''),
      diagnostic: `Configured (${this.profile.apiFormat} at ${this.profile.baseUrl})`,
    };
  }

  public async authenticate(credentialProfileId?: string): Promise<{
    authenticated: boolean;
    detail: string;
    profileId?: string;
  }> {
    const resolved = this.resolveEffectiveFormat();
    if (!resolved.valid) {
      return { authenticated: false, detail: resolved.diagnostic };
    }

    const isLocal = ['ollama', 'lmstudio', 'llamacpp', 'vllm'].includes(this.profile.type);
    const cred = this.resolveCredential(credentialProfileId);
    if (cred.error) {
      return { authenticated: false, detail: cred.error, profileId: cred.profile?.id };
    }
    if (!isLocal && !cred.key) {
      return {
        authenticated: false,
        detail: `Missing API key (${this.profile.apiKeyEnv || 'API_KEY'}) for provider "${this.id}".`,
      };
    }

    return {
      authenticated: true,
      profileId: cred.profile?.id,
      detail: isLocal
        ? `Local backend configured at ${resolved.baseUrl}`
        : `Credentials present for ${this.id}${cred.profile ? ` (profile=${cred.profile.id})` : ''}`,
    };
  }

  public async listModels(options: { refresh?: boolean } = {}): Promise<string[]> {
    const meta = await this.listModelMetadata(options);
    return meta.map((m) => m.modelId);
  }

  public async listModelMetadata(
    options: { refresh?: boolean } = {},
  ): Promise<DiscoveredModelMetadata[]> {
    if (
      !options.refresh &&
      this.cachedModels &&
      Date.now() - this.cachedModels.atMs < 15_000
    ) {
      return this.cachedModels.models;
    }

    const resolved = this.resolveEffectiveFormat();
    if (!resolved.valid || !resolved.baseUrl) return [];
    const auth = await this.authenticate();
    if (!auth.authenticated) return [];

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const cred = this.resolveCredential();
    try {
      if (resolved.format === 'ollama') {
        const res = await fetch(`${resolved.baseUrl}/api/tags`, {
          signal: controller.signal,
        });
        if (!res.ok) return [];
        const data = (await res.json()) as {
          models?: Array<{ name: string; details?: { parameter_size?: string } }>;
        };
        const out = (data.models || []).map((m) => ({
          modelId: m.name,
          displayName: m.details?.parameter_size ? `${m.name} (${m.details.parameter_size})` : m.name,
        }));
        this.cachedModels = { atMs: Date.now(), models: out };
        return out;
      }

      if (resolved.format === 'azure-openai') {
        const out = this.profile.defaultModel ? [{ modelId: this.profile.defaultModel }] : [];
        this.cachedModels = { atMs: Date.now(), models: out };
        return out;
      }

      if (resolved.format === 'openai' || resolved.format === 'custom') {
        const headers: Record<string, string> = { ...this.profile.headers };
        if (cred.key) headers.Authorization = `Bearer ${cred.key}`;
        const res = await fetch(`${resolved.baseUrl}/models`, {
          headers,
          signal: controller.signal,
        });
        if (!res.ok) {
          if ((res.status === 404 || res.status === 405 || res.status === 501) && (this.profile.type === 'custom' || this.profile.type === 'asemprotic')) {
            const manual = Array.from(
              new Set([this.profile.defaultModel, ...(this.profile.manualModels || [])].filter((x): x is string => Boolean(x))),
            ).map((modelId) => ({ modelId }));
            this.cachedModels = { atMs: Date.now(), models: manual, listingUnsupported: true };
            return manual;
          }
          return [];
        }
        const data = (await res.json()) as {
          data?: Array<{
            id: string;
            name?: string;
            context_length?: number;
            pricing?: { prompt?: string; completion?: string };
          }>;
        };
        const out: DiscoveredModelMetadata[] = (data.data || []).map((m) => {
          const promptUsd = m.pricing?.prompt ? Number(m.pricing.prompt) * 1_000_000 : undefined;
          const hasPricing = promptUsd !== undefined && Number.isFinite(promptUsd);
          return {
            modelId: m.id,
            displayName: m.name || m.id,
            contextCapacity: typeof m.context_length === 'number' ? m.context_length : undefined,
            costPerMillion: hasPricing ? Number(promptUsd.toFixed(4)) : undefined,
            costMeasurement: hasPricing ? 'discovered' : 'unavailable',
          };
        });
        this.cachedModels = { atMs: Date.now(), models: out };
        return out;
      }

      if (resolved.format === 'anthropic' || resolved.format === 'gemini') {
        const headers: Record<string, string> = { ...this.profile.headers };
        if (cred.key) headers[resolved.format === 'anthropic' ? 'x-api-key' : 'x-goog-api-key'] = cred.key;
        if (resolved.format === 'anthropic') headers['anthropic-version'] = '2023-06-01';
        const url = resolved.format === 'anthropic' ? `${resolved.baseUrl}/v1/models` : `${resolved.baseUrl}/models`;
        const res = await fetch(url, { headers, signal: controller.signal });
        if (!res.ok) return [];
        const data = (await res.json()) as {
          data?: Array<{ id: string; display_name?: string }>;
          models?: Array<{ name: string; displayName?: string; inputTokenLimit?: number }>;
        };
        const out: DiscoveredModelMetadata[] =
          resolved.format === 'anthropic'
            ? (data.data ?? []).map((m) => ({ modelId: m.id, displayName: m.display_name || m.id }))
            : (data.models ?? []).map((m) => ({
                modelId: m.name.replace(/^models\//, ''),
                displayName: m.displayName || m.name.replace(/^models\//, ''),
                contextCapacity: m.inputTokenLimit,
              }));
        this.cachedModels = { atMs: Date.now(), models: out };
        return out;
      }
      return [];
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  public async validateModel(model: string): Promise<boolean> {
    if (!model || !model.trim()) return false;
    const models = await this.listModels({ refresh: true });
    if (models.length === 0) return false;
    return models.includes(model);
  }

  private computeCostUsd(totalTokens: number): number | 'unavailable' {
    if (!this.profile.billable) return 0;
    if (this.profile.costPerMillion === undefined) return 'unavailable';
    return Number(((totalTokens * this.profile.costPerMillion) / 1_000_000).toFixed(6));
  }

  private recordSpend(cost: number | 'unavailable', profile?: CredentialProfile): void {
    if (typeof cost === 'number' && cost > 0) {
      this.totalSpendUsd += cost;
      if (profile) {
        profile.spentUsd = Number((profile.spentUsd + cost).toFixed(6));
      }
    }
  }

  public estimateUsage(
    request: GenerateRequest,
    responseText: string,
  ): GenerateResponse['usage'] {
    const inputText = request.messages.map((m) => m.content).join('\n');
    const inputTokens = estimateTokens(inputText);
    const outputTokens = estimateTokens(responseText);
    const totalTokens = inputTokens + outputTokens;
    return {
      inputTokens,
      outputTokens,
      totalTokens,
      measurementType: 'estimated',
      estimatedCostUsd: this.computeCostUsd(totalTokens),
    };
  }

  public cancel(requestId: string): void {
    const ctrl = this.activeControllers.get(requestId);
    if (ctrl) {
      ctrl.abort();
      this.activeControllers.delete(requestId);
    }
  }

  public async executeToolCalls(
    toolCalls: ToolCallRequest[],
    executor: (call: ToolCallRequest) => Promise<string>,
  ): Promise<Array<{ toolCallId: string; name: string; output: string }>> {
    const results: Array<{ toolCallId: string; name: string; output: string }> = [];
    for (const call of toolCalls) {
      const output = await executor(call);
      results.push({ toolCallId: call.id, name: call.name, output });
    }
    return results;
  }

  public async generate(request: GenerateRequest): Promise<GenerateResponse> {
    request.signal?.throwIfAborted();

    const resolved = this.resolveEffectiveFormat();
    if (!resolved.valid || !resolved.baseUrl) {
      throw new Error(resolved.diagnostic);
    }
    const auth = await this.authenticate(request.credentialProfileId);
    if (!auth.authenticated) {
      throw new Error(auth.detail);
    }
    const cred = this.resolveCredential(request.credentialProfileId);

    if (
      this.profile.budgetLimitUsd !== undefined &&
      this.totalSpendUsd >= this.profile.budgetLimitUsd
    ) {
      throw new Error(
        `Provider "${this.id}" exceeded configured budget limit ($${this.profile.budgetLimitUsd}).`,
      );
    }

    const reqId = request.requestId || `req_${crypto.randomUUID().slice(0, 8)}`;
    const controller = new AbortController();
    this.activeControllers.set(reqId, controller);
    const onAbort = () => controller.abort();
    if (request.signal) {
      if (request.signal.aborted) {
        this.activeControllers.delete(reqId);
        throw new DOMException('Aborted', 'AbortError');
      }
      request.signal.addEventListener('abort', onAbort, { once: true });
    }
    const timer = setTimeout(() => controller.abort(), this.profile.timeoutMs);

    try {
      const model =
        request.model ||
        (this.profile.type === 'asemprotic'
          ? process.env.ASEMPROTIC_MODEL || this.profile.defaultModel
          : this.profile.defaultModel);
      if (!model) {
        throw new Error(`Provider "${this.id}" requires an explicitly configured or discovered model.`);
      }

      const customHandler = this.getCustomProtocolHandler(resolved.format);
      let response: GenerateResponse;
      if (customHandler) {
        response = await customHandler({
          baseUrl: resolved.baseUrl,
          model,
          request,
          signal: controller.signal,
          apiKey: cred.key,
        });
        response.credentialProfileId = cred.profile?.id;
        this.recordSpend(response.usage.estimatedCostUsd, cred.profile);
      } else if (resolved.format === 'anthropic') {
        response = await this.generateAnthropic(
          resolved.baseUrl,
          model,
          request,
          controller.signal,
          cred.key,
          cred.profile,
        );
      } else if (resolved.format === 'gemini') {
        response = await this.generateGemini(
          resolved.baseUrl,
          model,
          request,
          controller.signal,
          cred.key,
          cred.profile,
        );
      } else if (resolved.format === 'ollama') {
        response = await this.generateOllama(
          resolved.baseUrl,
          model,
          request,
          controller.signal,
        );
      } else if (resolved.format === 'azure-openai') {
        const apiVersion = this.profile.apiVersion || '2024-10-21';
        const azureUrl = `${resolved.baseUrl}/openai/deployments/${encodeURIComponent(model)}/chat/completions?api-version=${encodeURIComponent(apiVersion)}`;
        response = await this.generateOpenAI(
          azureUrl,
          model,
          request,
          controller.signal,
          cred.key,
          cred.profile,
          true,
        );
      } else if (resolved.format === 'openai' && this.profile.useResponsesApi) {
        response = await this.generateOpenAIResponses(
          resolved.baseUrl,
          model,
          request,
          controller.signal,
          cred.key,
          cred.profile,
        );
      } else {
        response = await this.generateOpenAI(
          resolved.baseUrl,
          model,
          request,
          controller.signal,
          cred.key,
          cred.profile,
          false,
        );
      }

      return response;
    } finally {
      clearTimeout(timer);
      request.signal?.removeEventListener('abort', onAbort);
      this.activeControllers.delete(reqId);
    }
  }

  private async generateOpenAI(
    baseUrlOrEndpoint: string,
    model: string,
    request: GenerateRequest,
    signal: AbortSignal,
    apiKey?: string,
    credProfile?: CredentialProfile,
    isAzure = false,
  ): Promise<GenerateResponse> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...this.profile.headers,
    };
    if (apiKey) {
      if (isAzure) headers['api-key'] = apiKey;
      else headers.Authorization = `Bearer ${apiKey}`;
    }

    const body: Record<string, unknown> = {
      model,
      messages: openAIHistory(request.messages),
      max_tokens: request.maxTokens ?? this.profile.maxOutputTokens,
      temperature: request.temperature ?? this.profile.temperature,
    };

    if (request.tools && request.tools.length > 0) {
      body.tools = request.tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.inputSchema,
        },
      }));
    }
    if (request.responseFormat) {
      body.response_format = request.responseFormat.type === 'json_schema' && request.responseFormat.schema
        ? { type: 'json_schema', json_schema: { name: 'output', schema: request.responseFormat.schema } }
        : { type: 'json_object' };
    }

    const endpoint = isAzure || baseUrlOrEndpoint.endsWith('/chat/completions')
      ? baseUrlOrEndpoint
      : `${baseUrlOrEndpoint}/chat/completions`;

    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal,
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`HTTP ${res.status} from ${this.id}: ${errText.slice(0, 300)}`);
    }

    const data = (await res.json()) as {
      id?: string;
      choices?: Array<{
        message?: {
          content?: string;
          tool_calls?: Array<{
            id?: string;
            function?: { name: string; arguments: string };
          }>;
        };
        finish_reason?: string;
      }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };

    const choice = data.choices?.[0];
    const text = choice?.message?.content || '';
    const toolCalls: ToolCallRequest[] = (choice?.message?.tool_calls || []).map((tc) => ({
      id: tc.id || `call_${crypto.randomUUID().slice(0, 8)}`,
      name: tc.function?.name || 'unknown',
      arguments: tc.function?.arguments ? JSON.parse(tc.function.arguments) : {},
    }));

    const hasMeasured = typeof data.usage?.prompt_tokens === 'number';
    const totalTok = hasMeasured
      ? (data.usage!.total_tokens ?? data.usage!.prompt_tokens! + (data.usage!.completion_tokens ?? 0))
      : 0;
    const usage: GenerateResponse['usage'] = hasMeasured
      ? {
          inputTokens: data.usage!.prompt_tokens!,
          outputTokens: data.usage!.completion_tokens ?? 0,
          totalTokens: totalTok,
          measurementType: 'measured',
          estimatedCostUsd: this.computeCostUsd(totalTok),
        }
      : this.estimateUsage(request, text);

    this.recordSpend(usage.estimatedCostUsd, credProfile);

    return {
      id: data.id || `gen_${crypto.randomUUID().slice(0, 8)}`,
      providerId: this.id,
      credentialProfileId: credProfile?.id,
      model,
      text,
      toolCalls,
      finishReason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
      usage,
    };
  }

  private buildOpenAIResponsesPayload(
    baseUrl: string,
    model: string,
    request: GenerateRequest,
    apiKey?: string,
  ): { endpoint: string; headers: Record<string, string>; body: Record<string, unknown> } {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...this.profile.headers,
    };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const systemInstr = request.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');

    const inputItems: Array<Record<string, unknown>> = [];
    for (const m of request.messages.filter((msg) => msg.role !== 'system')) {
      if (m.role === 'tool') {
        inputItems.push({
          type: 'function_call_output',
          call_id: m.toolCallId || 'unknown',
          output: m.content,
        });
      } else {
        const content: Array<Record<string, unknown>> = [];
        if (m.content) content.push({ type: 'input_text', text: m.content });
        for (const att of m.attachments || []) {
          const url =
            att.type === 'image_url' && att.url
              ? att.url
              : `data:${att.mimeType || 'image/png'};base64,${att.data || ''}`;
          content.push({ type: 'input_image', image_url: url });
        }
        inputItems.push({
          role: m.role === 'assistant' ? 'assistant' : 'user',
          content: content.length === 1 && m.content ? m.content : content,
        });
      }
    }

    const body: Record<string, unknown> = {
      model,
      input: inputItems,
      max_output_tokens: request.maxTokens ?? this.profile.maxOutputTokens,
      temperature: request.temperature ?? this.profile.temperature,
    };
    if (systemInstr) body.instructions = systemInstr;
    if (request.tools?.length) {
      body.tools = request.tools.map((t) => ({
        type: 'function',
        name: t.name,
        description: t.description,
        parameters: t.inputSchema,
      }));
    }
    if (request.responseFormat) {
      body.text = {
        format:
          request.responseFormat.type === 'json_schema' && request.responseFormat.schema
            ? { type: 'json_schema', name: 'output', schema: request.responseFormat.schema }
            : { type: 'json_object' },
      };
    }

    const endpoint = baseUrl.endsWith('/responses') ? baseUrl : `${baseUrl}/responses`;
    return { endpoint, headers, body };
  }

  private async generateOpenAIResponses(
    baseUrl: string,
    model: string,
    request: GenerateRequest,
    signal: AbortSignal,
    apiKey?: string,
    credProfile?: CredentialProfile,
  ): Promise<GenerateResponse> {
    const { endpoint, headers, body } = this.buildOpenAIResponsesPayload(baseUrl, model, request, apiKey);
    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`HTTP ${res.status} from ${this.id}: ${errText.slice(0, 300)}`);
    }

    const data = (await res.json()) as {
      id?: string;
      output_text?: string;
      output?: Array<{
        type?: string;
        content?: Array<{ type?: string; text?: string }>;
        call_id?: string;
        name?: string;
        arguments?: string;
      }>;
      usage?: { input_tokens?: number; output_tokens?: number; total_tokens?: number };
    };

    const textParts: string[] = [];
    if (typeof data.output_text === 'string' && data.output_text) {
      textParts.push(data.output_text);
    }
    const toolCalls: ToolCallRequest[] = [];
    for (const item of data.output || []) {
      if (item.type === 'message' && Array.isArray(item.content)) {
        for (const c of item.content) {
          if (c.text && !data.output_text) textParts.push(c.text);
        }
      } else if (item.type === 'function_call' && item.name) {
        let parsedArgs: Record<string, unknown> = {};
        try {
          parsedArgs = item.arguments ? JSON.parse(item.arguments) : {};
        } catch {
          parsedArgs = {};
        }
        toolCalls.push({
          id: item.call_id || `call_${crypto.randomUUID().slice(0, 8)}`,
          name: item.name,
          arguments: parsedArgs,
        });
      }
    }

    const text = textParts.join('\n');
    const inTok = data.usage?.input_tokens;
    const outTok = data.usage?.output_tokens ?? 0;
    const totalTok = typeof inTok === 'number' ? (data.usage?.total_tokens ?? inTok + outTok) : 0;
    const usage: GenerateResponse['usage'] =
      typeof inTok === 'number'
        ? {
            inputTokens: inTok,
            outputTokens: outTok,
            totalTokens: totalTok,
            measurementType: 'measured',
            estimatedCostUsd: this.computeCostUsd(totalTok),
          }
        : this.estimateUsage(request, text);

    this.recordSpend(usage.estimatedCostUsd, credProfile);

    return {
      id: data.id || `resp_${crypto.randomUUID().slice(0, 8)}`,
      providerId: this.id,
      credentialProfileId: credProfile?.id,
      model,
      text,
      toolCalls,
      finishReason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
      usage,
    };
  }

  private buildAnthropicPayload(
    baseUrl: string,
    model: string,
    request: GenerateRequest,
    apiKey?: string,
  ): { endpoint: string; headers: Record<string, string>; body: Record<string, unknown> } {
    const systemMsgs = request.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');

    const chatMsgs = request.messages
      .filter((m) => m.role !== 'system')
      .map((m) => {
        if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
          const blocks: Array<Record<string, unknown>> = [];
          if (m.content) blocks.push({ type: 'text', text: m.content });
          for (const tc of m.toolCalls) {
            blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.arguments });
          }
          return { role: 'assistant', content: blocks };
        }
        if (m.role === 'tool') {
          return {
            role: 'user',
            content: [
              {
                type: 'tool_result',
                tool_use_id: m.toolCallId || 'unknown',
                content: m.content,
              },
            ],
          };
        }
        const attBlocks = (m.attachments || []).map((att) =>
          att.type === 'image_base64'
            ? {
                type: 'image',
                source: {
                  type: 'base64',
                  media_type: att.mimeType || 'image/png',
                  data: att.data || '',
                },
              }
            : { type: 'image', source: { type: 'url', url: att.url || '' } },
        );
        if (attBlocks.length > 0) {
          return {
            role: m.role === 'assistant' ? 'assistant' : 'user',
            content: [...(m.content ? [{ type: 'text', text: m.content }] : []), ...attBlocks],
          };
        }
        return {
          role: m.role === 'assistant' ? 'assistant' : 'user',
          content: m.content,
        };
      });

    const body: Record<string, unknown> = {
      model,
      max_tokens: request.maxTokens ?? this.profile.maxOutputTokens,
      messages: chatMsgs,
    };
    if (systemMsgs) body.system = systemMsgs;
    if (request.tools && request.tools.length > 0) {
      body.tools = request.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.inputSchema,
      }));
    }

    const endpoint = baseUrl.endsWith('/v1/messages')
      ? baseUrl
      : `${baseUrl}/v1/messages`;

    return {
      endpoint,
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey || '',
        'anthropic-version': '2023-06-01',
        ...this.profile.headers,
      },
      body,
    };
  }

  private async generateAnthropic(
    baseUrl: string,
    model: string,
    request: GenerateRequest,
    signal: AbortSignal,
    apiKey?: string,
    credProfile?: CredentialProfile,
  ): Promise<GenerateResponse> {
    const { endpoint, headers, body } = this.buildAnthropicPayload(baseUrl, model, request, apiKey);

    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal,
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`HTTP ${res.status} from ${this.id}: ${errText.slice(0, 300)}`);
    }

    const data = (await res.json()) as {
      id?: string;
      content?: Array<{
        type: string;
        text?: string;
        id?: string;
        name?: string;
        input?: Record<string, unknown>;
      }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };

    const textParts: string[] = [];
    const toolCalls: ToolCallRequest[] = [];
    for (const block of data.content || []) {
      if (block.type === 'text' && block.text) textParts.push(block.text);
      if (block.type === 'tool_use' && block.name) {
        toolCalls.push({
          id: block.id || `toolu_${crypto.randomUUID().slice(0, 8)}`,
          name: block.name,
          arguments: block.input || {},
        });
      }
    }

    const text = textParts.join('\n');
    const inTok = data.usage?.input_tokens;
    const outTok = data.usage?.output_tokens ?? 0;
    const totalTok = typeof inTok === 'number' ? inTok + outTok : 0;

    const usage: GenerateResponse['usage'] =
      typeof inTok === 'number'
        ? {
            inputTokens: inTok,
            outputTokens: outTok,
            totalTokens: totalTok,
            measurementType: 'measured',
            estimatedCostUsd: this.computeCostUsd(totalTok),
          }
        : this.estimateUsage(request, text);

    this.recordSpend(usage.estimatedCostUsd, credProfile);

    return {
      id: data.id || `msg_${crypto.randomUUID().slice(0, 8)}`,
      providerId: this.id,
      credentialProfileId: credProfile?.id,
      model,
      text,
      toolCalls,
      finishReason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
      usage,
    };
  }

  private buildGeminiPayload(
    baseUrl: string,
    model: string,
    request: GenerateRequest,
    stream: boolean,
    apiKey?: string,
  ): { endpoint: string; headers: Record<string, string>; body: Record<string, unknown> } {
    const systemText = request.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');

    const contents = request.messages
      .filter((m) => m.role !== 'system')
      .map((m) => {
        if (m.role === 'tool') {
          return {
            role: 'user',
            parts: [
              {
                functionResponse: {
                  name: m.name || 'tool',
                  response: { content: m.content },
                },
              },
            ],
          };
        }
        const parts: Array<Record<string, unknown>> = [];
        if (m.content) parts.push({ text: m.content });
        for (const att of m.attachments || []) {
          if (att.type === 'image_base64' && att.data) {
            parts.push({
              inlineData: { mimeType: att.mimeType || 'image/png', data: att.data },
            });
          } else if (att.url) {
            parts.push({
              fileData: { mimeType: att.mimeType || 'image/png', fileUri: att.url },
            });
          }
        }
        return {
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: parts.length > 0 ? parts : [{ text: m.content }],
        };
      });

    const body: Record<string, unknown> = { contents };
    if (systemText) {
      body.systemInstruction = { parts: [{ text: systemText }] };
    }
    if (request.tools && request.tools.length > 0) {
      body.tools = [
        {
          functionDeclarations: request.tools.map((t) => ({
            name: t.name,
            description: t.description,
            parameters: t.inputSchema,
          })),
        },
      ];
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...this.profile.headers,
    };
    if (apiKey) {
      headers['x-goog-api-key'] = apiKey;
    }

    // Pass credentials via header rather than URL query strings to prevent log/proxy leakage.
    const endpoint = stream
      ? `${baseUrl}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`
      : `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`;

    return { endpoint, headers, body };
  }

  private async generateGemini(
    baseUrl: string,
    model: string,
    request: GenerateRequest,
    signal: AbortSignal,
    apiKey?: string,
    credProfile?: CredentialProfile,
  ): Promise<GenerateResponse> {
    const { endpoint, headers, body } = this.buildGeminiPayload(baseUrl, model, request, false, apiKey);
    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal,
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`HTTP ${res.status} from ${this.id}: ${errText.slice(0, 300)}`);
    }

    const data = (await res.json()) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{
            text?: string;
            functionCall?: { name: string; args: Record<string, unknown> };
          }>;
        };
      }>;
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
        totalTokenCount?: number;
      };
    };

    const parts = data.candidates?.[0]?.content?.parts || [];
    const text = parts
      .map((p) => p.text)
      .filter(Boolean)
      .join('\n');
    const toolCalls: ToolCallRequest[] = parts
      .filter((p) => p.functionCall)
      .map((p) => ({
        id: `call_${crypto.randomUUID().slice(0, 8)}`,
        name: p.functionCall!.name,
        arguments: p.functionCall!.args || {},
      }));

    const hasMeasured = typeof data.usageMetadata?.promptTokenCount === 'number';
    const totalTok = hasMeasured
      ? (data.usageMetadata!.totalTokenCount ??
          data.usageMetadata!.promptTokenCount! + (data.usageMetadata!.candidatesTokenCount ?? 0))
      : 0;
    const usage: GenerateResponse['usage'] = hasMeasured
      ? {
          inputTokens: data.usageMetadata!.promptTokenCount!,
          outputTokens: data.usageMetadata!.candidatesTokenCount ?? 0,
          totalTokens: totalTok,
          measurementType: 'measured',
          estimatedCostUsd: this.computeCostUsd(totalTok),
        }
      : this.estimateUsage(request, text);

    this.recordSpend(usage.estimatedCostUsd, credProfile);

    return {
      id: `gem_${crypto.randomUUID().slice(0, 8)}`,
      providerId: this.id,
      credentialProfileId: credProfile?.id,
      model,
      text,
      toolCalls,
      finishReason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
      usage,
    };
  }

  private async generateOllama(
    baseUrl: string,
    model: string,
    request: GenerateRequest,
    signal: AbortSignal,
  ): Promise<GenerateResponse> {
    const res = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: false,
        messages: request.messages.map((m) => {
          const images = (m.attachments || [])
            .filter((a) => a.type === 'image_base64' && a.data)
            .map((a) => a.data!);
          return {
            role: m.role === 'tool' ? 'user' : m.role,
            content: m.content,
            ...(images.length > 0 ? { images } : {}),
          };
        }),
      }),
      signal,
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Ollama error (${res.status}): ${errText.slice(0, 200)}`);
    }

    const data = (await res.json()) as {
      message?: {
        content?: string;
        tool_calls?: Array<{
          function?: { name: string; arguments: Record<string, unknown> };
        }>;
      };
      prompt_eval_count?: number;
      eval_count?: number;
    };

    const text = data.message?.content || '';
    const toolCalls: ToolCallRequest[] = (data.message?.tool_calls || []).map((tc) => ({
      id: `ollama_${crypto.randomUUID().slice(0, 8)}`,
      name: tc.function?.name || 'unknown',
      arguments: tc.function?.arguments || {},
    }));

    const supportsNativeTools = !/(?:tinyllama|phi2|gemma:2b)/i.test(model);
    const reducedCapabilityWarning =
      request.tools && request.tools.length > 0 && !supportsNativeTools
        ? `Local model "${model}" has limited or unreliable native tool-calling support. Operating in reduced-capability prompt mode.`
        : undefined;

    return {
      id: `ollama_${crypto.randomUUID().slice(0, 8)}`,
      providerId: this.id,
      model,
      text,
      toolCalls,
      finishReason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
      usage: {
        inputTokens: data.prompt_eval_count ?? estimateTokens(text),
        outputTokens: data.eval_count ?? estimateTokens(text),
        totalTokens: (data.prompt_eval_count ?? 0) + (data.eval_count ?? 0),
        measurementType: typeof data.eval_count === 'number' ? 'measured' : 'estimated',
        estimatedCostUsd: 0,
      },
      reducedCapabilityWarning,
    };
  }

  public async stream(
    request: GenerateRequest,
    onChunk: (delta: { text?: string; toolCall?: ToolCallRequest }) => void,
  ): Promise<GenerateResponse> {
    request.signal?.throwIfAborted();
    const resolved = this.resolveEffectiveFormat();
    const customHandler = resolved.valid ? this.getCustomProtocolHandler(resolved.format) : undefined;
    const supportsNativeSse =
      Boolean(customHandler) ||
      resolved.format === 'openai' ||
      resolved.format === 'anthropic' ||
      resolved.format === 'gemini';

    if (resolved.valid && resolved.baseUrl && this.profile.streaming && supportsNativeSse) {
      const auth = await this.authenticate(request.credentialProfileId);
      if (!auth.authenticated) throw new Error(auth.detail);
      const cred = this.resolveCredential(request.credentialProfileId);
      const model =
        request.model ??
        (this.profile.type === 'asemprotic'
          ? process.env.ASEMPROTIC_MODEL || this.profile.defaultModel
          : this.profile.defaultModel);
      if (!model) throw new Error('Streaming requires a configured or discovered model.');
      if (this.profile.budgetLimitUsd !== undefined && this.totalSpendUsd >= this.profile.budgetLimitUsd) {
        throw new Error('Provider budget exhausted.');
      }

      const controller = new AbortController();
      const requestId = request.requestId ?? crypto.randomUUID();
      this.activeControllers.set(requestId, controller);
      const abort = () => controller.abort();
      if (request.signal?.aborted) {
        this.activeControllers.delete(requestId);
        throw new DOMException('Aborted', 'AbortError');
      }
      request.signal?.addEventListener('abort', abort, { once: true });
      const timer = setTimeout(abort, this.profile.timeoutMs);

      try {
        if (customHandler) {
          const res = await customHandler({
            baseUrl: resolved.baseUrl,
            model,
            request,
            signal: controller.signal,
            apiKey: cred.key,
            onChunk,
          });
          res.credentialProfileId = cred.profile?.id;
          this.recordSpend(res.usage.estimatedCostUsd, cred.profile);
          return res;
        }

        if (resolved.format === 'anthropic') {
          const { endpoint, headers, body } = this.buildAnthropicPayload(resolved.baseUrl, model, request, cred.key);
          const streamed = await streamAnthropic({
            endpoint,
            headers,
            body,
            providerId: this.id,
            model,
            signal: controller.signal,
            onChunk,
          });
          const usage = this.finalizeUsageAndSpend(
            streamed.inputTokens,
            streamed.outputTokens,
            undefined,
            request,
            streamed.text,
            cred.profile,
          );
          return {
            id: streamed.id,
            providerId: this.id,
            credentialProfileId: cred.profile?.id,
            model,
            text: streamed.text,
            toolCalls: streamed.toolCalls,
            finishReason: streamed.toolCalls.length > 0 ? 'tool_calls' : 'stop',
            usage,
          };
        }

        if (resolved.format === 'gemini') {
          const { endpoint, headers, body } = this.buildGeminiPayload(resolved.baseUrl, model, request, true, cred.key);
          const streamed = await streamGemini({
            endpoint,
            headers,
            body,
            providerId: this.id,
            model,
            signal: controller.signal,
            onChunk,
          });
          const usage = this.finalizeUsageAndSpend(
            streamed.inputTokens,
            streamed.outputTokens,
            undefined,
            request,
            streamed.text,
            cred.profile,
          );
          return {
            id: streamed.id,
            providerId: this.id,
            credentialProfileId: cred.profile?.id,
            model,
            text: streamed.text,
            toolCalls: streamed.toolCalls,
            finishReason: streamed.toolCalls.length > 0 ? 'tool_calls' : 'stop',
            usage,
          };
        }

        if (this.profile.useResponsesApi) {
          const { endpoint, headers, body } = this.buildOpenAIResponsesPayload(
            resolved.baseUrl,
            model,
            request,
            cred.key,
          );
          const streamed = await streamOpenAIResponses({
            endpoint,
            headers,
            body,
            providerId: this.id,
            model,
            signal: controller.signal,
            onChunk,
          });
          const usage = this.finalizeUsageAndSpend(
            streamed.inputTokens,
            streamed.outputTokens,
            streamed.totalTokens,
            request,
            streamed.text,
            cred.profile,
          );
          return {
            id: streamed.id,
            providerId: this.id,
            credentialProfileId: cred.profile?.id,
            model,
            text: streamed.text,
            toolCalls: streamed.toolCalls,
            finishReason: streamed.toolCalls.length > 0 ? 'tool_calls' : 'stop',
            usage,
          };
        }

        const res = await streamOpenAI({
          url: resolved.baseUrl.endsWith('/chat/completions')
            ? resolved.baseUrl
            : `${resolved.baseUrl}/chat/completions`,
          headers: {
            ...this.profile.headers,
            'Content-Type': 'application/json',
            ...(cred.key ? { Authorization: `Bearer ${cred.key}` } : {}),
          },
          providerId: this.id,
          model,
          request,
          signal: controller.signal,
          maxTokens: this.profile.maxOutputTokens,
          temperature: this.profile.temperature,
          onChunk,
        });
        res.credentialProfileId = cred.profile?.id;
        if (typeof res.usage.totalTokens === 'number') {
          res.usage.estimatedCostUsd = this.computeCostUsd(res.usage.totalTokens);
          this.recordSpend(res.usage.estimatedCostUsd, cred.profile);
        }
        return res;
      } finally {
        clearTimeout(timer);
        request.signal?.removeEventListener('abort', abort);
        this.activeControllers.delete(requestId);
      }
    }
    const response = await this.generate({ ...request, stream: false });
    if (response.text) {
      onChunk({ text: response.text });
    }
    for (const tc of response.toolCalls) {
      onChunk({ toolCall: tc });
    }
    return response;
  }

  public async healthCheck(): Promise<ProviderHealthStatus> {
    const start = Date.now();
    const resolved = this.resolveEffectiveFormat();
    const auth = await this.authenticate();
    const caps = this.getCapabilities();

    if (!resolved.valid || !auth.authenticated) {
      return {
        providerId: this.id,
        healthy: false,
        authenticated: auth.authenticated,
        availableModels: [],
        supportsTools: caps.toolCalls,
        supportsStreaming: caps.streaming,
        capabilities: caps,
        activeCredentialProfileId: auth.profileId,
        diagnostic: !resolved.valid ? resolved.diagnostic : auth.detail,
      };
    }

    const isLocal = ['ollama', 'lmstudio', 'llamacpp', 'vllm'].includes(this.profile.type);
    const models = await this.listModels({ refresh: true });
    const healthy = models.length > 0;
    return {
      providerId: this.id,
      healthy,
      authenticated: isLocal ? healthy : true,
      availableModels: models,
      supportsTools: caps.toolCalls,
      supportsStreaming: caps.streaming,
      capabilities: caps,
      activeCredentialProfileId: auth.profileId,
      latencyMs: Date.now() - start,
      diagnostic: isLocal
        ? healthy
          ? `Local server online (${models.length} models: ${models.slice(0, 3).join(', ')})`
          : `Local server at ${resolved.baseUrl} is unreachable or has no loaded models.`
        : healthy
          ? `${this.profile.name}: model catalog reachable (${models.length} model(s)); capabilities verified per profile.`
          : `${this.profile.name}: model catalog unavailable; credentials or endpoint could not be verified.`,
    };
  }
}

export class ProviderGateway {
  private readonly providers = new Map<string, ModelProvider>();
  private readonly managedProviderIds = new Set<string>();
  private readonly secrets?: SecretStore;
  private credentialProfiles: CredentialProfile[] = [];
  private activeCredentialProfileId?: string;
  private readonly protocolHandlers = new Map<string, ProtocolPluginHandler>();
  public readonly router: ModelRouter = new ModelRouter();
  public readonly registry: ModelRegistry;

  constructor(
    profiles: Record<string, ProviderProfile>,
    secrets?: SecretStore,
    credentialProfiles: Record<string, CredentialProfile> = {},
    activeCredentialProfileId?: string,
  ) {
    this.secrets = secrets;
    this.syncProfiles(profiles, credentialProfiles, activeCredentialProfileId);
    this.registry = new ModelRegistry(() => this.listProviders());
  }

  public syncProfiles(
    profiles: Record<string, ProviderProfile>,
    credentialProfiles: Record<string, CredentialProfile> = {},
    activeCredentialProfileId?: string,
  ): void {
    this.credentialProfiles = Object.values(credentialProfiles);
    this.activeCredentialProfileId = activeCredentialProfileId;
    for (const id of Array.from(this.managedProviderIds)) {
      if (!profiles[id]) {
        this.providers.delete(id);
        this.managedProviderIds.delete(id);
      }
    }
    for (const profile of Object.values(profiles)) {
      const existing = this.providers.get(profile.id);
      // Preserve caller-injected mock providers unless previously created as managed HTTP providers.
      if (existing && !this.managedProviderIds.has(profile.id)) continue;
      this.providers.set(
        profile.id,
        new UniversalHttpProvider(
          profile,
          this.secrets,
          this.credentialProfiles.filter((c) => c.providerId === profile.id),
          this.activeCredentialProfileId,
          (key) => this.protocolHandlers.get(key),
        ),
      );
      this.managedProviderIds.add(profile.id);
    }
  }

  public registerProtocolHandler(protocolKey: string, handler: ProtocolPluginHandler): void {
    this.protocolHandlers.set(protocolKey, handler);
  }

  public getProtocolHandler(protocolKey: string): ProtocolPluginHandler | undefined {
    return this.protocolHandlers.get(protocolKey);
  }

  public recordRequestOutcome(outcome: {
    providerId: string;
    model: string;
    strategy?: RoutingRequest['strategy'];
    taskType?: string;
    success: boolean;
    verified?: boolean;
    verificationSource?: string;
    latencyMs: number;
    statusCode?: number;
    retryAfterMs?: number;
    error?: string;
  }): void {
    this.router.recordOutcome(outcome);
  }

  public getRouteHistory(limit = 50): RouteOutcomeRecord[] {
    return this.router.getRouteHistory(limit);
  }

  public getCandidateHealth(): CandidateHealthStats[] {
    return this.router.getCandidateHealth();
  }

  public getRoutingStats(): CandidateHealthStats[] {
    return this.router.getRoutingStats();
  }

  public resetRoutingLearning(): void {
    this.router.resetLearning();
  }

  public registerProvider(provider: ModelProvider): void {
    this.providers.set(provider.id, provider);
  }

  public removeProvider(id: string): boolean {
    return this.providers.delete(id);
  }

  public getProvider(id: string): ModelProvider | undefined {
    return this.providers.get(id);
  }

  public listProviders(): ModelProvider[] {
    return Array.from(this.providers.values());
  }

  public async checkAllHealth(): Promise<ProviderHealthStatus[]> {
    const results: ProviderHealthStatus[] = [];
    for (const provider of this.providers.values()) {
      results.push(await provider.healthCheck());
    }
    return results;
  }

  private async buildRoutingCandidates(
    priorityOrder: string[],
    request: RoutingRequest & {
      allowBillableFallback?: boolean;
      task?: 'chat' | 'coding' | 'planning' | 'review' | 'fast';
    },
  ): Promise<{
    candidates: ModelCandidate[];
    healthById: Map<string, ProviderHealthStatus>;
  }> {
    const candidates: ModelCandidate[] = [];
    const healthById = new Map<string, ProviderHealthStatus>();
    const localTypes = new Set(['ollama', 'lmstudio', 'llamacpp', 'vllm']);

    for (const provider of this.providers.values()) {
      const profile = provider.profile;
      const local = localTypes.has(profile.type);
      if (
        !profile.enabled ||
        (request.local !== undefined && request.local !== local) ||
        (request.providerId && provider.id !== request.providerId) ||
        request.excludeProviders?.includes(provider.id)
      ) {
        continue;
      }

      const authorized =
        !profile.billable ||
        request.providerId === provider.id ||
        request.allowBillableFallback === true;

      const health = await provider.healthCheck();
      healthById.set(provider.id, health);

      const taskType = request.taskType ?? request.task;
      const taskModel =
        taskType === 'coding'
          ? profile.codingModel
          : taskType === 'planning'
            ? profile.planningModel
            : taskType === 'review'
              ? profile.reviewModel
              : taskType === 'fast'
                ? profile.fastModel
                : undefined;

      const preferred = request.model ?? taskModel ?? profile.defaultModel;
      const models = preferred
        ? health.availableModels.filter((m) => m === preferred)
        : health.availableModels;

      const capsList = [...profile.capabilities];
      if (health.capabilities.streaming && !capsList.includes('streaming')) capsList.push('streaming');
      if (health.capabilities.toolCalls && !capsList.includes('tools')) capsList.push('tools');
      if (health.capabilities.parallelTools && !capsList.includes('parallel-tools')) capsList.push('parallel-tools');
      if (health.capabilities.structuredOutput && !capsList.includes('structured-output')) capsList.push('structured-output');
      if (health.capabilities.images && !capsList.includes('images')) capsList.push('images');
      if (health.capabilities.reasoningControls && !capsList.includes('reasoning')) capsList.push('reasoning');

      const providerCreds = this.credentialProfiles.filter((c) => c.providerId === provider.id);
      const activeCred = health.activeCredentialProfileId
        ? providerCreds.find((c) => c.id === health.activeCredentialProfileId)
        : providerCreds[0];
      const credExpired = Boolean(
        activeCred?.expiresAt &&
          Number.isFinite(Date.parse(activeCred.expiresAt)) &&
          Date.parse(activeCred.expiresAt) <= Date.now(),
      );
      const credRevoked = Boolean(
        providerCreds.length > 0 &&
          providerCreds.every((c) => c.revoked || !c.enabled),
      ) || Boolean(activeCred?.revoked);
      const credBudgetExhausted = Boolean(
        providerCreds.length > 0 &&
          providerCreds.every(
            (c) => c.budgetLimitUsd !== undefined && c.spentUsd >= c.budgetLimitUsd,
          ),
      );

      for (const model of models) {
        candidates.push({
          providerId: provider.id,
          model,
          credentialProfileId: health.activeCredentialProfileId,
          enabled: profile.enabled,
          healthy: health.healthy,
          authenticated: health.authenticated,
          authorized,
          revoked: credRevoked,
          expired: credExpired,
          budgetExhausted: credBudgetExhausted,
          dataSharingAllowed: profile.dataSharingAllowed ?? true,
          allowedDataClassifications: local
            ? ['public', 'internal', 'confidential', 'restricted']
            : (profile.allowedDataClassifications ?? ['public', 'internal', 'confidential']),
          enforcesExecutionRestrictions: true,
          local,
          priority: priorityOrder.includes(provider.id)
            ? priorityOrder.indexOf(provider.id)
            : priorityOrder.length,
          capabilities: capsList,
          taskTypes: taskModel === model && taskType ? [taskType] : [],
          contextTokens: health.capabilities.contextLimit ?? profile.contextBudget,
          costPerMillion: profile.costPerMillion,
          costMeasurement: profile.costPerMillion !== undefined ? 'configured' : 'unavailable',
          latencyMs: health.latencyMs,
          latencyMeasurement: health.latencyMs !== undefined ? 'probe' : 'unavailable',
          healthScore: health.healthy ? 100 : 0,
        });
      }
    }

    return { candidates, healthById };
  }

  public async routeModel(
    priorityOrder: string[],
    request: RoutingRequest & {
      allowBillableFallback?: boolean;
      task?: 'chat' | 'coding' | 'planning' | 'review' | 'fast';
    } = {},
  ): Promise<{ provider: ModelProvider; health: ProviderHealthStatus; model: string } | undefined> {
    const { candidates, healthById } = await this.buildRoutingCandidates(priorityOrder, request);
    const selected = this.router.select(candidates, request).selected;
    if (!selected) return undefined;
    return {
      provider: this.providers.get(selected.providerId)!,
      health: healthById.get(selected.providerId)!,
      model: selected.model,
    };
  }

  public async explainRoute(
    priorityOrder: string[],
    request: RoutingRequest & {
      allowBillableFallback?: boolean;
      task?: 'chat' | 'coding' | 'planning' | 'review' | 'fast';
    } = {},
  ): Promise<RoutingExplanation> {
    const { candidates } = await this.buildRoutingCandidates(priorityOrder, request);
    return this.router.explain(candidates, request);
  }

  public async findHealthyCustomProvider(priorityOrder: string[]) {
    return this.routeModel(priorityOrder, { local: false });
  }

  public async findHealthyLocalProvider() {
    return this.routeModel([], { local: true });
  }
}
