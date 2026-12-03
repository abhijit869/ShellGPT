import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { z } from 'zod';
import YAML from 'yaml';
import writeFileAtomic from 'write-file-atomic';
import { ClaudeConfigCompatibilityEngine, CompatibilityModeSchema } from '../../claude-compat/src/index.ts';
import {
  RoutingStrategySchema,
  RoutingTaskTypeSchema,
  DataClassificationSchema,
} from '../../router/src/index.ts';
import {
  ConfigThemeNameSchema,
  LayoutModeSchema,
} from '../../ui-theme/src/index.ts';

export const ExecutionModeSchema = z.enum(['ask', 'plan', 'edit', 'agent', 'review', 'auto']);
export type ExecutionMode = z.infer<typeof ExecutionModeSchema>;

export const PermissionModeSchema = z.enum([
  'read-only',
  'ask',
  'workspace-write',
  'trusted-automation',
  'sandbox',
]);
export type PermissionMode = z.infer<typeof PermissionModeSchema>;

export const ApiFormatSchema = z.enum([
  'openai',
  'anthropic',
  'gemini',
  'ollama',
  'azure-openai',
  'custom',
  'unknown',
]);
export type ApiFormat = z.infer<typeof ApiFormatSchema>;

export const ProviderTypeSchema = z.enum([
  'asemprotic',
  'openai',
  'openai-compatible',
  'anthropic',
  'anthropic-compatible',
  'gemini',
  'openrouter',
  'azure-openai',
  'deepseek',
  'groq',
  'together',
  'fireworks',
  'mistral',
  'qwen',
  'nvidia',
  'ollama',
  'lmstudio',
  'vllm',
  'llamacpp',
  'custom',
]);
export type ProviderType = z.infer<typeof ProviderTypeSchema>;

export const ProviderCapabilityFlagsSchema = z.object({
  streaming: z.boolean().default(false),
  toolCalls: z.boolean().default(false),
  parallelTools: z.boolean().default(false),
  structuredOutput: z.boolean().default(false),
  images: z.boolean().default(false),
  reasoningControls: z.boolean().default(false),
  contextLimit: z.number().int().positive().optional(),
  promptCaching: z.boolean().default(false),
  usageReporting: z.boolean().default(false),
  cancellation: z.boolean().default(true),
});
export type ProviderCapabilityFlags = z.infer<typeof ProviderCapabilityFlagsSchema>;

export const CredentialProfileSchema = z.object({
  id: z.string().min(1),
  providerId: z.string().min(1),
  label: z.string().min(1),
  secretRef: z.string().min(1),
  enabled: z.boolean().default(true),
  revoked: z.boolean().default(false),
  priority: z.number().int().default(100),
  budgetLimitUsd: z.number().nonnegative().optional(),
  spentUsd: z.number().nonnegative().default(0),
  allowFailover: z.boolean().default(false),
  expiresAt: z.string().optional(),
  rotatedAt: z.string().optional(),
  lastHealthOk: z.boolean().optional(),
  lastHealthCheckAt: z.string().optional(),
  lastError: z.string().optional(),
});
export type CredentialProfile = z.infer<typeof CredentialProfileSchema>;

export const ProviderProfileSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: ProviderTypeSchema,
  enabled: z.boolean().default(true),
  baseUrl: z.string().optional(),
  apiFormat: ApiFormatSchema.default('openai'),
  apiKeyEnv: z.string().optional(),
  activeCredentialProfileId: z.string().optional(),
  apiVersion: z.string().optional(), // e.g. Azure OpenAI api-version
  defaultModel: z.string().optional(),
  fastModel: z.string().optional(),
  planningModel: z.string().optional(),
  codingModel: z.string().optional(),
  reviewModel: z.string().optional(),
  contextBudget: z.number().int().positive().default(128000),
  temperature: z.number().min(0).max(2).default(0.2),
  topP: z.number().min(0).max(1).optional(),
  maxOutputTokens: z.number().int().positive().default(4096),
  timeoutMs: z.number().int().positive().default(120000),
  streaming: z.boolean().default(true),
  budgetLimitUsd: z.number().nonnegative().optional(),
  billable: z.boolean().default(true),
  dataSharingAllowed: z.boolean().default(true),
  allowedDataClassifications: z.array(DataClassificationSchema).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  capabilities: z.array(z.string()).default([]),
  capabilityMatrix: ProviderCapabilityFlagsSchema.optional(),
  costPerMillion: z.number().nonnegative().optional(),
  useResponsesApi: z.boolean().optional(),
  manualModels: z.array(z.string()).optional(),
});
export type ProviderProfile = z.infer<typeof ProviderProfileSchema>;

export const AgentConfigEntrySchema = z.object({
  enabled: z.boolean().default(true),
  primaryCapable: z.boolean().default(true),
  subagentCapable: z.boolean().default(true),
  binaryPath: z.string().optional(),
  defaultModel: z.string().optional(),
  timeoutMs: z.number().int().positive().default(180000),
});

