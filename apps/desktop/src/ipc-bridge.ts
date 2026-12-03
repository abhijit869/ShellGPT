import * as fs from 'node:fs';
import * as path from 'node:path';
import { z } from 'zod';
import type { ShellGPTClient } from '@shellgpt/client-sdk';
import { THEME_CATALOG, resolveThemeDefinition, themeToCssVariables } from '@shellgpt/ui-theme';

export const ALLOWED_DESKTOP_IPC_COMMANDS = [
  'session.list',
  'session.create',
  'session.resume',
  'session.get',
  'prompt.submit',
  'task.cancel',
  'team.control',
  'permission.resolve',
  'brain.switch',
  'models.list',
  'mcp.status',
  'runtimes.status',
  'diff.inspect',
  'themes.get',
  'workspace.select',
  'externalLink.confirm',
] as const;

export const DesktopIpcEnvelopeSchema = z.object({
  command: z.enum(ALLOWED_DESKTOP_IPC_COMMANDS),
  args: z.record(z.string(), z.unknown()).default({}),
});

export interface DesktopWorkspaceState {
  selectedWorkspace?: string;
  sidebarCollapsed: boolean;
  inspectorCollapsed: boolean;
  activeSessionId?: string;
  activeThemeId: string;
}

/**
 * Strips potentially dangerous HTML, `<script>`, event handlers, and `javascript:`/`data:` URIs
 * when rendering model-generated Markdown inside Desktop UI views.
 */
