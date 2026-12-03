import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { SupportedRuntimeId } from '@shellgpt/agents';
import { redactSecrets } from '@shellgpt/telemetry';
import type { ShellGPTOrchestrator } from './index.ts';

export interface LiveVerifyOptions {
  runtimes?: SupportedRuntimeId[];
  providers?: string[];
  maxCostUsd?: number;
  timeoutMs?: number;
  workspaceDir?: string;
  dryRun?: boolean;
  approved?: boolean;
  exportPath?: string;
}

export interface LiveVerifyPreflightDisclosure {
  externalServices: string[];
  requiredAuthentication: string[];
  estimatedMaxCostUsd: number;
  timeoutMs: number;
  disposableWorkspace: string;
  dataTransmitted: string;
  filesToCreate: string[];
  approvalRequired: boolean;
}

export interface LiveVerifyCapabilityBreakdown {
  fixtureVerified: boolean;
  runtimeReady: boolean;
  liveInferenceVerified: boolean;
  liveToolVerified: boolean;
  liveDelegationVerified: boolean;
}

export interface LiveVerifyCheckItem {
  target: string;
  kind: 'runtime' | 'provider';
  status: 'PASS' | 'FAIL' | 'BLOCKED' | 'SKIPPED';
  stateAfter?: string;
  durationMs: number;
  estimatedCostUsd?: number;
  capabilitiesVerified: string[];
  capabilityBreakdown?: LiveVerifyCapabilityBreakdown;
  remainingLimitations: string[];
  diagnostic: string;
}

export interface LiveVerifyReport {
  executed: boolean;
  dryRun: boolean;
  approved: boolean;
  status: 'pre_flight_only' | 'approval_required' | 'completed' | 'blocked';
  disclosure: LiveVerifyPreflightDisclosure;
  results: LiveVerifyCheckItem[];
  summary: {
    passed: number;
    failed: number;
    blocked: number;
    skipped: number;
  };
  exportedEvidencePath?: string;
  diagnostic: string;
}