export const ShellGPTConfigSchema = z.object({
  configVersion: z.number().int().default(2),
  compatibility: z
    .object({ mode: CompatibilityModeSchema.default('native') })
    .default({ mode: 'native' }),
  general: z
    .object({
      appName: z.string().default('ShellGPT'),
      executionMode: ExecutionModeSchema.default('auto'),
      defaultWorkspace: z.string().default('.'),
      theme: ConfigThemeNameSchema.default('ultimate-fusion'),
      layout: LayoutModeSchema.default('balanced'),
      asciiLogo: z.boolean().default(true),
      displayMode: z.enum(['compact', 'expanded']).default('expanded'),
      streaming: z.boolean().default(true),
      defaultPermissionMode: PermissionModeSchema.default('ask'),
      outputStyle: z.string().min(1).regex(/^[a-zA-Z0-9._-]+$/).default('standard'),
      vimMode: z.boolean().default(false),
      networkPolicy: z.enum(['allow', 'deny', 'allowlist']).default('allow'),
      allowedNetworkHosts: z.array(z.string()).default(['127.0.0.1', 'localhost']),
    })
    .default({
      appName: 'ShellGPT',
      executionMode: 'auto',
      defaultWorkspace: '.',
      theme: 'ultimate-fusion',
      layout: 'balanced',
      asciiLogo: true,
      displayMode: 'expanded',
      streaming: true,
      defaultPermissionMode: 'ask',
      outputStyle: 'standard',
      vimMode: false,
      networkPolicy: 'allow',
      allowedNetworkHosts: ['127.0.0.1', 'localhost'],
    }),
  routing: z
    .object({
      explicitAgent: z
        .enum(['auto', 'antigravity', 'codex', 'hermes', 'custom', 'local', 'claude'])
        .default('auto'),
      activeProviderId: z.string().optional(),
      activeModel: z.string().optional(),
      activeCredentialProfileId: z.string().optional(),
      modelStrategy: RoutingStrategySchema.default('priority'),
      maxCostPerMillion: z.number().nonnegative().optional(),
      preferCustomApiWhenHealthy: z.boolean().default(true),
      preferAntigravityWhenNoApi: z.boolean().default(true),
      fallbackToCodex: z.boolean().default(true),
      fallbackToHermes: z.boolean().default(true),
      allowManualPinning: z.boolean().default(true),
      allowLocalModelRecovery: z.boolean().default(true),
      enableAutomaticFallback: z.boolean().default(true),
      allowBillableFallback: z.boolean().default(false),
      circuitBreakerThreshold: z.number().int().positive().default(3),
      circuitBreakerResetMs: z.number().int().positive().default(60000),
      maxRetries: z.number().int().nonnegative().default(2),
      dataClassificationDefault: DataClassificationSchema.default('internal'),
      taskSpecializations: z
        .record(
          z.string(),
          z.object({
            providerId: z.string().optional(),
            model: z.string().optional(),
          }),
        )
        .default({}),
      providerPriority: z
        .array(z.string())
        .default([
          'asemprotic',
          'openai',
          'anthropic',
          'gemini',
          'openrouter',
          'azure-openai',
          'deepseek',
          'groq',
          'together',
          'fireworks',
          'mistral',
          'qwen',
          'nvidia',
          'ollama',
          'lmstudio',
          'vllm',
          'llamacpp',
        ]),
    })
    .default({
      explicitAgent: 'auto',
      modelStrategy: 'priority',
      preferCustomApiWhenHealthy: true,
      preferAntigravityWhenNoApi: true,
      fallbackToCodex: true,
      fallbackToHermes: true,
      allowManualPinning: true,
      allowLocalModelRecovery: true,
      enableAutomaticFallback: true,
      allowBillableFallback: false,
      circuitBreakerThreshold: 3,
      circuitBreakerResetMs: 60000,
      maxRetries: 2,
      dataClassificationDefault: 'internal',
      taskSpecializations: {},
      providerPriority: [
        'asemprotic',
        'openai',
        'anthropic',
        'gemini',
        'openrouter',
        'azure-openai',
        'deepseek',
        'groq',
        'together',
        'fireworks',
        'mistral',
        'qwen',
        'nvidia',
        'ollama',
        'lmstudio',
        'vllm',
        'llamacpp',
      ],
    }),
  agents: z
    .object({
      antigravity: AgentConfigEntrySchema.default({
        enabled: true,
        primaryCapable: true,
        subagentCapable: true,
        binaryPath: 'agy',
        timeoutMs: 180000,
      }),
      codex: AgentConfigEntrySchema.default({
        enabled: true,
        primaryCapable: true,
        subagentCapable: true,
        binaryPath: 'codex',
        timeoutMs: 180000,
      }),
      hermes: AgentConfigEntrySchema.default({
        enabled: true,
        primaryCapable: true,
        subagentCapable: true,
        binaryPath: 'hermes',
        timeoutMs: 180000,
      }),
      customLlm: z
        .object({
          enabled: z.boolean().default(true),
          controllerCapable: z.boolean().default(true),
        })
        .default({
          enabled: true,
          controllerCapable: true,
        }),
      claude: AgentConfigEntrySchema.default({
        enabled: false,
        primaryCapable: false,
        subagentCapable: true,
        binaryPath: 'claude',
        timeoutMs: 180000,
      }),
    })
    .default({
      antigravity: {
        enabled: true,
        primaryCapable: true,
        subagentCapable: true,
        binaryPath: 'agy',
        timeoutMs: 180000,
      },
      codex: {
        enabled: true,
        primaryCapable: true,
        subagentCapable: true,
        binaryPath: 'codex',
        timeoutMs: 180000,
      },
      hermes: {
        enabled: true,
        primaryCapable: true,
        subagentCapable: true,
        binaryPath: 'hermes',
        timeoutMs: 180000,
      },
      customLlm: {
        enabled: true,
        controllerCapable: true,
      },
      claude: {
        enabled: false,
        primaryCapable: false,
        subagentCapable: true,
        binaryPath: 'claude',
        timeoutMs: 180000,
      },
    }),
  orchestration: z
    .object({
      maxParallelWorkers: z.number().int().min(1).max(16).default(3),
      maxRepairAttempts: z.number().int().min(0).max(10).default(3),
      automaticVerification: z.boolean().default(true),
      gitWorktreeIsolation: z.boolean().default(true),
      conflictDetection: z.boolean().default(true),
      requireApprovalForDestructiveActions: z.boolean().default(true),
      taskTimeoutMs: z.number().int().positive().default(180000),
      maxDelegationDepth: z.number().int().min(1).max(8).default(3),
    })
    .default({
      maxParallelWorkers: 3,
      maxRepairAttempts: 3,
      automaticVerification: true,
      gitWorktreeIsolation: true,
      conflictDetection: true,
      requireApprovalForDestructiveActions: true,
      taskTimeoutMs: 180000,
      maxDelegationDepth: 3,
    }),
  mcp: z
    .object({
      enabled: z.boolean().default(true),
      reaEnabled: z.boolean().default(true),
      discovery: z.boolean().default(true),
      toolPermissionChecks: z.boolean().default(true),
      trustedServers: z.record(z.string(), z.object({ sha256: z.string(), approvedAt: z.string() })).default({}),
    })
    .default({
      enabled: true,
      reaEnabled: true,
      discovery: true,
      toolPermissionChecks: true,
      trustedServers: {},
    }),
  memory: z
    .object({
      persistentSessions: z.boolean().default(true),
      sqliteEnabled: z.boolean().default(true),
      databasePath: z.string().default('.shellgpt/shellgpt.db'),
      contextCompaction: z.boolean().default(true),
      maxContextTokens: z.number().int().positive().default(120000),
      automaticCheckpoints: z.boolean().default(true),
      retentionDays: z.number().int().positive().default(90),
    })
    .default({
      persistentSessions: true,
      sqliteEnabled: true,
      databasePath: '.shellgpt/shellgpt.db',
      contextCompaction: true,
      maxContextTokens: 120000,
      automaticCheckpoints: true,
      retentionDays: 90,
    }),
  providers: z.record(z.string(), ProviderProfileSchema).default({}),
  credentialProfiles: z.record(z.string(), CredentialProfileSchema).default({}),
  roleAssignments: z.record(z.string(), z.string()).default({}),
  plugins: z
    .record(
      z.string(),
      z.object({
        enabled: z.boolean(),
        sha256: z.string().optional(),
        approvedAt: z.string().optional(),
      }),
    )
    .default({}),
  trustedHooks: z
    .record(
      z.string(),
      z.object({
        sha256: z.string(),
        approvedAt: z.string(),
      }),
    )
    .default({}),
  observability: z
    .object({
      otlpEnabled: z.boolean().default(false),
      otlpEndpoint: z.string().url().optional(),
    })
    .default({
      otlpEnabled: false,
    }),
});

