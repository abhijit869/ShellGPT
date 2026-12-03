import * as path from 'node:path';
import type { ShellGPTClient } from '@shellgpt/client-sdk';

export interface VscodeSelectionSnippet {
  filePath: string;
  languageId?: string;
  selectedText: string;
  startLine: number;
  endLine: number;
}

export interface VscodeDiagnosticEntry {
  filePath: string;
  line: number;
  severity: 'error' | 'warning';
  message: string;
}

export interface VscodeHostAdapter {
  workspace: {
    isTrusted: boolean;
    workspaceFolders?: Array<{ fsPath: string }>;
  };
  getActiveSelection: () => VscodeSelectionSnippet | undefined;
  getActiveDiagnostics: () => VscodeDiagnosticEntry[];
  showInformationMessage: (msg: string) => void;
  showWarningMessage: (msg: string) => void;
  showErrorMessage: (msg: string) => void;
  showDiffPreview?: (title: string, diffText: string) => void;
  updateStatusBar?: (text: string, tooltip?: string) => void;
}

export const VSCODE_COMMANDS = [
  'shellgpt.openChat',
  'shellgpt.explainSelection',
  'shellgpt.fixSelection',
  'shellgpt.generateTests',
  'shellgpt.refactorSelection',
  'shellgpt.reviewChanges',
  'shellgpt.explainDiagnostics',
  'shellgpt.selectModel',
  'shellgpt.selectAgent',
  'shellgpt.resumeSession',
  'shellgpt.cancelTask',
] as const;

/**
 * Security-first ShellGPT VS Code Extension controller backed exclusively by the shared
 * ShellGPTClient. Enforces VS Code Workspace Trust and tight selection scoping.
 */
export class ShellGPTVscodeExtension {
  private readonly client: ShellGPTClient;
  private readonly host: VscodeHostAdapter;
  private activeSessionId?: string;
  private activeTaskId?: string;

  constructor(client: ShellGPTClient, host: VscodeHostAdapter) {
    this.client = client;
    this.host = host;
  }

  private assertTrustedWorkspace(): boolean {
    if (!this.host.workspace.isTrusted) {
      this.host.showWarningMessage(
        'ShellGPT blocked: Workspace is untrusted. Grant VS Code Workspace Trust before running AI agents or submitting workspace selections.',
      );
      return false;
    }
    return true;
  }

  private async ensureSession(): Promise<string> {
    if (this.activeSessionId) return this.activeSessionId;
    const list = await this.client.listSessions();
    if (list.activeSessionId) {
      this.activeSessionId = list.activeSessionId;
      return this.activeSessionId;
    }
    const created = await this.client.createSession({ title: 'VS Code Session' });
    this.activeSessionId = String(created.session.id);
    return this.activeSessionId;
  }

  private formatScopedSelectionPrompt(instruction: string, sel: VscodeSelectionSnippet): string {
    const root = this.host.workspace.workspaceFolders?.[0]?.fsPath;
    const relPath = root ? path.relative(root, sel.filePath) : path.basename(sel.filePath);
    // Scoped strictly to selected range — never dumps unrelated repository files
    const capped = sel.selectedText.slice(0, 16_000);
    return [
      instruction,
      `File: ${relPath} (lines ${sel.startLine}-${sel.endLine}, language=${sel.languageId || 'unknown'})`,
      '```',
      capped,
      '```',
    ].join('\n');
  }

  public async refreshStatusBar(): Promise<void> {
    if (!this.host.workspace.isTrusted) {
      this.host.updateStatusBar?.('ShellGPT: Restricted (Untrusted)', 'Workspace Trust required');
      return;
    }
    try {
      const status = (await this.client.getStatus()) as {
        route?: { primaryBrain?: string; activeModel?: string };
      };
      this.host.updateStatusBar?.(
        `ShellGPT: ${status.route?.primaryBrain || 'auto'} (${status.route?.activeModel || 'default'})`,
        'Click to open ShellGPT Chat',
      );
    } catch {
      this.host.updateStatusBar?.('ShellGPT: Offline', 'Start `shellgpt service start`');
    }
  }

