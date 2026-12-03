import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { runtimeEnvironment } from '@shellgpt/config';
import { ModelRouter, type ModelCandidate } from '@shellgpt/router';
import { ShellGPTOrchestrator } from './index.ts';

export type BenchmarkCategory = 'all' | 'startup' | 'routing' | 'tools';

export interface BenchmarkMetric {
  name: string;
  category: Exclude<BenchmarkCategory, 'all'>;
  iterations: number;
  totalMs: number;
  avgMs: number;
  minMs: number;
  maxMs: number;
  unit: 'ms';
}

export interface BenchmarkReport {
  generatedAt: string;
  category: BenchmarkCategory;
  platform: string;
  arch: string;
  nodeVersion: string;
  measurementsNote: string;
  metrics: BenchmarkMetric[];
}

function measureSeries(
  name: string,
  category: Exclude<BenchmarkCategory, 'all'>,
  iterations: number,
  fn: (iter: number) => void,
): BenchmarkMetric {
  const samples: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    fn(i);
    samples.push(performance.now() - t0);
  }
  const totalMs = samples.reduce((a, b) => a + b, 0);
  return {
    name,
    category,
    iterations,
    totalMs: Number(totalMs.toFixed(3)),
    avgMs: Number((totalMs / samples.length).toFixed(3)),
    minMs: Number(Math.min(...samples).toFixed(3)),
    maxMs: Number(Math.max(...samples).toFixed(3)),
    unit: 'ms',
  };
}

async function measureSeriesAsync(
  name: string,
  category: Exclude<BenchmarkCategory, 'all'>,
  iterations: number,
  fn: (iter: number) => Promise<void>,
): Promise<BenchmarkMetric> {
  const samples: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    await fn(i);
    samples.push(performance.now() - t0);
  }
  const totalMs = samples.reduce((a, b) => a + b, 0);
  return {
    name,
    category,
    iterations,
    totalMs: Number(totalMs.toFixed(3)),
    avgMs: Number((totalMs / samples.length).toFixed(3)),
    minMs: Number(Math.min(...samples).toFixed(3)),
    maxMs: Number(Math.max(...samples).toFixed(3)),
    unit: 'ms',
  };
}