export type ShellGPTConfig = z.infer<typeof ShellGPTConfigSchema>;

export interface AsemproticEnvConfig {
  configured: boolean;
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  apiFormat: ApiFormat;
  valid: boolean;
  diagnostic: string;
}

/**
 * Inspect ASEMPROTIC_* environment and config without ever assuming or inventing a default URL/protocol.
 */
export function resolveAsemproticConfig(
  env: NodeJS.ProcessEnv = process.env,
  profile?: ProviderProfile,
): AsemproticEnvConfig {
  const apiKey = env.ASEMPROTIC_API_KEY?.trim();
  const baseUrl = (env.ASEMPROTIC_BASE_URL || profile?.baseUrl)?.trim();
  const model = (env.ASEMPROTIC_MODEL || profile?.defaultModel)?.trim();
  const rawFormat = (env.ASEMPROTIC_API_FORMAT || profile?.apiFormat)?.trim()?.toLowerCase();

  const configured = Boolean(apiKey || baseUrl || model || rawFormat || profile);
  if (!configured) {
    return {
      configured: false,
      apiFormat: 'unknown',
      valid: false,
      diagnostic:
        'Asemprotic is not configured. Set ASEMPROTIC_BASE_URL, ASEMPROTIC_API_KEY, ASEMPROTIC_MODEL, and ASEMPROTIC_API_FORMAT (openai|anthropic|gemini|custom).',
    };
  }

  let apiFormat: ApiFormat = 'unknown';
  if (
    rawFormat === 'openai' ||
    rawFormat === 'anthropic' ||
    rawFormat === 'gemini' ||
    rawFormat === 'ollama' ||
    rawFormat === 'azure-openai' ||
    rawFormat === 'custom'
  ) {
    apiFormat = rawFormat;
  }

  if (!baseUrl) {
    return {
      configured: true,
      apiKey,
      model,
      apiFormat,
      valid: false,
      diagnostic:
        'Asemprotic requires an explicit ASEMPROTIC_BASE_URL (ShellGPT never assumes an unverified Asemprotic endpoint).',
    };
  }

  if (apiFormat === 'unknown') {
    return {
      configured: true,
      apiKey,
      baseUrl,
      model,
      apiFormat: 'unknown',
      valid: false,
      diagnostic:
        'Asemprotic protocol format is unknown. Specify ASEMPROTIC_API_FORMAT (openai, anthropic, gemini, or custom) or provide the API specification.',
    };
  }

  return {
    configured: true,
    apiKey,
    baseUrl,
    model: model || 'default',
    apiFormat,
    valid: true,
    diagnostic: `Asemprotic configured (${apiFormat} protocol at ${baseUrl}, model=${model || 'default'}).`,
  };
}

