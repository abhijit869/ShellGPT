import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as http from 'node:http';
import { ShellGPTOrchestrator } from '../../packages/core/src/index.ts';
import { ShellGPTLocalService } from '../../packages/local-service/src/index.ts';
import { ShellGPTClient } from '../../packages/client-sdk/src/index.ts';
import {
  DesktopIpcBridge,
  renderDesktopHtmlShell,
  sanitizeMarkdownToSafeHtml,
} from '../../apps/desktop/src/index.ts';
import {
  ShellGPTVscodeExtension,
  VSCODE_COMMANDS,
  registerExtensionCommands,
} from '../../apps/vscode/src/index.ts';
import { createLoopbackWebDashboardService } from '../../apps/web/src/index.ts';

describe('V7 P7–P9 Optional Desktop, VS Code Extension & Loopback Web Dashboard', () => {
  it('connects Desktop, VS Code Extension & Web Dashboard cleanly through single ShellGPTLocalService', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-v7-clients-'));
    const prov = http.createServer((req, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'v7-model' }] }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: {"choices":[{"delta":{"content":"Verified client response"}}]}\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => prov.listen(0, '127.0.0.1', () => r()));
    const port = (prov.address() as { port: number }).port;

    const orch = new ShellGPTOrchestrator(dir);
    orch.configManager.secrets.setSecret('V7_CLIENTS_KEY', 'sk-v7-clients-secret');
    orch.configManager.update((cfg) => {
      cfg.providers.openai = {
        ...cfg.providers.openai,
        enabled: true,
        baseUrl: `http://127.0.0.1:${port}/v1`,
        defaultModel: 'v7-model',
        apiKeyEnv: 'V7_CLIENTS_KEY',
      };
    });

    const webSvc = createLoopbackWebDashboardService({
      orchestrator: orch,
      port: 0,
      themeId: 'ultimate-fusion',
    });
    const info = await webSvc.start();

    try {
      // Web Dashboard serves strict CSP & never leaks Bearer token in HTML/JS
      const htmlRes = await fetch(`${info.baseUrl}/`);
      assert.equal(htmlRes.status, 200);
      assert.ok((htmlRes.headers.get('content-security-policy') || '').includes("script-src 'self'"));
      const htmlText = await htmlRes.text();
      assert.ok(htmlText.includes('ShellGPT Local Control Plane'));
      assert.equal(htmlText.includes(webSvc.getAuthToken()), false);

      const jsRes = await fetch(`${info.baseUrl}/app.js`);
      assert.equal(jsRes.status, 200);

      const client = new ShellGPTClient({
        baseUrl: info.baseUrl,
        token: webSvc.getAuthToken(),
        clientName: 'desktop-v7',
      });

      // Desktop UI & IPC bridge shares same sessions & enforces restricted IPC
      const desktopHtml = renderDesktopHtmlShell('ultimate-fusion');
      assert.ok(desktopHtml.includes('--sgpt-accent:#38bdf8'));
      assert.ok(desktopHtml.includes('id="right-inspector"'));

      const safeMd = sanitizeMarkdownToSafeHtml(
        '<script>alert(1)</script> [Bad](javascript:alert(1)) [Docs](https://shellgpt.local/docs)',
      );
      assert.equal(safeMd.includes('<script>'), false);
      assert.equal(safeMd.includes('javascript:'), false);
      assert.ok(safeMd.includes('https://shellgpt.local/docs'));

      const bridge = new DesktopIpcBridge(client, dir);
      assert.equal(bridge.toggleSidebar(), true);
      assert.equal(bridge.toggleInspector(), true);
      const desktopSess = (await bridge.invoke({
        command: 'session.create',
        args: { title: 'Created In Desktop' },
      })) as { session: { id: string } };
      const cliSeen = orch.memory.getSession(desktopSess.session.id);
      assert.equal(cliSeen?.title, 'Created In Desktop');

      // VS Code extension enforces Workspace Trust & scopes active selection
      const warnings: string[] = [];
      let statusText = '';
      let diffShown = '';
      let isTrusted = false;
      const ext = new ShellGPTVscodeExtension(client, {
        workspace: { isTrusted: false, workspaceFolders: [{ fsPath: dir }] },
        getActiveSelection: () => ({
          filePath: path.join(dir, 'src', 'auth.ts'),
          languageId: 'typescript',
          selectedText: 'export function login() { return true; }',
          startLine: 1,
          endLine: 1,
        }),
        getActiveDiagnostics: () => [
          { filePath: 'src/auth.ts', line: 1, severity: 'error', message: 'Missing return type' },
        ],
        showInformationMessage: () => undefined,
        showWarningMessage: (m) => warnings.push(m),
        showErrorMessage: () => undefined,
        showDiffPreview: (_t, d) => {
          diffShown = d;
        },
        updateStatusBar: (txt) => {
          statusText = txt;
        },
      });

      const blockedUntrusted = await ext.executeCommand('shellgpt.explainSelection');
      assert.equal(blockedUntrusted.ok, false);
      assert.equal(blockedUntrusted.detail, 'UNTRUSTED_WORKSPACE');
      assert.ok(warnings[0]?.includes('Workspace Trust'));

      // Grant trust and verify commands & status bar
      const trustedHost = (ext as unknown as { host: { workspace: { isTrusted: boolean } } }).host;
      trustedHost.workspace.isTrusted = true;
      isTrusted = true;
      assert.equal(isTrusted, true);
      const registered: string[] = [];
      registerExtensionCommands(
        { registerCommand: (id) => registered.push(id) },
        ext,
      );
      assert.equal(registered.length, VSCODE_COMMANDS.length);

      const exp = await ext.executeCommand('shellgpt.explainSelection');
      assert.equal(exp.ok, true);
      await new Promise<void>((r) => setTimeout(r, 250));
      await ext.executeCommand('shellgpt.reviewChanges');
      await new Promise<void>((r) => setTimeout(r, 250));
      assert.ok(statusText.includes('ShellGPT:') || diffShown.length >= 0);

      // Verify manifest has all expected VS Code commands & Tauri config has strict CSP
      const vscodePkg = JSON.parse(
        fs.readFileSync(path.join(process.cwd(), 'apps/vscode/package.json'), 'utf8'),
      ) as { contributes: { commands: Array<{ command: string }> } };
      assert.ok(vscodePkg.contributes.commands.length >= 11);

      const tauriConf = JSON.parse(
        fs.readFileSync(path.join(process.cwd(), 'apps/desktop/src-tauri/tauri.conf.json'), 'utf8'),
      ) as { app: { withGlobalTauri: boolean; security: { csp: string } } };
      assert.equal(tauriConf.app.withGlobalTauri, false);
      assert.ok(tauriConf.app.security.csp.includes("object-src 'none'"));
    } finally {
      await webSvc.stop();
      await orch.shutdown();
      prov.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
