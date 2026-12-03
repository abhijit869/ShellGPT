import * as clack from '@clack/prompts';
import type { ShellGPTOrchestrator } from '@shellgpt/core';
import type { PermissionMode, ShellGPTConfig } from '@shellgpt/config';

export interface InteractiveWizardSelections {
  defaultWorkspace: string;
  preferredBrain: ShellGPTConfig['routing']['explicitAgent'];
  providerId?: string;
  providerBaseUrl?: string;
  providerFormat?: ShellGPTConfig['providers'][string]['apiFormat'];
  providerModel?: string;
  secretEnvName?: string;
  secretValue?: string;
  enableAutomaticFallback: boolean;
  allowBillableFallback: boolean;
  enableMcpDiscovery: boolean;
  enableReaMcp: boolean;
  permissionMode: PermissionMode;
  theme: ShellGPTConfig['general']['theme'];
  enableHermes: boolean;
  enableClaude: boolean;
}

export function applyWizardConfiguration(
  orchestrator: ShellGPTOrchestrator,
  selections: InteractiveWizardSelections,
): void {
  if (selections.secretEnvName && selections.secretValue) {
    orchestrator.configManager.secrets.setSecret(
      selections.secretEnvName,
      selections.secretValue,
    );
  }

  orchestrator.configManager.update((cfg) => {
    cfg.general.defaultWorkspace = selections.defaultWorkspace;
    cfg.general.defaultPermissionMode = selections.permissionMode;
    cfg.general.theme = selections.theme;
    cfg.routing.explicitAgent = selections.preferredBrain;
    cfg.routing.enableAutomaticFallback = selections.enableAutomaticFallback;
    cfg.routing.allowBillableFallback = selections.allowBillableFallback;
    cfg.mcp.discovery = selections.enableMcpDiscovery;
    cfg.mcp.reaEnabled = selections.enableReaMcp;
    cfg.agents.hermes.enabled = selections.enableHermes;
    cfg.agents.claude.enabled = selections.enableClaude;

    if (selections.providerId) {
      const existing = cfg.providers[selections.providerId];
      if (existing) {
        if (selections.providerBaseUrl) existing.baseUrl = selections.providerBaseUrl;
        if (selections.providerFormat) existing.apiFormat = selections.providerFormat;
        if (selections.providerModel) existing.defaultModel = selections.providerModel;
        if (selections.secretEnvName) existing.apiKeyEnv = selections.secretEnvName;
        existing.enabled = true;
      } else {
        cfg.providers[selections.providerId] = {
          id: selections.providerId,
          name: selections.providerId,
          type: selections.providerId === 'asemprotic' ? 'asemprotic' : 'custom',
          enabled: true,
          baseUrl: selections.providerBaseUrl,
          apiFormat: selections.providerFormat || 'openai',
          apiKeyEnv: selections.secretEnvName,
          defaultModel: selections.providerModel,
          contextBudget: 128000,
          temperature: 0.2,
          maxOutputTokens: 4096,
          timeoutMs: 120000,
          streaming: true,
          billable: true,
          dataSharingAllowed: true,
          capabilities: [],
        };
      }
      cfg.routing.activeProviderId = selections.providerId;
      if (selections.providerModel) {
        cfg.routing.activeModel = selections.providerModel;
      }
    }
  });
}

/**
 * Guided TTY setup wizard configuring workspace, primary brain, provider credentials,
 * fallback policy, MCP, permissions, theme, and optional runtimes using `@clack/prompts`.
 */