/**
 * Redacts header secrets and sensitive config values before terminal/JSON display.
 */
export function redactConfigForDisplay(cfg: ShellGPTConfig): Record<string, unknown> {
  const clone = JSON.parse(JSON.stringify(cfg)) as ShellGPTConfig;
  for (const profile of Object.values(clone.providers)) {
    if (profile.headers) {
      const redactedHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(profile.headers)) {
        if (/auth|key|token|secret|cookie|password/i.test(k) || v.length >= 12) {
          redactedHeaders[k] = '[REDACTED]';
        } else {
          redactedHeaders[k] = v;
        }
      }
      profile.headers = redactedHeaders;
    }
  }
  return clone as unknown as Record<string, unknown>;
}

/**
 * Secure SecretStore using OS credential helpers where available, with AES-256-GCM local vault fallback.
 * Never logs, shares across users via /tmp, or exposes raw secrets in session databases.
 */
export class SecretStore {
  private readonly workspaceDir: string;
  private readonly vaultPath: string;
  private readonly keyPath: string;
  private readonly localKeyPath: string;
  private readonly knownSecretValues = new Set<string>();
  private readonly trackedEnvKeys = new Set<string>([
    'ASEMPROTIC_API_KEY',
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY',
    'GEMINI_API_KEY',
    'OPENROUTER_API_KEY',
    'AZURE_OPENAI_API_KEY',
    'DEEPSEEK_API_KEY',
    'GROQ_API_KEY',
    'TOGETHER_API_KEY',
    'FIREWORKS_API_KEY',
    'MISTRAL_API_KEY',
    'QWEN_API_KEY',
    'NVIDIA_API_KEY',
    'SHELLGPT_API_KEY',
    'CLAUDE_CODE_OAUTH_TOKEN',
  ]);
  private ephemeralKey?: Buffer;

  constructor(workspaceDir: string = process.cwd()) {
    this.workspaceDir = path.resolve(workspaceDir);
    const shellgptDir = path.join(this.workspaceDir, '.shellgpt');
    fs.mkdirSync(shellgptDir, { recursive: true });
    this.vaultPath = path.join(shellgptDir, 'secrets.enc');
    this.keyPath = path.join(os.homedir(), '.shellgpt-master.key');
    this.localKeyPath = path.join(shellgptDir, '.local-key');
    this.collectEnvSecrets();
  }

  public registerEnvKey(envKeyName: string): void {
    if (!envKeyName) return;
    this.trackedEnvKeys.add(envKeyName);
    const val = process.env[envKeyName];
    if (val && val.length >= 6 && val !== 'replace-with-a-random-local-key') {
      this.knownSecretValues.add(val);
    }
  }

  private collectEnvSecrets(): void {
    for (const k of this.trackedEnvKeys) {
      const val = process.env[k];
      if (val && val.length >= 6 && val !== 'replace-with-a-random-local-key') {
        this.knownSecretValues.add(val);
      }
    }
  }