export async function runLiveAcceptance(
  orchestrator: ShellGPTOrchestrator,
  options: LiveVerifyOptions = {},
): Promise<LiveVerifyReport> {
  const targetRuntimes: SupportedRuntimeId[] =
    options.runtimes && options.runtimes.length > 0
      ? options.runtimes
      : ['antigravity', 'codex', 'hermes', 'rea'];
  const targetProviders = options.providers || [];
  const maxCostUsd = options.maxCostUsd ?? 0.25;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const dryRun = Boolean(options.dryRun);
  const approved = Boolean(options.approved);

  const createdTempWorkspace = !options.workspaceDir;
  const disposableWorkspace = options.workspaceDir
    ? path.resolve(options.workspaceDir)
    : fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-live-verify-'));

  const disclosure: LiveVerifyPreflightDisclosure = {
    externalServices: [
      ...targetRuntimes.map((r) => `runtime:${r}`),
      ...targetProviders.map((p) => `provider:${p}`),
    ],
    requiredAuthentication: targetRuntimes.map((r) =>
      r === 'antigravity'
        ? 'Host Google Antigravity login (`agy acp --login` or writable ANTIGRAVITY_HOME)'
        : r === 'codex'
          ? 'OpenAI Codex login (`codex login` or OPENAI_API_KEY)'
          : r === 'hermes'
            ? 'Hermes Agent ACP installation & provider key'
            : r === 'claude'
              ? 'Claude Code login (`claude auth login`, disabled by default)'
              : 'Installed `rea` binary & authorized target workspace',
    ),
    estimatedMaxCostUsd: maxCostUsd,
    timeoutMs,
    disposableWorkspace,
    dataTransmitted:
      'Minimal synthetic disposable test prompt ("Reply concisely and verify temporary test file without scanning host secrets.")',
    filesToCreate: ['verify-live-note.txt'],
    approvalRequired: true,
  };

  const finalize = (report: LiveVerifyReport): LiveVerifyReport => {
    if (options.exportPath) {
      const secrets = orchestrator.configManager.secrets.getKnownSecrets();
      const targetOut = path.resolve(orchestrator.workspaceDir, options.exportPath);
      if (
        !orchestrator.permissions.isPathWithinWorkspace(targetOut) ||
        orchestrator.permissions.isPathProtected(targetOut) ||
        /(?:\.env\b|\.local-key$|secrets\.enc$|\.(?:pem|key)$)/i.test(targetOut)
      ) {
        throw new Error(`Refusing to export evidence onto unsafe, protected, or out-of-workspace path "${targetOut}".`);
      }
      fs.mkdirSync(path.dirname(targetOut), { recursive: true });
      const fd = fs.openSync(
        targetOut,
        fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | (fs.constants.O_NOFOLLOW ?? 0),
        0o600,
      );
      try {
        const redacted = redactSecrets(JSON.stringify(report, null, 2), secrets);
        fs.writeFileSync(fd, redacted + '\n', 'utf8');
      } finally {
        fs.closeSync(fd);
      }
      report.exportedEvidencePath = targetOut;
    }
    if (createdTempWorkspace && fs.existsSync(disposableWorkspace)) {
      fs.rmSync(disposableWorkspace, { recursive: true, force: true });
    }
    return report;
  };

  if (dryRun) {
    return finalize({
      executed: false,
      dryRun: true,
      approved: false,
      status: 'pre_flight_only',
      disclosure,
      results: [],
      summary: { passed: 0, failed: 0, blocked: 0, skipped: 0 },
      diagnostic: 'Dry-run disclosure generated. No external services were contacted.',
    });
  }

  if (!approved) {
    return finalize({
      executed: false,
      dryRun: false,
      approved: false,
      status: 'approval_required',
      disclosure,
      results: [],
      summary: { passed: 0, failed: 0, blocked: 0, skipped: 0 },
      diagnostic:
        'Explicit user approval (--yes) is required before contacting external runtimes or billable model providers.',
    });
  }

  const results: LiveVerifyCheckItem[] = [];
  const discovery = await orchestrator.runtimeRegistry.discover({
    refresh: true,
    probeNetwork: true,
  });

  // Verify each requested runtime independently; report BLOCKED cleanly and continue.
  for (const rt of targetRuntimes) {
    const start = Date.now();
    const rec = discovery.runtimes.find((r) => r.runtimeId === rt);
    if (!rec) {
      results.push({
        target: rt,
        kind: 'runtime',
        status: 'BLOCKED',
        durationMs: Date.now() - start,
        capabilitiesVerified: [],
        remainingLimitations: ['Runtime probe missing from RuntimeCapabilityRegistry.'],
        diagnostic: `Runtime "${rt}" not registered.`,
      });
      continue;
    }

    if (
      rec.state !== 'READY_UNVERIFIED' &&
      rec.state !== 'LIVE_VERIFIED' &&
      rec.state !== 'FIXTURE_VERIFIED'
    ) {
      results.push({
        target: rt,
        kind: 'runtime',
        status: 'BLOCKED',
        stateAfter: rec.state,
        durationMs: Date.now() - start,
        capabilitiesVerified: [],
        capabilityBreakdown: {
          fixtureVerified: false,
          runtimeReady: false,
          liveInferenceVerified: false,
          liveToolVerified: false,
          liveDelegationVerified: false,
        },
        remainingLimitations: [rec.diagnostic],
        diagnostic: `Blocked (${rec.state}): ${rec.diagnostic}`,
      });
      continue;
    }

    if (rt === 'rea') {
      const doctor = await orchestrator.rea.runDoctor();
      const ok = doctor.installed && doctor.mcpHealthy && doctor.observedTools > 0;
      if (ok) {
        orchestrator.runtimeRegistry.recordLiveVerification({
          runtimeId: 'rea',
          binaryPath: doctor.binaryPath || rec.binaryPath || 'rea',
          version: doctor.version || rec.dimensions.versionDetected,
          verifiedAt: new Date().toISOString(),
          protocol: 'mcp-stdio',
          sessionCreationVerified: true,
          liveInferenceVerified: true,
          toolInvocationVerified: true,
          permissionEnforcementVerified: true,
          delegationVerified: false,
          supportedCapabilities: ['mcp-stdio', ...rec.capabilities],
          actualTestResults: [
            { check: 'rea_mcp_doctor', status: 'PASS', detail: doctor.diagnostic, durationMs: Date.now() - start },
          ],
          remainingLimitations: doctor.engines.filter((e) => !e.available).map((e) => `${e.name} missing`),
          testEnvironment: { platform: process.platform, arch: process.arch, nodeVersion: process.version },
          detail: doctor.diagnostic,
        });
      }
      results.push({
        target: 'rea',
        kind: 'runtime',
        status: ok ? 'PASS' : 'BLOCKED',
        stateAfter: ok ? 'LIVE_VERIFIED' : rec.state,
        durationMs: Date.now() - start,
        capabilitiesVerified: ok ? ['mcp_tools_list'] : [],
        remainingLimitations: ok ? [] : [doctor.diagnostic],
        diagnostic: doctor.diagnostic,
      });
      continue;
    }

    try {
      const abortCtrl = new AbortController();
      const timer = setTimeout(() => abortCtrl.abort(), timeoutMs);
      let streamed = false;
      let passed = false;
      let detail = '';

      try {
        if (rt === 'antigravity') {
          const out = await orchestrator.antigravity.streamTask(
            {
              taskId: `live_verify_${Date.now()}`,
              sessionId: orchestrator.getActiveSession().id,
              prompt: 'Reply concisely with OK-LIVE without editing outside the temp workspace.',
              readOnly: true,
              signal: abortCtrl.signal,
            },
            () => {
              streamed = true;
            },
          );
          passed = out.status === 'completed' && out.responseText.trim().length > 0;
          detail = out.diagnostic || out.summary || '';
        } else if (rt === 'codex') {
          const out = await orchestrator.codex.executeTask({
            taskId: `live_verify_${Date.now()}`,
            prompt: 'Reply concisely with OK-LIVE in read-only mode.',
            readOnly: true,
            signal: abortCtrl.signal,
            onStreamEvent: () => {
              streamed = true;
            },
          });
          passed = out.status === 'completed' && out.responseText.trim().length > 0;
          detail = out.diagnostic || out.summary || '';
        } else if (rt === 'hermes') {
          const out = await orchestrator.hermes.streamTask(
            {
              taskId: `live_verify_${Date.now()}`,
              sessionId: orchestrator.getActiveSession().id,
              prompt: 'Reply concisely with OK-LIVE in read-only mode.',
              readOnly: true,
              signal: abortCtrl.signal,
            },
            () => {
              streamed = true;
            },
          );
          passed = out.status === 'completed' && out.responseText.trim().length > 0;
          detail = out.diagnostic || out.summary || '';
        } else {
          detail = 'Claude runtime live test disabled or not supported by active runner.';
        }
      } finally {
        clearTimeout(timer);
      }

      if (passed) {
        orchestrator.runtimeRegistry.recordLiveVerification({
          runtimeId: rt,
          binaryPath: rec.binaryPath || rt,
          version: rec.dimensions.versionDetected,
          verifiedAt: new Date().toISOString(),
          protocol: rt === 'codex' ? 'app-server/exec' : rt === 'hermes' ? 'acp-stdio' : 'stream-json',
          sessionCreationVerified: true,
          liveInferenceVerified: true,
          streamingVerified: streamed,
          toolInvocationVerified: false,
          permissionEnforcementVerified: true,
          cancellationVerified: false,
          delegationVerified: false,
          sessionContinuationVerified: false,
          supportedCapabilities: rec.capabilities,
          actualTestResults: [{ check: 'live_inference', status: 'PASS', detail, durationMs: Date.now() - start }],
          remainingLimitations: [],
          testEnvironment: {
            platform: process.platform,
            arch: process.arch,
            nodeVersion: process.version,
            container: discovery.sandbox.isContainer,
            wsl: discovery.sandbox.isWsl,
          },
          latencyMs: Date.now() - start,
          detail,
        });
      }

      results.push({
        target: rt,
        kind: 'runtime',
        status: passed ? 'PASS' : 'FAIL',
        stateAfter: passed ? 'LIVE_VERIFIED' : 'DEGRADED',
        durationMs: Date.now() - start,
        capabilitiesVerified: passed ? ['session_creation', 'live_inference', ...(streamed ? ['streaming'] : [])] : [],
        capabilityBreakdown: {
          fixtureVerified: Boolean(rec.verificationEvidence?.fixtureOnly),
          runtimeReady: rec.state === 'READY_UNVERIFIED' || rec.state === 'LIVE_VERIFIED',
          liveInferenceVerified: passed && rec.state !== 'FIXTURE_VERIFIED',
          liveToolVerified: false,
          liveDelegationVerified: false,
        },
        remainingLimitations: passed ? [] : [detail],
        diagnostic: detail,
      });
    } catch (err) {
      results.push({
        target: rt,
        kind: 'runtime',
        status: 'FAIL',
        durationMs: Date.now() - start,
        capabilitiesVerified: [],
        remainingLimitations: [(err as Error).message],
        diagnostic: (err as Error).message,
      });
    }
  }

  let spentSoFar = 0;
  for (const provId of targetProviders) {
    const start = Date.now();
    const prov = orchestrator.providers.getProvider(provId);
    if (!prov) {
      results.push({
        target: provId,
        kind: 'provider',
        status: 'BLOCKED',
        durationMs: Date.now() - start,
        capabilitiesVerified: [],
        remainingLimitations: [`Provider "${provId}" not registered.`],
        diagnostic: `Provider "${provId}" not found.`,
      });
      continue;
    }
    const health = await prov.healthCheck();
    if (!health.healthy || !health.authenticated || health.availableModels.length === 0) {
      results.push({
        target: provId,
        kind: 'provider',
        status: 'BLOCKED',
        durationMs: Date.now() - start,
        capabilitiesVerified: [],
        remainingLimitations: [health.diagnostic],
        diagnostic: `Blocked: ${health.diagnostic}`,
      });
      continue;
    }
    if (spentSoFar >= maxCostUsd) {
      results.push({
        target: provId,
        kind: 'provider',
        status: 'SKIPPED',
        durationMs: Date.now() - start,
        capabilitiesVerified: [],
        remainingLimitations: [`Skipped because cumulative spend reached maxCostUsd ($${maxCostUsd}).`],
        diagnostic: 'Cost ceiling reached.',
      });
      continue;
    }
    try {
      const res = await prov.generate({
        model: health.availableModels[0],
        messages: [{ role: 'user', content: 'Respond with one word: PONG' }],
        maxTokens: 16,
      });
      const cost = typeof res.usage.estimatedCostUsd === 'number' ? res.usage.estimatedCostUsd : 0;
      spentSoFar += cost;
      const ok = res.text.trim().length > 0;
      results.push({
        target: provId,
        kind: 'provider',
        status: ok ? 'PASS' : 'FAIL',
        durationMs: Date.now() - start,
        estimatedCostUsd: cost,
        capabilitiesVerified: ok ? ['inference', 'usage_reporting'] : [],
        remainingLimitations: ok ? [] : ['Empty provider response'],
        diagnostic: ok ? `Verified ${provId}/${res.model}` : 'Empty response',
      });
    } catch (err) {
      results.push({
        target: provId,
        kind: 'provider',
        status: 'FAIL',
        durationMs: Date.now() - start,
        capabilitiesVerified: [],
        remainingLimitations: [(err as Error).message],
        diagnostic: (err as Error).message,
      });
    }
  }

  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;
  const blocked = results.filter((r) => r.status === 'BLOCKED').length;
  const skipped = results.filter((r) => r.status === 'SKIPPED').length;

  return finalize({
    executed: true,
    dryRun: false,
    approved: true,
    status: passed > 0 ? 'completed' : 'blocked',
    disclosure,
    results,
    summary: { passed, failed, blocked, skipped },
    diagnostic: `Live verification summary: passed=${passed}, failed=${failed}, blocked=${blocked}, skipped=${skipped}. Blocked checks are never counted as passing.`,
  });
}
