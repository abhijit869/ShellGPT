import type { ModelProvider, ProviderHealthStatus } from './index.ts';

export interface DiscoveredModelMetadata {
  modelId: string;
  displayName?: string;
  contextCapacity?: number;
  supportsToolCalling?: boolean;
  supportsStreaming?: boolean;
  supportsStructuredOutput?: boolean;
  supportsImages?: boolean;
  costPerMillion?: number;
  costMeasurement?: 'configured' | 'discovered' | 'unavailable';
}

export interface ModelCatalogEntry {
  providerId: string;
  modelId: string;
  displayName: string;
  credentialProfileId?: string;
  contextCapacity?: number;
  supportsToolCalling: boolean;
  supportsStreaming: boolean;
  supportsStructuredOutput: boolean;
  supportsImages: boolean;
  supportsUsageReporting: boolean;
  costPerMillion?: number;
  costMeasurement: 'configured' | 'discovered' | 'unavailable';
  verificationStatus: 'discovered' | 'manual_configured' | 'verified' | 'unreachable';
  lastRefreshedAt: string;
}

/**
 * Live Model Registry combining provider endpoint discovery (`/models`, `/api/tags`)
 * with validated manual model definitions without inventing default model IDs.
 */
export class ModelRegistry {
  private readonly getProviders: () => ModelProvider[];
  private readonly entries = new Map<string, ModelCatalogEntry>();
  private lastRefreshedAtMs = 0;
  private readonly ttlMs: number;

  constructor(getProviders: () => ModelProvider[], ttlMs = 30_000) {
    this.getProviders = getProviders;
    this.ttlMs = ttlMs;
  }

  private entryKey(providerId: string, modelId: string): string {
    return `${providerId}/${modelId}`;
  }

  public async refresh(
    options: { providerIds?: string[]; force?: boolean } = {},
  ): Promise<ModelCatalogEntry[]> {
    if (
      !options.force &&
      !options.providerIds?.length &&
      this.entries.size > 0 &&
      Date.now() - this.lastRefreshedAtMs < this.ttlMs
    ) {
      return this.getCachedModels();
    }

    const nowIso = new Date().toISOString();
    const providers = this.getProviders().filter(
      (p) =>
        p.profile.enabled &&
        (!options.providerIds?.length || options.providerIds.includes(p.id)),
    );

    if (!options.providerIds?.length) {
      this.entries.clear();
    } else {
      for (const pid of options.providerIds) {
        for (const key of Array.from(this.entries.keys())) {
          if (key.startsWith(`${pid}/`)) this.entries.delete(key);
        }
      }
    }

    for (const provider of providers) {
      const caps = provider.getCapabilities();
      const health: ProviderHealthStatus = await provider.healthCheck();
      const discoveredMeta: DiscoveredModelMetadata[] = provider.listModelMetadata
        ? await provider.listModelMetadata()
        : health.availableModels.map((m): DiscoveredModelMetadata => ({ modelId: m }));

      const seenModels = new Set<string>();
      for (const meta of discoveredMeta) {
        seenModels.add(meta.modelId);
        const key = this.entryKey(provider.id, meta.modelId);
        const cost = meta.costPerMillion ?? provider.profile.costPerMillion;
        const costMeasurement: ModelCatalogEntry['costMeasurement'] =
          meta.costMeasurement && meta.costMeasurement !== 'unavailable'
            ? meta.costMeasurement
            : provider.profile.costPerMillion !== undefined
              ? 'configured'
              : 'unavailable';
        this.entries.set(key, {
          providerId: provider.id,
          modelId: meta.modelId,
          displayName: meta.displayName || meta.modelId,
          credentialProfileId: health.activeCredentialProfileId,
          contextCapacity: meta.contextCapacity ?? caps.contextLimit ?? provider.profile.contextBudget,
          supportsToolCalling: meta.supportsToolCalling ?? caps.toolCalls,
          supportsStreaming: meta.supportsStreaming ?? caps.streaming,
          supportsStructuredOutput: meta.supportsStructuredOutput ?? caps.structuredOutput,
          supportsImages: meta.supportsImages ?? caps.images,
          supportsUsageReporting: caps.usageReporting,
          costPerMillion: cost,
          costMeasurement,
          verificationStatus: health.healthy ? 'discovered' : 'unreachable',
          lastRefreshedAt: nowIso,
        });
      }

      const configuredModels = Array.from(
        new Set(
          [
            provider.profile.defaultModel,
            provider.profile.fastModel,
            provider.profile.planningModel,
            provider.profile.codingModel,
            provider.profile.reviewModel,
            ...(provider.profile.manualModels || []),
          ].filter((m): m is string => Boolean(m && m.trim())),
        ),
      );

      for (const manualId of configuredModels) {
        if (seenModels.has(manualId)) continue;
        const key = this.entryKey(provider.id, manualId);
        this.entries.set(key, {
          providerId: provider.id,
          modelId: manualId,
          displayName: manualId,
          credentialProfileId: health.activeCredentialProfileId,
          contextCapacity: caps.contextLimit ?? provider.profile.contextBudget,
          supportsToolCalling: caps.toolCalls,
          supportsStreaming: caps.streaming,
          supportsStructuredOutput: caps.structuredOutput,
          supportsImages: caps.images,
          supportsUsageReporting: caps.usageReporting,
          costPerMillion: provider.profile.costPerMillion,
          costMeasurement:
            provider.profile.costPerMillion !== undefined ? 'configured' : 'unavailable',
          verificationStatus: health.healthy ? 'manual_configured' : 'unreachable',
          lastRefreshedAt: nowIso,
        });
      }
    }

    this.lastRefreshedAtMs = Date.now();
    return this.getCachedModels();
  }