export async function runInteractiveSetupWizard(
  orchestrator: ShellGPTOrchestrator,
): Promise<{ completed: boolean; summary: string }> {
  const current = orchestrator.configManager.get();
  clack.intro('ShellGPT V5 Interactive Setup Wizard');

  const defaultWorkspace = await clack.text({
    message: 'Default workspace path',
    initialValue: current.general.defaultWorkspace,
  });
  if (clack.isCancel(defaultWorkspace)) {
    clack.cancel('Setup cancelled.');
    return { completed: false, summary: 'Setup cancelled by user.' };
  }

  const preferredBrain = await clack.select({
    message: 'Select preferred primary brain',
    initialValue: current.routing.explicitAgent,
    options: [
      { value: 'auto', label: 'Auto (Intelligent 7-tier policy)' },
      { value: 'custom', label: 'Mode A — Custom / Cloud API Provider' },
      { value: 'antigravity', label: 'Mode B — Google Antigravity (agy)' },
      { value: 'codex', label: 'Mode C — OpenAI Codex (codex)' },
      { value: 'local', label: 'Mode D — Local Model (Ollama / LM Studio / vLLM / llama.cpp)' },
      { value: 'hermes', label: 'Mode E — Hermes Agent (ACP)' },
    ],
  });
  if (clack.isCancel(preferredBrain)) {
    clack.cancel('Setup cancelled.');
    return { completed: false, summary: 'Setup cancelled by user.' };
  }

  let providerId: string | undefined;
  let providerBaseUrl: string | undefined;
  let providerModel: string | undefined;
  let secretEnvName: string | undefined;
  let secretValue: string | undefined;

  const configureProvider = await clack.confirm({
    message: 'Configure or update an API provider credential now?',
    initialValue: preferredBrain === 'custom' || preferredBrain === 'local',
  });
  if (clack.isCancel(configureProvider)) {
    clack.cancel('Setup cancelled.');
    return { completed: false, summary: 'Setup cancelled by user.' };
  }

  if (configureProvider) {
    const selectedProvider = await clack.select({
      message: 'Choose provider profile',
      options: [
        { value: 'openai', label: 'OpenAI' },
        { value: 'anthropic', label: 'Anthropic' },
        { value: 'gemini', label: 'Google Gemini' },
        { value: 'openrouter', label: 'OpenRouter' },
        { value: 'asemprotic', label: 'Asemprotic (Custom Endpoint)' },
        { value: 'ollama', label: 'Ollama (Local)' },
      ],
    });
    if (clack.isCancel(selectedProvider)) {
      clack.cancel('Setup cancelled.');
      return { completed: false, summary: 'Setup cancelled by user.' };
    }
    providerId = String(selectedProvider);
    const existing = current.providers[providerId];
    const urlInput = await clack.text({
      message: `Endpoint Base URL for ${providerId}`,
      initialValue: existing?.baseUrl || '',
      placeholder: 'https://api.example.com/v1',
    });
    if (clack.isCancel(urlInput)) {
      clack.cancel('Setup cancelled.');
      return { completed: false, summary: 'Setup cancelled by user.' };
    }
    providerBaseUrl = String(urlInput).trim() || undefined;

    const modelInput = await clack.text({
      message: `Default model ID for ${providerId} (leave blank to discover dynamically)`,
      initialValue: existing?.defaultModel || '',
    });
    if (clack.isCancel(modelInput)) {
      clack.cancel('Setup cancelled.');
      return { completed: false, summary: 'Setup cancelled by user.' };
    }
    providerModel = String(modelInput).trim() || undefined;

    if (providerId !== 'ollama') {
      secretEnvName = existing?.apiKeyEnv || `${providerId.toUpperCase()}_API_KEY`;
      const secretInput = await clack.password({
        message: `Enter API key for ${secretEnvName} (stored encrypted in SecretStore; leave blank to skip)`,
      });
      if (clack.isCancel(secretInput)) {
        clack.cancel('Setup cancelled.');
        return { completed: false, summary: 'Setup cancelled by user.' };
      }
      secretValue = String(secretInput || '').trim() || undefined;
    }
  }

  const permissionMode = await clack.select({
    message: 'Default permission mode',
    initialValue: current.general.defaultPermissionMode,
    options: [
      { value: 'ask', label: 'ask (Prompt before writes, shell, and MCP tools)' },
      { value: 'read-only', label: 'read-only (Inspect and plan only)' },
      { value: 'workspace-write', label: 'workspace-write (Allow scoped workspace writes)' },
      { value: 'sandbox', label: 'sandbox (Strict sandbox with network denied)' },
      { value: 'trusted-automation', label: 'trusted-automation (Autonomous workspace execution)' },
    ],
  });
  if (clack.isCancel(permissionMode)) {
    clack.cancel('Setup cancelled.');
    return { completed: false, summary: 'Setup cancelled by user.' };
  }

  const theme = await clack.select({
    message: 'Terminal UI theme',
    initialValue: current.general.theme,
    options: [
      { value: 'dark', label: 'dark' },
      { value: 'light', label: 'light' },
      { value: 'custom', label: 'custom' },
      { value: 'accessible', label: 'accessible (NO_COLOR compatible)' },
    ],
  });
  if (clack.isCancel(theme)) {
    clack.cancel('Setup cancelled.');
    return { completed: false, summary: 'Setup cancelled by user.' };
  }

  const enableAutomaticFallback = await clack.confirm({
    message: 'Enable automatic fallback to eligible secondary runtimes on failure?',
    initialValue: current.routing.enableAutomaticFallback,
  });
  if (clack.isCancel(enableAutomaticFallback)) {
    clack.cancel('Setup cancelled.');
    return { completed: false, summary: 'Setup cancelled by user.' };
  }

  const optionalRuntimes = await clack.multiselect({
    message: 'Optional runtime & MCP integrations to enable',
    initialValues: [
      ...(current.mcp.discovery ? ['mcp-discovery'] : []),
      ...(current.mcp.reaEnabled ? ['rea-mcp'] : []),
      ...(current.agents.hermes.enabled ? ['hermes'] : []),
      ...(current.agents.claude.enabled ? ['claude'] : []),
    ],
    options: [
      { value: 'mcp-discovery', label: 'MCP workspace discovery' },
      { value: 'rea-mcp', label: 'REA reverse-engineering MCP integration' },
      { value: 'hermes', label: 'Hermes Agent ACP integration' },
      { value: 'claude', label: 'Optional Claude Code adapter (disabled by default)' },
    ],
    required: false,
  });
  if (clack.isCancel(optionalRuntimes)) {
    clack.cancel('Setup cancelled.');
    return { completed: false, summary: 'Setup cancelled by user.' };
  }
  const selectedExtras = new Set(optionalRuntimes.map(String));

  applyWizardConfiguration(orchestrator, {
    defaultWorkspace: String(defaultWorkspace || '.'),
    preferredBrain: preferredBrain as ShellGPTConfig['routing']['explicitAgent'],
    providerId,
    providerBaseUrl,
    providerModel,
    secretEnvName,
    secretValue,
    enableAutomaticFallback: Boolean(enableAutomaticFallback),
    allowBillableFallback: current.routing.allowBillableFallback,
    enableMcpDiscovery: selectedExtras.has('mcp-discovery'),
    enableReaMcp: selectedExtras.has('rea-mcp'),
    permissionMode: permissionMode as PermissionMode,
    theme: theme as ShellGPTConfig['general']['theme'],
    enableHermes: selectedExtras.has('hermes'),
    enableClaude: selectedExtras.has('claude'),
  });

  clack.outro('ShellGPT V5 configuration saved to .shellgpt/config.yaml.');
  return {
    completed: true,
    summary: `Configured ShellGPT V5 (brain=${String(preferredBrain)}, permissions=${String(permissionMode)}, theme=${String(theme)}).`,
  };
}