  private getOrCreateMasterKey(): Buffer {
    if (process.env.SHELLGPT_MASTER_KEY && /^[0-9a-f]{64}$/i.test(process.env.SHELLGPT_MASTER_KEY.trim())) {
      return Buffer.from(process.env.SHELLGPT_MASTER_KEY.trim(), 'hex');
    }

    // Prefer user-home private key (non-symlink)
    try {
      if (fs.existsSync(this.keyPath)) {
        if (fs.lstatSync(this.keyPath).isSymbolicLink()) {
          throw new Error('Refusing symlinked master key path.');
        }
        return Buffer.from(fs.readFileSync(this.keyPath, 'utf8').trim(), 'hex');
      }
      const key = crypto.randomBytes(32);
      fs.writeFileSync(this.keyPath, key.toString('hex'), { mode: 0o600, flag: 'wx' });
      return key;
    } catch {
      // Fallback to workspace-private key (never a predictable world-readable /tmp path)
      try {
        if (fs.existsSync(this.localKeyPath)) {
          if (fs.lstatSync(this.localKeyPath).isSymbolicLink()) {
            throw new Error('Refusing symlinked local key.');
          }
          return Buffer.from(fs.readFileSync(this.localKeyPath, 'utf8').trim(), 'hex');
        }
        const key = crypto.randomBytes(32);
        fs.writeFileSync(this.localKeyPath, key.toString('hex'), { mode: 0o600, flag: 'wx' });
        return key;
      } catch {
        if (!this.ephemeralKey) {
          this.ephemeralKey = crypto.randomBytes(32);
        }
        return this.ephemeralKey;
      }
    }
  }

  private readVault(): Record<string, string> {
    if (!fs.existsSync(this.vaultPath)) return {};
    try {
      if (fs.lstatSync(this.vaultPath).isSymbolicLink()) return {};
      const payload = JSON.parse(fs.readFileSync(this.vaultPath, 'utf8'));
      const key = this.getOrCreateMasterKey();
      const iv = Buffer.from(payload.iv, 'hex');
      const tag = Buffer.from(payload.tag, 'hex');
      const encrypted = Buffer.from(payload.data, 'hex');
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
      const parsed = JSON.parse(decrypted) as Record<string, string>;
      for (const v of Object.values(parsed)) {
        if (v && v.length >= 6) this.knownSecretValues.add(v);
      }
      return parsed;
    } catch {
      return {};
    }
  }

  private writeVault(secrets: Record<string, string>): void {
    const key = this.getOrCreateMasterKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const plaintext = Buffer.from(JSON.stringify(secrets), 'utf8');
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    writeFileAtomic.sync(
      this.vaultPath,
      JSON.stringify({
        version: 1,
        iv: iv.toString('hex'),
        tag: tag.toString('hex'),
        data: encrypted.toString('hex'),
      }),
      { mode: 0o600 },
    );
  }

  public setSecret(name: string, value: string): void {
    if (value && value.length >= 6) {
      this.knownSecretValues.add(value);
    }
    this.trackedEnvKeys.add(name);
    if (process.platform === 'darwin') {
      try {
        execFileSync(
          'security',
          ['add-generic-password', '-a', 'shellgpt', '-s', `shellgpt:${name}`, '-w', value, '-U'],
          { stdio: 'ignore', timeout: 2000 },
        );
      } catch {
        // Fallback to encrypted vault
      }
    }
    const vault = this.readVault();
    vault[name] = value;
    this.writeVault(vault);
  }

  public getSecret(name: string): string | undefined {
    this.trackedEnvKeys.add(name);
    const vault = this.readVault();
    if (vault[name]) {
      return vault[name];
    }
    if (process.env[name]) {
      const val = process.env[name]!;
      if (val.length >= 6) this.knownSecretValues.add(val);
      return val;
    }
    return undefined;
  }

  public listSecretKeys(): string[] {
    const vault = this.readVault();
    const keys = new Set<string>(Object.keys(vault));
    for (const k of this.trackedEnvKeys) {
      if (process.env[k]) keys.add(k);
    }
    return Array.from(keys).sort();
  }

  public deleteSecret(name: string): boolean {
    const vault = this.readVault();
    if (!(name in vault)) return false;
    delete vault[name];
    this.writeVault(vault);
    return true;
  }

  public getKnownSecrets(): string[] {
    this.readVault();
    this.collectEnvSecrets();
    return Array.from(this.knownSecretValues);
  }
}

export class ConfigManager {
  private readonly workspaceDir: string;
  private readonly homeDir: string;
  private readonly configPath: string;
  private config: ShellGPTConfig;
  private readonly changeListeners: Array<(cfg: ShellGPTConfig) => void> = [];
  public readonly secrets: SecretStore;

  constructor(
    workspaceDir: string = process.cwd(),
    customConfigPath?: string,
    homeDir: string = os.homedir(),
  ) {
    this.workspaceDir = path.resolve(workspaceDir);
    this.homeDir = path.resolve(homeDir);
    this.configPath =
      customConfigPath || path.join(this.workspaceDir, '.shellgpt', 'config.yaml');
    this.secrets = new SecretStore(this.workspaceDir);
    this.config = this.load();
  }

  public getConfigPath(): string {
    return this.configPath;
  }

  public getWorkspaceDir(): string {
    return this.workspaceDir;
  }

  public getGlobalConfigDir(): string {
    return path.join(this.homeDir, '.shellgpt');
  }

  public getProjectConfigDir(): string {
    return path.join(this.workspaceDir, '.shellgpt');
  }