export function sanitizeMarkdownToSafeHtml(markdown: string): string {
  const escaped = markdown
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

  // Safely convert [text](url) allowing strictly http/https links
  const withSafeLinks = escaped.replace(
    /\[([^\]]+)\]\(([^)]+)\)/g,
    (_m, label: string, rawUrl: string) => {
      try {
        const parsed = new URL(rawUrl.trim());
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          const safeHref = parsed.toString().replace(/"/g, '&quot;');
          return `<a href="${safeHref}" data-external-confirm="true" rel="noopener noreferrer">${label}</a>`;
        }
      } catch {
        // Non-URL / unsafe scheme falls through to plain span
      }
      return `<span>${label}</span>`;
    },
  );

  // Clean inline code spans after escaping
  return withSafeLinks.replace(/`([^`]+)`/g, '<code>$1</code>');
}

export function validateExternalLinkNavigation(
  rawUrl: string,
  userConfirmed: boolean,
): { allowed: boolean; url?: string; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { allowed: false, reason: 'Invalid URL syntax.' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return {
      allowed: false,
      reason: `Unsafe external URI scheme "${parsed.protocol}" refused.`,
    };
  }
  const hostLow = parsed.hostname.toLowerCase();
  if (
    hostLow === '169.254.169.254' ||
    hostLow === 'metadata.google.internal' ||
    hostLow === 'metadata.goog'
  ) {
    return {
      allowed: false,
      reason: `Refusing external navigation to cloud metadata endpoint "${hostLow}".`,
    };
  }
  if (!userConfirmed) {
    return {
      allowed: false,
      url: parsed.toString(),
      reason: 'Explicit user confirmation required before opening external links.',
    };
  }
  return {
    allowed: true,
    url: parsed.toString(),
    reason: 'User confirmed safe HTTP(S) external navigation.',
  };
}

/**
 * Restricted Desktop IPC Bridge forwarding all operations strictly through the authenticated
 * ShellGPTClient. Never exposes unrestricted shell commands or raw host filesystem access.
 */
export class DesktopIpcBridge {
  private readonly client: ShellGPTClient;
  private readonly state: DesktopWorkspaceState = {
    sidebarCollapsed: false,
    inspectorCollapsed: false,
    activeThemeId: 'ultimate-fusion',
  };

  constructor(client: ShellGPTClient, initialWorkspace?: string) {
    this.client = client;
    if (initialWorkspace) {
      this.state.selectedWorkspace = path.resolve(initialWorkspace);
    }
  }

  public getUiState(): DesktopWorkspaceState {
    return { ...this.state };
  }

  public toggleSidebar(): boolean {
    this.state.sidebarCollapsed = !this.state.sidebarCollapsed;
    return this.state.sidebarCollapsed;
  }

  public toggleInspector(): boolean {
    this.state.inspectorCollapsed = !this.state.inspectorCollapsed;
    return this.state.inspectorCollapsed;
  }

  public async invoke(rawEnvelope: unknown): Promise<unknown> {
    if (!rawEnvelope || typeof rawEnvelope !== 'object') {
      throw new Error('IPC_COMMAND_REJECTED: Payload must be an object.');
    }
    const rawCmd = String((rawEnvelope as Record<string, unknown>).command || '');
    if (!(ALLOWED_DESKTOP_IPC_COMMANDS as readonly string[]).includes(rawCmd)) {
      throw new Error(
        `IPC_COMMAND_REJECTED: Unrestricted or unknown command "${rawCmd}" is prohibited.`,
      );
    }
    const parsed = DesktopIpcEnvelopeSchema.parse(rawEnvelope);
    const args = parsed.args;

    switch (parsed.command) {
      case 'session.list':
        return this.client.listSessions();
      case 'session.create':
        return this.client.createSession({
          title: typeof args.title === 'string' ? args.title : undefined,
        });
      case 'session.resume': {
        const id = z.string().min(1).parse(args.sessionId);
        this.state.activeSessionId = id;
        return this.client.resumeSession(id);
      }
      case 'session.get': {
        const id = z.string().min(1).parse(args.sessionId);
        return this.client.getSession(id);
      }
      case 'prompt.submit': {
        const sid = z.string().min(1).parse(args.sessionId);
        const prompt = z.string().min(1).parse(args.prompt);
        return this.client.submitPrompt(sid, {
          prompt,
          idempotencyKey: typeof args.idempotencyKey === 'string' ? args.idempotencyKey : undefined,
          expectedRevision:
            typeof args.expectedRevision === 'number' ? args.expectedRevision : undefined,
          teamMode:
            typeof args.teamMode === 'string'
              ? z.enum(['solo', 'pair', 'full', 'review', 'redteam', 'auto']).parse(args.teamMode)
              : undefined,
        });
      }
      case 'task.cancel': {
        const taskId = z.string().min(1).parse(args.taskId);
        return this.client.cancelTask(taskId);
      }
      case 'team.control': {
        const action = z.enum(['pause', 'resume', 'reprioritize', 'modify', 'cancel']).parse(args.action);
        if (action === 'pause') return this.client.pauseTeam();
        if (action === 'resume') return this.client.resumeTeam();
        if (action === 'cancel') return this.client.cancelTeam();
        if (action === 'reprioritize') {
          return this.client.reprioritizeTask(
            z.string().min(1).parse(args.taskId),
            z.number().int().min(0).max(1000).parse(args.priority),
          );
        }
        return this.client.modifyTask(
          z.string().min(1).parse(args.taskId),
          z.string().min(1).parse(args.objective),
        );
      }
      case 'permission.resolve':
        return this.client.resolvePermission(
          z.string().min(1).parse(args.approvalId),
          z.boolean().parse(args.approved),
          typeof args.reason === 'string' ? args.reason : undefined,
        );
      case 'brain.switch':
        return this.client.switchBrain(
          z.enum(['auto', 'antigravity', 'codex', 'hermes', 'api', 'local', 'reset']).parse(args.brain),
          typeof args.modelOrProvider === 'string' ? args.modelOrProvider : undefined,
        );
      case 'models.list':
        return this.client.getModelStudio();
      case 'mcp.status':
        return this.client.getMcpStatus();
      case 'runtimes.status':
        return this.client.getRuntimes();
      case 'diff.inspect':
        return this.client.getDiff(typeof args.target === 'string' ? args.target : undefined);
      case 'themes.get': {
        const def = resolveThemeDefinition(this.state.activeThemeId);
        return { activeThemeId: def.id, catalog: Object.values(THEME_CATALOG), css: themeToCssVariables(def) };
      }
      case 'workspace.select': {
        const dirPath = path.resolve(z.string().min(1).parse(args.path));
        const approved = z.boolean().parse(args.approved);
        if (!approved) {
          throw new Error('Explicit user confirmation required to open workspace directory.');
        }
        if (dirPath === '/' || dirPath === path.parse(dirPath).root) {
          throw new Error('Refusing filesystem root selection as project workspace.');
        }
        if (/^\/(?:etc|bin|sbin|usr|proc|sys|dev)(?:$|\/)|\/(?:\.ssh|\.gnupg|\.aws)(?:$|\/)/i.test(dirPath)) {
          throw new Error(`Refusing protected system or credential directory as workspace: ${dirPath}`);
        }
        if (!fs.existsSync(dirPath) || fs.lstatSync(dirPath).isSymbolicLink() || !fs.statSync(dirPath).isDirectory()) {
          throw new Error(`Invalid or symlinked workspace path: ${dirPath}`);
        }
        this.state.selectedWorkspace = dirPath;
        return { selectedWorkspace: dirPath };
      }
      case 'externalLink.confirm':
        return validateExternalLinkNavigation(
          z.string().min(1).parse(args.url),
          Boolean(args.confirmed),
        );
    }
  }
}