  public getCachedModels(providerId?: string): ModelCatalogEntry[] {
    const all = Array.from(this.entries.values());
    return providerId ? all.filter((e) => e.providerId === providerId) : all;
  }

  public async listModels(options: { providerId?: string; refresh?: boolean } = {}): Promise<ModelCatalogEntry[]> {
    await this.refresh({
      providerIds: options.providerId ? [options.providerId] : undefined,
      force: options.refresh,
    });
    return this.getCachedModels(options.providerId);
  }

  public search(query: string): ModelCatalogEntry[] {
    const q = query.trim().toLowerCase();
    if (!q) return this.getCachedModels();
    return this.getCachedModels().filter(
      (e) =>
        e.providerId.toLowerCase().includes(q) ||
        e.modelId.toLowerCase().includes(q) ||
        e.displayName.toLowerCase().includes(q),
    );
  }

  public getInfo(identifier: string): ModelCatalogEntry | undefined {
    const trimmed = identifier.trim();
    if (!trimmed) return undefined;
    if (this.entries.has(trimmed)) return this.entries.get(trimmed);
    return this.getCachedModels().find(
      (e) => e.modelId === trimmed || `${e.providerId}/${e.modelId}` === trimmed,
    );
  }

  public async testModel(
    providerId: string,
    modelId?: string,
  ): Promise<{ ok: boolean; entry?: ModelCatalogEntry; diagnostic: string }> {
    const provider = this.getProviders().find((p) => p.id === providerId);
    if (!provider) {
      return { ok: false, diagnostic: `Provider "${providerId}" not found.` };
    }
    const targetModel = modelId || provider.profile.defaultModel;
    if (!targetModel) {
      return {
        ok: false,
        diagnostic: `No model specified and no defaultModel configured for "${providerId}".`,
      };
    }

    await this.refresh({ providerIds: [providerId], force: true });
    const valid = await provider.validateModel(targetModel);
    const key = this.entryKey(providerId, targetModel);
    const existing = this.entries.get(key);
    if (existing) {
      existing.verificationStatus = valid ? 'verified' : 'unreachable';
      existing.lastRefreshedAt = new Date().toISOString();
    }
    return {
      ok: valid,
      entry: existing,
      diagnostic: valid
        ? `Verified model "${providerId}/${targetModel}" against provider catalog.`
        : `Model "${providerId}/${targetModel}" could not be verified (endpoint unreachable, unauthenticated, or model absent).`,
    };
  }
}
