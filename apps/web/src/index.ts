import { resolveThemeDefinition, themeToCssVariables } from '@shellgpt/ui-theme';
import {
  ShellGPTLocalService,
  type LocalServiceOptions,
} from '@shellgpt/local-service';

export interface WebDashboardBundle {
  html: string;
  js: string;
  cssVariables: Record<string, string>;
}

export function renderWebDashboardAssets(themeId = 'ultimate-fusion'): WebDashboardBundle {
  const def = resolveThemeDefinition(themeId);
  const cssVariables = themeToCssVariables(def);
  const styleVars = Object.entries(cssVariables)
    .map(([k, v]) => `${k}:${v}`)
    .join(';');

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>ShellGPT Local Dashboard</title>
  <style>
    :root { ${styleVars}; }
    body { margin:0; font-family: ui-sans-serif, system-ui, sans-serif; background: var(--sgpt-bg); color: var(--sgpt-fg); }
    header { background: var(--sgpt-surface); border-bottom: 1px solid var(--sgpt-border); padding: 10px 16px; display:flex; justify-content:space-between; align-items:center; }
    .grid { display:grid; grid-template-columns: 1fr 1fr; gap:12px; padding:16px; }
    .card { background: var(--sgpt-surface); border:1px solid var(--sgpt-border); border-radius:6px; padding:12px; }
    pre { white-space: pre-wrap; font-family: ui-monospace, monospace; font-size:12px; }
  </style>
</head>
<body>
  <header>
    <strong>ShellGPT Local Control Plane (Loopback Only)</strong>
    <div><input id="sgpt-token" type="password" placeholder="Bearer token" /><button id="sgpt-connect">Connect</button></div>
  </header>
  <div class="grid">
    <section class="card"><h3>Conversations & Active Brain</h3><div id="sessions-box">Disconnected</div></section>
    <section class="card"><h3>Task DAG & Team Progress</h3><div id="dag-box">No tasks</div></section>
    <section class="card"><h3>Universal Model Studio & Providers</h3><div id="models-box">-</div></section>
    <section class="card"><h3>MCP, Runtimes, Logs & Verification</h3><div id="diag-box">-</div></section>
  </div>
  <script src="/app.js"></script>
</body>
</html>`;

  const js = `(() => {
  const tokenInput = document.getElementById('sgpt-token');
  const connectBtn = document.getElementById('sgpt-connect');
  let activeToken = '';
  async function api(path) {
    const res = await fetch(path, { headers: { Authorization: 'Bearer ' + activeToken } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }
  async function refreshAll() {
    const [status, sessions, tasks, models, mcp, usage] = await Promise.all([
      api('/api/v1/status'),
      api('/api/v1/sessions'),
      api('/api/v1/tasks'),
      api('/api/v1/models'),
      api('/api/v1/mcp'),
      api('/api/v1/usage'),
    ]);
    const list = Array.isArray(tasks.tasks) ? tasks.tasks : [];
    const done = list.filter((t) => t.state === 'COMPLETED').length;
    document.getElementById('sessions-box').textContent =
      'Brain=' + (status.route?.primaryBrain || 'none') + ' | Sessions=' + sessions.sessions.length;
    document.getElementById('dag-box').textContent =
      'Completed ' + done + '/' + list.length + ' task(s) | Team active=' + Boolean(tasks.teamStatus?.active);
    document.getElementById('models-box').textContent =
      'Model=' + models.activeModel + ' | Strategy=' + models.strategy + ' | Providers=' + models.providersHealth.length;
    document.getElementById('diag-box').textContent =
      'MCP=' + mcp.servers.length + ' | TotalTokens=' + (usage.totalTokens || 0);
  }
  connectBtn?.addEventListener('click', () => {
    activeToken = String(tokenInput?.value || '').trim();
    if (activeToken) { refreshAll().catch((e) => { document.getElementById('sessions-box').textContent = e.message; }); }
  });
})();`;

  return { html, js, cssVariables };
}

/**
 * Starts the optional loopback-only web dashboard bundled safely on ShellGPTLocalService.
 * Strictly binds `127.0.0.1` and never enables public/remote access by default.
 */
export function createLoopbackWebDashboardService(
  options: Omit<LocalServiceOptions, 'enableWebDashboard' | 'webDashboardHtml' | 'webDashboardJs'> & {
    themeId?: string;
  } = {},
): ShellGPTLocalService {
  const bundle = renderWebDashboardAssets(options.themeId || 'ultimate-fusion');
  return new ShellGPTLocalService({
    ...options,
    host: '127.0.0.1',
    enableWebDashboard: true,
    webDashboardHtml: bundle.html,
    webDashboardJs: bundle.js,
  });
}
