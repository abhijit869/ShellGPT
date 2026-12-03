import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { ShellGPTOrchestrator } from '../../packages/core/src/index.ts';
import { ShellGPTLocalService } from '../../packages/local-service/src/index.ts';
import { ShellGPTClient, ShellGPTClientError } from '../../packages/client-sdk/src/index.ts';
import {
  DesktopIpcBridge,
  sanitizeMarkdownToSafeHtml,
  validateExternalLinkNavigation,
} from '../../apps/desktop/src/index.ts';
import { ShellGPTVscodeExtension } from '../../apps/vscode/src/index.ts';

describe('ShellGPT V7 Red Team Round 4 Security Regression Suite', () => {
  it('SG-24: LocalService prevents cross-workspace task cancellation and enforces read-only guards + Host/Origin checks', async () => {
    const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'sgpt-rt4-a-'));
    const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'sgpt-rt4-b-'));
    const orchA = new ShellGPTOrchestrator(dirA);
    const orchB = new ShellGPTOrchestrator(dirB);
    const sessB = orchB.memory.createSession({ title: 'Workspace B' });
    orchB.memory.createTaskRecord({
      taskId: 'task_ws_b_only',
      sessionId: sessB.id,
      agentId: 'codex',
      objective: 'Protected task in B',
      initialState: 'QUEUED',
    });

    const svcA = new ShellGPTLocalService({
      orchestrator: orchA,
      port: 0,
      rateLimitPerMinute: 120,
    });
    const infoA = await svcA.start();

    try {
      const clientA = new ShellGPTClient({
        baseUrl: infoA.baseUrl,
        token: svcA.getAuthToken(),
        clientName: 'rt4-client',
      });

      // Unknown / cross-workspace taskId cannot be cancelled via svcA
      await assert.rejects(
        () => clientA.cancelTask('task_ws_b_only'),
        (err: unknown) => err instanceof ShellGPTClientError && err.statusCode === 404,
      );

      // Cross-workspace sessionId cannot list tasks via svcA
      await assert.rejects(
        () => clientA.listTasks(sessB.id),
        (err: unknown) => err instanceof ShellGPTClientError && err.statusCode === 404,
      );

      // read-only permission mode blocks team instruction tampering
      orchA.permissions.setMode('read-only');
      await assert.rejects(
        () => clientA.modifyTask('t_fake', 'Malicious overwrite'),
        (err: unknown) => err instanceof ShellGPTClientError && err.statusCode === 403,
      );

      // Host header mismatch (wrong port / spoofing) is rejected 403
      const badHostRes = await fetch(`${infoA.baseUrl}/api/v1/status`, {
        headers: {
          Authorization: `Bearer ${svcA.getAuthToken()}`,
          Origin: 'http://attacker.localhost:9999',
        },
      });
      assert.equal(badHostRes.status, 403);
    } finally {
      await svcA.stop();
      await orchA.shutdown();
      await orchB.shutdown();
      fs.rmSync(dirA, { recursive: true, force: true });
      fs.rmSync(dirB, { recursive: true, force: true });
    }
  });

  it('SG-25: DesktopIpcBridge refuses unrestricted OS commands, unsafe links, metadata URLs & sensitive workspace paths', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sgpt-rt4-sg25-'));
    const orch = new ShellGPTOrchestrator(dir);
    const svc = new ShellGPTLocalService({ orchestrator: orch, port: 0 });
    const info = await svc.start();
    try {
      const client = new ShellGPTClient({
        baseUrl: info.baseUrl,
        token: svc.getAuthToken(),
      });
      const bridge = new DesktopIpcBridge(client, dir);

      // Unrestricted OS shell/fs IPC command rejected cleanly
      await assert.rejects(
        () => bridge.invoke({ command: 'os.execShell', args: { cmd: 'cat /etc/passwd' } }),
        /IPC_COMMAND_REJECTED/i,
      );

      // Root & protected system/credential workspace selections rejected
      await assert.rejects(
        () => bridge.invoke({ command: 'workspace.select', args: { path: '/etc', approved: true } }),
        /protected system/i,
      );
      await assert.rejects(
        () => bridge.invoke({ command: 'workspace.select', args: { path: dir, approved: false } }),
        /Explicit user confirmation required/i,
      );

      // External navigation refuses non-HTTP schemes, metadata IPs, and unconfirmed clicks
      assert.equal(validateExternalLinkNavigation('javascript:alert(1)', true).allowed, false);
      assert.equal(validateExternalLinkNavigation('http://169.254.169.254/latest', true).allowed, false);
      assert.equal(validateExternalLinkNavigation('https://example.com', false).allowed, false);
      assert.equal(validateExternalLinkNavigation('https://example.com', true).allowed, true);

      // Markdown sanitizer neutralizes XSS payloads cleanly (escaped text, zero raw tags/schemes)
      const sanitized = sanitizeMarkdownToSafeHtml(
        '<img src=x onerror=alert(1)> [pwn](data:text/html,<script>1</script>) [evil](javascript:alert(1))',
      );
      assert.equal(sanitized.includes('<img'), false);
      assert.equal(sanitized.includes('<script'), false);
      assert.equal(sanitized.includes('data:text/html'), false);
      assert.equal(sanitized.includes('javascript:'), false);
      assert.ok(sanitized.includes('&lt;img'));
    } finally {
      await svc.stop();
      await orch.shutdown();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('SG-26: VS Code extension refuses untrusted workspaces and local service rate limits rapid bursts', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sgpt-rt4-sg26-'));
    const orch = new ShellGPTOrchestrator(dir);
    const svc = new ShellGPTLocalService({
      orchestrator: orch,
      port: 0,
      rateLimitPerMinute: 3,
      enableWebDashboard: true,
      webDashboardHtml: '<html></html>',
      webDashboardJs: '/* js */',
    });
    const info = await svc.start();
    try {
      // Referrer-Policy & Cache-Control present on dashboard
      const dashRes = await fetch(`${info.baseUrl}/`);
      assert.equal(dashRes.headers.get('referrer-policy'), 'no-referrer');
      assert.equal(dashRes.headers.get('cache-control'), 'no-store');

      // Burst exceeds rate limit (429)
      const r2 = await fetch(`${info.baseUrl}/api/v1/health`);
      const r3 = await fetch(`${info.baseUrl}/api/v1/health`);
      const r4 = await fetch(`${info.baseUrl}/api/v1/health`);
      assert.equal(r2.status, 200);
      assert.equal(r3.status, 200);
      assert.equal(r4.status, 429);

      // Untrusted VS Code workspace blocks chat, selection, diff review, and model switching
      const client = new ShellGPTClient({
        baseUrl: info.baseUrl,
        token: svc.getAuthToken(),
      });
      const ext = new ShellGPTVscodeExtension(client, {
        workspace: { isTrusted: false, workspaceFolders: [{ fsPath: dir }] },
        getActiveSelection: () => ({
          filePath: path.join(dir, 'a.ts'),
          selectedText: 'const x = 1;',
          startLine: 1,
          endLine: 1,
        }),
        getActiveDiagnostics: () => [],
        showInformationMessage: () => undefined,
        showWarningMessage: () => undefined,
        showErrorMessage: () => undefined,
      });
      for (const cmd of [
        'shellgpt.openChat',
        'shellgpt.fixSelection',
        'shellgpt.reviewChanges',
        'shellgpt.selectAgent',
      ] as const) {
        const res = await ext.executeCommand(cmd, 'codex');
        assert.equal(res.ok, false);
        assert.equal(res.detail, 'UNTRUSTED_WORKSPACE');
      }
    } finally {
      await svc.stop();
      await orch.shutdown();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