export async function runBenchmarks(options: {
  category?: BenchmarkCategory;
  cliEntryPath?: string;
} = {}): Promise<BenchmarkReport> {
  const category = options.category ?? 'all';
  const metrics: BenchmarkMetric[] = [];
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-bench-'));

  try {
    const wantStartup = category === 'all' || category === 'startup';
    const wantRouting = category === 'all' || category === 'routing';
    const wantTools = category === 'all' || category === 'tools';

    if (wantStartup) {
      const cliEntry =
        options.cliEntryPath ||
        path.resolve(import.meta.dirname, '../../..', 'bin/bootstrap.mjs');
      if (fs.existsSync(cliEntry)) {
        metrics.push(
          measureSeries('cli_subprocess_version', 'startup', 3, () => {
            execFileSync(process.execPath, ['--no-warnings', cliEntry, '--version'], {
              env: runtimeEnvironment(process.env),
              stdio: 'ignore',
            });
          }),
        );
      }

      metrics.push(
        await measureSeriesAsync('orchestrator_warm_init', 'startup', 3, async (i) => {
          const ws = path.join(tempRoot, `init_${i}`);
          fs.mkdirSync(ws, { recursive: true });
          const orch = new ShellGPTOrchestrator(ws, path.join(ws, 'config.yaml'));
          await orch.shutdown();
        }),
      );
    }

    if (wantRouting) {
      const router = new ModelRouter();
      const candidates: ModelCandidate[] = [
        {
          providerId: 'openai',
          model: 'gpt-4o',
          enabled: true,
          healthy: true,
          authenticated: true,
          authorized: true,
          revoked: false,
          expired: false,
          budgetExhausted: false,
          dataSharingAllowed: true,
          enforcesExecutionRestrictions: true,
          local: false,
          priority: 1,
          capabilities: ['streaming', 'tools', 'structured-output'],
          taskTypes: ['coding'],
          contextTokens: 128000,
          costPerMillion: 5,
          costMeasurement: 'configured',
          latencyMs: 120,
          latencyMeasurement: 'probe',
          healthScore: 100,
        },
        {
          providerId: 'ollama',
          model: 'qwen2.5-coder:7b',
          enabled: true,
          healthy: true,
          authenticated: true,
          authorized: true,
          revoked: false,
          expired: false,
          budgetExhausted: false,
          dataSharingAllowed: true,
          enforcesExecutionRestrictions: true,
          local: true,
          priority: 2,
          capabilities: ['streaming', 'tools'],
          taskTypes: ['coding'],
          contextTokens: 32768,
          costPerMillion: 0,
          costMeasurement: 'configured',
          latencyMs: 35,
          latencyMeasurement: 'probe',
          healthScore: 100,
        },
      ];
      metrics.push(
        measureSeries('model_router_select_500', 'routing', 5, () => {
          for (let j = 0; j < 500; j++) {
            router.select(candidates, {
              strategy: 'balanced',
              taskType: 'coding',
              requiredCapabilities: ['tools'],
            });
          }
        }),
      );

      const wsRoute = path.join(tempRoot, 'route_ws');
      fs.mkdirSync(wsRoute, { recursive: true });
      const routeOrch = new ShellGPTOrchestrator(wsRoute, path.join(wsRoute, 'config.yaml'));
      try {
        metrics.push(
          await measureSeriesAsync('orchestrator_resolve_route', 'routing', 3, async () => {
            await routeOrch.resolveRoute();
          }),
        );
      } finally {
        await routeOrch.shutdown();
      }
    }

    if (wantTools) {
      const wsTools = path.join(tempRoot, 'tools_ws');
      fs.mkdirSync(wsTools, { recursive: true });
      const toolsOrch = new ShellGPTOrchestrator(wsTools, path.join(wsTools, 'config.yaml'));
      toolsOrch.permissions.setMode('workspace-write');
      try {
        metrics.push(
          await measureSeriesAsync('sqlite_session_message_batch_25', 'tools', 5, async (iter) => {
            const sid = toolsOrch.getActiveSession().id;
            for (let m = 0; m < 25; m++) {
              toolsOrch.memory.addMessage({
                sessionId: sid,
                role: m % 2 === 0 ? 'user' : 'assistant',
                content: `Benchmark message ${iter}-${m}`,
              });
            }
            toolsOrch.memory.getMessages(sid, 25);
          }),
        );

        metrics.push(
          await measureSeriesAsync('toolkit_write_read_edit_cycle', 'tools', 10, async (iter) => {
            const rel = `bench_${iter}.ts`;
            await toolsOrch.toolkit.writeFile(rel, `export const v = ${iter};\n`, {
              actor: 'benchmark',
            });
            await toolsOrch.toolkit.readFile(rel, { actor: 'benchmark' });
            await toolsOrch.toolkit.editFile(rel, `= ${iter};`, `= ${iter + 1};`, {
              actor: 'benchmark',
            });
          }),
        );

        metrics.push(
          measureSeries('context_engine_build_envelope', 'tools', 10, () => {
            toolsOrch.contextEngine.buildEnvelope({
              sessionId: toolsOrch.getActiveSession().id,
              objective: 'Inspect benchmark workspace and verify type safety',
              projectInstructions: 'Follow AGENTS.md engineering rules.',
              maxContextTokens: 32000,
            });
          }),
        );
      } finally {
        await toolsOrch.shutdown();
      }
    }

    return {
      generatedAt: new Date().toISOString(),
      category,
      platform: process.platform,
      arch: process.arch,
      nodeVersion: process.version,
      measurementsNote: 'Reproducible local wall-clock measurements via perf_hooks inside isolated temporary directories.',
      metrics,
    };
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}
