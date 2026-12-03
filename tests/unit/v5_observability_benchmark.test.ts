import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as http from 'node:http';
import { ShellGPTOrchestrator, runBenchmarks } from '../../packages/core/src/index.ts';
import { runCli } from '../../apps/cli/src/index.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('V5 Observability: component logs filtering, redacted diagnostics export, and opt-in OTLP traces', async () => {
  const dir = makeTempDir('sgpt-v5-obs-');
  const receivedOtlpPayloads: Array<{ resourceSpans?: unknown[] }> = [];

  const collector = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        receivedOtlpPayloads.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as { resourceSpans?: unknown[] });
      } catch {
        // Ignore parse failures
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"partialSuccess":{}}');
    });
  });

  await new Promise<void>((resolve) => collector.listen(0, '127.0.0.1', () => resolve()));
  const port = (collector.address() as { port: number }).port;

  try {
    const cfgPath = path.join(dir, 'config.yaml');
    // Plant sensitive .env file that must NEVER appear in diagnostics export
    fs.writeFileSync(path.join(dir, '.env'), 'SUPER_PRIVATE_ENV_TOKEN=env-leak-sentinel-987654\n', 'utf8');

    const orch = new ShellGPTOrchestrator(dir, cfgPath);
    orch.configManager.secrets.setSecret('LIVE_API_SECRET', 'sk-live-secret-sentinel-value-123456');

    // Verify OTLP is disabled by default
    orch.telemetry.recordSpan('disabled.span', { test: true });
    assert.equal(receivedOtlpPayloads.length, 0);

    // Emit agent & mcp logs with secrets embedded (should be redacted on write and filterable)
    orch.telemetry.log('info', 'agent:codex', 'Started run with bearer sk-live-secret-sentinel-value-123456');
    orch.telemetry.log('info', 'mcp:rea', 'Connected stdio bridge using Bearer abcd1234efgh5678ijkl');

    const agentCli = await runCli(['logs', 'agent', '--json', '--workspace', dir, '--config', cfgPath]);
    assert.equal(agentCli.exitCode, 0);
    const agentLogs = JSON.parse(agentCli.stdout) as Array<{ component: string; message: string }>;
    assert.ok(agentLogs.some((l) => l.component === 'agent:codex'));
    assert.equal(agentLogs.some((l) => l.component.startsWith('mcp:')), false);
    assert.equal(agentCli.stdout.includes('sk-live-secret-sentinel-value-123456'), false);

    const mcpCli = await runCli(['logs', 'mcp', '--json', '--workspace', dir, '--config', cfgPath]);
    const mcpLogs = JSON.parse(mcpCli.stdout) as Array<{ component: string }>;
    assert.ok(mcpLogs.some((l) => l.component === 'mcp:rea'));

    // Export redacted diagnostics bundle
    const exportPath = path.join(dir, 'out-diag.json');
    const diagCli = await runCli(['diagnostics', 'export', exportPath, '--json', '--workspace', dir, '--config', cfgPath]);
    assert.equal(diagCli.exitCode, 0);
    assert.ok(fs.existsSync(exportPath));
    const rawDiag = fs.readFileSync(exportPath, 'utf8');
    assert.equal(rawDiag.includes('sk-live-secret-sentinel-value-123456'), false);
    assert.equal(rawDiag.includes('env-leak-sentinel-987654'), false);
    const parsedDiag = JSON.parse(rawDiag) as { excludedSensitiveArtifacts?: string[] };
    assert.ok(parsedDiag.excludedSensitiveArtifacts?.includes('.shellgpt/.local-key'));

    // Enable opt-in OTLP exporter and verify HTTP span delivery
    orch.configManager.update((cfg) => {
      cfg.observability.otlpEnabled = true;
      cfg.observability.otlpEndpoint = `http://127.0.0.1:${port}/v1/traces`;
    });
    const span = orch.telemetry.recordSpan('v5.test.span', { component: 'telemetry', secretHint: 'sk-live-secret-sentinel-value-123456' });
    const flushRes = await orch.telemetry.flushOtlpSpans([span]);
    assert.equal(flushRes.sent, true);
    assert.equal(flushRes.statusCode, 200);
    assert.ok(receivedOtlpPayloads.length >= 1);
    assert.equal(JSON.stringify(receivedOtlpPayloads).includes('sk-live-secret-sentinel-value-123456'), false);

    await orch.shutdown();
  } finally {
    collector.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('V5 Benchmark: real wall-clock benchmark harness executes routing and CLI json checks', async () => {
  const report = await runBenchmarks({ category: 'routing' });
  assert.equal(report.category, 'routing');
  assert.ok(report.metrics.length >= 2);
  for (const m of report.metrics) {
    assert.ok(Number.isFinite(m.avgMs) && m.avgMs >= 0);
  }

  const cliRes = await runCli(['benchmark', 'routing', '--json']);
  assert.equal(cliRes.exitCode, 0);
  const parsed = JSON.parse(cliRes.stdout) as { metrics?: Array<{ name: string }> };
  assert.ok((parsed.metrics?.length || 0) >= 2);
});
