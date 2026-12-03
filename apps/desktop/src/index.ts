import { resolveThemeDefinition, themeToCssVariables } from '@shellgpt/ui-theme';

export * from './ipc-bridge.ts';

/**
 * Generates the ShellGPT Desktop HTML shell with left sidebar, center composer/diff workspace,
 * right DAG/runtime inspector, and bottom status bar backed by shared `@shellgpt/ui-theme` tokens.
 */
export function renderDesktopHtmlShell(themeId = 'ultimate-fusion'): string {
  const def = resolveThemeDefinition(themeId);
  const vars = themeToCssVariables(def);
  const styleVars = Object.entries(vars)
    .map(([k, v]) => `${k}:${v}`)
    .join(';');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>ShellGPT — Autonomous Engineering Environment</title>
  <style>
    :root { ${styleVars}; }
    body { margin:0; font-family: ui-sans-serif, system-ui, sans-serif; background: var(--sgpt-bg); color: var(--sgpt-fg); display:flex; flex-direction:column; height:100vh; }
    .shell-grid { flex:1; display:grid; grid-template-columns: 240px 1fr 300px; overflow:hidden; }
    aside, section, main { border-color: var(--sgpt-border); padding:12px; overflow:auto; }
    aside { background: var(--sgpt-surface); border-right: 1px solid var(--sgpt-border); }
    .inspector { background: var(--sgpt-surface); border-left: 1px solid var(--sgpt-border); }
    footer { background: var(--sgpt-surface); border-top: 1px solid var(--sgpt-border); padding:6px 12px; font-size:12px; display:flex; gap:16px; }
  </style>
</head>
<body>
  <div class="shell-grid">
    <aside id="left-sidebar" aria-label="Navigation">
      <strong>ShellGPT</strong>
      <ul><li>New Chat</li><li>Sessions</li><li>Projects</li><li>Agents</li><li>Models</li><li>Skills</li><li>MCP</li><li>Settings</li></ul>
    </aside>
    <main id="center-workspace" aria-label="Conversation">
      <div id="conversation-stream"></div>
      <div id="diff-preview"></div>
      <div id="permission-banner"></div>
      <div id="prompt-composer"></div>
    </main>
    <section class="inspector" id="right-inspector" aria-label="Inspector">
      <div>Primary Brain & Supporting Workers</div>
      <div>Task DAG & Real Completion Progress</div>
      <div>Changed Files & Verification Results</div>
      <div>Context Budget & Token Usage</div>
    </section>
  </div>
  <footer id="status-bar">
    <span>Provider</span><span>Model</span><span>Permission Mode</span><span>Git Branch</span><span>MCP Status</span><span>Running Tasks</span>
  </footer>
</body>
</html>`;
}