  public async executeCommand(
    commandId: (typeof VSCODE_COMMANDS)[number],
    arg?: unknown,
  ): Promise<{ ok: boolean; taskId?: string; sessionId?: string; detail?: string }> {
    if (!this.assertTrustedWorkspace()) {
      return { ok: false, detail: 'UNTRUSTED_WORKSPACE' };
    }

    if (commandId === 'shellgpt.openChat') {
      const sid = await this.ensureSession();
      const prompt = typeof arg === 'string' && arg.trim() ? arg.trim() : undefined;
      if (prompt) {
        const sub = await this.client.submitPrompt(sid, { prompt });
        this.activeTaskId = sub.taskId;
        return { ok: true, taskId: sub.taskId, sessionId: sid, detail: 'Submitted chat prompt.' };
      }
      await this.refreshStatusBar();
      return { ok: true, sessionId: sid, detail: 'Chat session ready.' };
    }

    if (
      commandId === 'shellgpt.explainSelection' ||
      commandId === 'shellgpt.fixSelection' ||
      commandId === 'shellgpt.generateTests' ||
      commandId === 'shellgpt.refactorSelection'
    ) {
      const sel = this.host.getActiveSelection();
      if (!sel || !sel.selectedText.trim()) {
        this.host.showInformationMessage('Select code in the active editor first.');
        return { ok: false, detail: 'NO_SELECTION' };
      }
      const actionMap: Record<string, { label: string; mode: 'ask' | 'edit' }> = {
        'shellgpt.explainSelection': { label: 'Explain only the following selected code concisely:', mode: 'ask' },
        'shellgpt.fixSelection': { label: 'Identify bugs and propose a minimal patch for the selected code:', mode: 'edit' },
        'shellgpt.generateTests': { label: 'Generate deterministic unit tests covering the selected code:', mode: 'edit' },
        'shellgpt.refactorSelection': { label: 'Refactor the selected code cleanly preserving behavior:', mode: 'edit' },
      };
      const spec = actionMap[commandId];
      const sid = await this.ensureSession();
      const sub = await this.client.submitPrompt(sid, {
        prompt: this.formatScopedSelectionPrompt(spec.label, sel),
        mode: spec.mode,
      });
      this.activeTaskId = sub.taskId;
      return { ok: true, taskId: sub.taskId, sessionId: sid };
    }

    if (commandId === 'shellgpt.explainDiagnostics') {
      const diags = this.host.getActiveDiagnostics().slice(0, 20);
      if (diags.length === 0) {
        this.host.showInformationMessage('No active compiler or lint errors detected.');
        return { ok: false, detail: 'NO_DIAGNOSTICS' };
      }
      const sid = await this.ensureSession();
      const summary = diags.map((d) => `${d.filePath}:${d.line} [${d.severity}] ${d.message}`).join('\n');
      const sub = await this.client.submitPrompt(sid, {
        prompt: `Explain root cause and remediation for these compiler diagnostics:\n${summary}`,
        mode: 'ask',
      });
      this.activeTaskId = sub.taskId;
      return { ok: true, taskId: sub.taskId, sessionId: sid };
    }

    if (commandId === 'shellgpt.reviewChanges') {
      const diffData = await this.client.getDiff();
      this.host.showDiffPreview?.('ShellGPT Workspace Diff Preview', diffData.diff || '(clean working tree)');
      const sid = await this.ensureSession();
      const sub = await this.client.submitPrompt(sid, {
        prompt: `Review current workspace git diff (diff bytes=${diffData.diff.length}) for correctness and security risks.`,
        mode: 'review',
      });
      this.activeTaskId = sub.taskId;
      return { ok: true, taskId: sub.taskId, sessionId: sid };
    }

    if (commandId === 'shellgpt.selectModel') {
      const model = typeof arg === 'string' && arg.trim() ? arg.trim() : '';
      if (!model) return { ok: false, detail: 'MODEL_REQUIRED' };
      await this.client.setModel(model);
      await this.refreshStatusBar();
      return { ok: true, detail: `Selected model ${model}` };
    }

    if (commandId === 'shellgpt.selectAgent') {
      const brain = typeof arg === 'string' ? arg.trim() : '';
      if (!['auto', 'antigravity', 'codex', 'hermes', 'api', 'local', 'reset'].includes(brain)) {
        return { ok: false, detail: 'INVALID_AGENT' };
      }
      await this.client.switchBrain(brain as 'auto' | 'antigravity' | 'codex' | 'hermes' | 'api' | 'local' | 'reset');
      await this.refreshStatusBar();
      return { ok: true, detail: `Switched primary brain to ${brain}` };
    }

    if (commandId === 'shellgpt.resumeSession') {
      const sid = typeof arg === 'string' ? arg.trim() : '';
      if (!sid) return { ok: false, detail: 'SESSION_ID_REQUIRED' };
      await this.client.resumeSession(sid);
      this.activeSessionId = sid;
      return { ok: true, sessionId: sid };
    }

    if (commandId === 'shellgpt.cancelTask') {
      const targetTask = typeof arg === 'string' && arg.trim() ? arg.trim() : this.activeTaskId;
      if (!targetTask) return { ok: false, detail: 'NO_ACTIVE_TASK' };
      const res = await this.client.cancelTask(targetTask);
      return { ok: true, taskId: targetTask, detail: `Cancelled=${res.cancelled}` };
    }

    return { ok: false, detail: 'UNKNOWN_COMMAND' };
  }
}

export function registerExtensionCommands(
  registry: { registerCommand: (id: string, handler: (...args: unknown[]) => unknown) => void },
  extension: ShellGPTVscodeExtension,
): void {
  for (const cmdId of VSCODE_COMMANDS) {
    registry.registerCommand(cmdId, (arg?: unknown) => extension.executeCommand(cmdId, arg));
  }
}