  public ensureProjectScaffold(): string[] {
    const root = this.getProjectConfigDir();
    const created: string[] = [];
    for (const sub of ['rules', 'agents', 'commands', 'skills', 'workflows', 'hooks', 'plugins']) {
      const dir = path.join(root, sub);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
        created.push(dir);
      }
    }
    return created;
  }

  private readYamlIfExists(filePath: string): Record<string, unknown> {
    if (!fs.existsSync(filePath) || fs.lstatSync(filePath).isSymbolicLink()) return {};
    try {
      return (YAML.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>) || {};
    } catch {
      return {};
    }
  }

  public load(): ShellGPTConfig {
    const globalCfgPath = path.join(this.homeDir, '.shellgpt', 'config.yaml');
    const globalRaw = this.readYamlIfExists(globalCfgPath);
    const globalProvidersRaw = this.readYamlIfExists(path.join(this.homeDir, '.shellgpt', 'providers.yaml'));
    const globalRoutingRaw = this.readYamlIfExists(path.join(this.homeDir, '.shellgpt', 'routing.yaml'));

    const hermesImported = this.readYamlIfExists(
      path.join(this.workspaceDir, '.shellgpt', 'hermes-import', 'config.yaml'),
    );
    const projectRaw = this.readYamlIfExists(this.configPath);
    const projectProvidersRaw = this.readYamlIfExists(path.join(this.workspaceDir, '.shellgpt', 'providers.yaml'));
    const projectRoutingRaw = this.readYamlIfExists(path.join(this.workspaceDir, '.shellgpt', 'routing.yaml'));

    const mergedRaw: Record<string, unknown> = {
      ...globalRaw,
      ...projectRaw,
      providers: {
        ...((globalRaw.providers as Record<string, unknown>) ?? {}),
        ...globalProvidersRaw,
        ...((projectRaw.providers as Record<string, unknown>) ?? {}),
        ...projectProvidersRaw,
      },
      routing: {
        ...((globalRaw.routing as Record<string, unknown>) ?? {}),
        ...globalRoutingRaw,
        ...((projectRaw.routing as Record<string, unknown>) ?? {}),
        ...projectRoutingRaw,
      },
    };
    if (
      hermesImported &&
      typeof hermesImported.model === 'string' &&
      !(mergedRaw.routing as Record<string, unknown>).activeModel
    ) {
      (mergedRaw.routing as Record<string, unknown>).activeModel = hermesImported.model;
    }

    const migrated = this.migrate(mergedRaw);
    const parsed = ShellGPTConfigSchema.parse(migrated);
    const compatEngine = new ClaudeConfigCompatibilityEngine(this.workspaceDir, this.homeDir);
    const compatibleModel = compatEngine.activeModel(parsed.compatibility.mode, migrated);
    if (!parsed.routing.activeModel && compatibleModel) {
      parsed.routing.activeModel = compatibleModel;
    }

    this.applyDefaultProviders(parsed);
    for (const profile of Object.values(parsed.providers)) {
      if (profile.apiKeyEnv) this.secrets.registerEnvKey(profile.apiKeyEnv);
    }
    for (const cred of Object.values(parsed.credentialProfiles)) {
      this.secrets.registerEnvKey(cred.secretRef);
    }

    this.config = parsed;
    return this.config;
  }

  private migrate(raw: Record<string, unknown>): Record<string, unknown> {
    const copy = { ...raw };
    if (!copy.configVersion || Number(copy.configVersion) < 2) {
      copy.configVersion = 2;
    }
    return copy;
  }

  private applyDefaultProviders(cfg: ShellGPTConfig): void {
    const defaults: Record<string, ProviderProfile> = {
      asemprotic: ProviderProfileSchema.parse({
        id: 'asemprotic',
        name: 'Asemprotic Custom API',
        type: 'asemprotic',
        enabled: true,
        baseUrl: process.env.ASEMPROTIC_BASE_URL,
        apiFormat:
          (process.env.ASEMPROTIC_API_FORMAT as ApiFormat | undefined) || 'unknown',
        apiKeyEnv: 'ASEMPROTIC_API_KEY',
        defaultModel: process.env.ASEMPROTIC_MODEL,
        billable: false,
      }),
      openai: ProviderProfileSchema.parse({
        id: 'openai',
        name: 'OpenAI API',
        type: 'openai',
        enabled: true,
        baseUrl: process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
        apiFormat: 'openai',
        apiKeyEnv: 'OPENAI_API_KEY',
        defaultModel: process.env.OPENAI_MODEL,
        billable: true,
        capabilities: ['streaming', 'tools', 'parallel-tools', 'structured-output', 'images', 'usage'],
      }),
      anthropic: ProviderProfileSchema.parse({
        id: 'anthropic',
        name: 'Anthropic Messages API',
        type: 'anthropic',
        enabled: true,
        baseUrl: process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com',
        apiFormat: 'anthropic',
        apiKeyEnv: 'ANTHROPIC_API_KEY',
        defaultModel: process.env.ANTHROPIC_MODEL,
        billable: true,
        capabilities: ['streaming', 'tools', 'images', 'prompt-caching', 'usage'],
      }),
      gemini: ProviderProfileSchema.parse({
        id: 'gemini',
        name: 'Google Gemini API',
        type: 'gemini',
        enabled: true,
        baseUrl:
          process.env.GEMINI_BASE_URL ||
          'https://generativelanguage.googleapis.com/v1beta',
        apiFormat: 'gemini',
        apiKeyEnv: 'GEMINI_API_KEY',
        defaultModel: process.env.GEMINI_MODEL,
        billable: true,
        capabilities: ['streaming', 'tools', 'structured-output', 'images', 'usage'],
      }),
      openrouter: ProviderProfileSchema.parse({
        id: 'openrouter',
        name: 'OpenRouter Gateway',
        type: 'openrouter',
        enabled: true,
        baseUrl: 'https://openrouter.ai/api/v1',
        apiFormat: 'openai',
        apiKeyEnv: 'OPENROUTER_API_KEY',
        defaultModel: process.env.OPENROUTER_MODEL,
        billable: true,
        capabilities: ['streaming', 'tools', 'usage'],
      }),
      'azure-openai': ProviderProfileSchema.parse({
        id: 'azure-openai',
        name: 'Azure OpenAI',
        type: 'azure-openai',
        enabled: true,
        baseUrl: process.env.AZURE_OPENAI_ENDPOINT,
        apiFormat: 'azure-openai',
        apiVersion: process.env.AZURE_OPENAI_API_VERSION || '2024-10-21',
        apiKeyEnv: 'AZURE_OPENAI_API_KEY',
        defaultModel: process.env.AZURE_OPENAI_DEPLOYMENT,
        billable: true,
        capabilities: ['streaming', 'tools', 'structured-output', 'usage'],
      }),
      deepseek: ProviderProfileSchema.parse({
        id: 'deepseek',
        name: 'DeepSeek API',
        type: 'deepseek',
        enabled: true,
        baseUrl: process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1',
        apiFormat: 'openai',
        apiKeyEnv: 'DEEPSEEK_API_KEY',
        defaultModel: process.env.DEEPSEEK_MODEL,
        billable: true,
        capabilities: ['streaming', 'tools', 'reasoning', 'usage'],
      }),
      groq: ProviderProfileSchema.parse({
        id: 'groq',
        name: 'Groq API',
        type: 'groq',
        enabled: true,
        baseUrl: process.env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1',
        apiFormat: 'openai',
        apiKeyEnv: 'GROQ_API_KEY',
        defaultModel: process.env.GROQ_MODEL,
        billable: true,
        capabilities: ['streaming', 'tools', 'usage'],
      }),
      together: ProviderProfileSchema.parse({
        id: 'together',
        name: 'Together AI',
        type: 'together',
        enabled: true,
        baseUrl: process.env.TOGETHER_BASE_URL || 'https://api.together.xyz/v1',
        apiFormat: 'openai',
        apiKeyEnv: 'TOGETHER_API_KEY',
        defaultModel: process.env.TOGETHER_MODEL,
        billable: true,
        capabilities: ['streaming', 'tools', 'usage'],
      }),
      fireworks: ProviderProfileSchema.parse({
        id: 'fireworks',
        name: 'Fireworks AI',
        type: 'fireworks',
        enabled: true,
        baseUrl: process.env.FIREWORKS_BASE_URL || 'https://api.fireworks.ai/inference/v1',
        apiFormat: 'openai',
        apiKeyEnv: 'FIREWORKS_API_KEY',
        defaultModel: process.env.FIREWORKS_MODEL,
        billable: true,
        capabilities: ['streaming', 'tools', 'usage'],
      }),
      mistral: ProviderProfileSchema.parse({
        id: 'mistral',
        name: 'Mistral AI',
        type: 'mistral',
        enabled: true,
        baseUrl: process.env.MISTRAL_BASE_URL || 'https://api.mistral.ai/v1',
        apiFormat: 'openai',
        apiKeyEnv: 'MISTRAL_API_KEY',
        defaultModel: process.env.MISTRAL_MODEL,
        billable: true,
        capabilities: ['streaming', 'tools', 'usage'],
      }),
      qwen: ProviderProfileSchema.parse({
        id: 'qwen',
        name: 'Qwen DashScope Compatible API',
        type: 'qwen',
        enabled: true,
        baseUrl: process.env.QWEN_BASE_URL || 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
        apiFormat: 'openai',
        apiKeyEnv: 'QWEN_API_KEY',
        defaultModel: process.env.QWEN_MODEL,
        billable: true,
        capabilities: ['streaming', 'tools', 'usage'],
      }),
      nvidia: ProviderProfileSchema.parse({
        id: 'nvidia',
        name: 'NVIDIA NIM API',
        type: 'nvidia',
        enabled: true,
        baseUrl: process.env.NVIDIA_BASE_URL || 'https://integrate.api.nvidia.com/v1',
        apiFormat: 'openai',
        apiKeyEnv: 'NVIDIA_API_KEY',
        defaultModel: process.env.NVIDIA_MODEL,
        billable: true,
        capabilities: ['streaming', 'tools', 'usage'],
      }),
      ollama: ProviderProfileSchema.parse({
        id: 'ollama',
        name: 'Ollama Local Server',
        type: 'ollama',
        enabled: true,
        baseUrl: process.env.OLLAMA_HOST || 'http://127.0.0.1:11434',
        apiFormat: 'ollama',
        defaultModel: process.env.OLLAMA_MODEL,
        billable: false,
        capabilities: ['streaming', 'tools'],
      }),
      lmstudio: ProviderProfileSchema.parse({
        id: 'lmstudio',
        name: 'LM Studio Local Server',
        type: 'lmstudio',
        enabled: true,
        baseUrl: process.env.LMSTUDIO_BASE_URL || 'http://127.0.0.1:1234/v1',
        apiFormat: 'openai',
        defaultModel: process.env.LMSTUDIO_MODEL,
        billable: false,
        capabilities: ['streaming', 'tools'],
      }),
      llamacpp: ProviderProfileSchema.parse({
        id: 'llamacpp',
        name: 'llama.cpp HTTP Server',
        type: 'llamacpp',
        enabled: true,
        baseUrl: process.env.LLAMACPP_BASE_URL || 'http://127.0.0.1:8080/v1',
        apiFormat: 'openai',
        defaultModel: process.env.LLAMACPP_MODEL,
        billable: false,
        capabilities: ['streaming'],
      }),
      vllm: ProviderProfileSchema.parse({
        id: 'vllm',
        name: 'vLLM OpenAI Server',
        type: 'vllm',
        enabled: true,
        baseUrl: process.env.VLLM_BASE_URL || 'http://127.0.0.1:8000/v1',
        apiFormat: 'openai',
        defaultModel: process.env.VLLM_MODEL,
        billable: false,
        capabilities: ['streaming', 'tools'],
      }),
    };

    for (const [id, profile] of Object.entries(defaults)) {
      if (!cfg.providers[id]) {
        cfg.providers[id] = profile;
      }
    }
  }

  public get(): ShellGPTConfig {
    return this.config;
  }

  public getEffectiveRedacted(): Record<string, unknown> {
    return redactConfigForDisplay(this.config);
  }

  public addCredentialProfile(profile: CredentialProfile): void {
    const valid = CredentialProfileSchema.parse(profile);
    this.secrets.registerEnvKey(valid.secretRef);
    this.update((cfg) => {
      cfg.credentialProfiles[valid.id] = valid;
    });
  }

  public revokeCredentialProfile(profileId: string): boolean {
    const existing = this.config.credentialProfiles[profileId];
    if (!existing) return false;
    this.update((cfg) => {
      cfg.credentialProfiles[profileId].revoked = true;
      cfg.credentialProfiles[profileId].enabled = false;
    });
    return true;
  }

  public removeCredentialProfile(profileId: string): boolean {
    if (!this.config.credentialProfiles[profileId]) return false;
    this.update((cfg) => {
      delete cfg.credentialProfiles[profileId];
      if (cfg.routing.activeCredentialProfileId === profileId) {
        cfg.routing.activeCredentialProfileId = undefined;
      }
      for (const p of Object.values(cfg.providers)) {
        if (p.activeCredentialProfileId === profileId) {
          p.activeCredentialProfileId = undefined;
        }
      }
    });
    return true;
  }

  public rotateCredentialProfileSecret(
    profileId: string,
    newSecretValue: string,
    newSecretRef?: string,
  ): boolean {
    const existing = this.config.credentialProfiles[profileId];
    if (!existing || existing.revoked) return false;
    const refName = newSecretRef || existing.secretRef;
    this.secrets.setSecret(refName, newSecretValue);
    this.update((cfg) => {
      cfg.credentialProfiles[profileId].secretRef = refName;
      cfg.credentialProfiles[profileId].rotatedAt = new Date().toISOString();
      cfg.credentialProfiles[profileId].lastError = undefined;
    });
    return true;
  }

  public onChange(listener: (cfg: ShellGPTConfig) => void): () => void {
    this.changeListeners.push(listener);
    return () => {
      const idx = this.changeListeners.indexOf(listener);
      if (idx >= 0) this.changeListeners.splice(idx, 1);
    };
  }

  public update(updater: (cfg: ShellGPTConfig) => void): ShellGPTConfig {
    updater(this.config);
    this.config = ShellGPTConfigSchema.parse(this.config);
    this.save();
    for (const listener of this.changeListeners) {
      listener(this.config);
    }
    return this.config;
  }

  public save(): void {
    fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
    const yamlStr = YAML.stringify(this.config);
    writeFileAtomic.sync(this.configPath, yamlStr, { mode: 0o600 });
  }
}

/** Child runtimes must not inherit Node's test-runner IPC serialization protocol. */
export function runtimeEnvironment(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...base };
  delete env.NODE_TEST_CONTEXT;
  return env;
}
