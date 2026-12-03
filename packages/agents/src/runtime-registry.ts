import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as dns from 'node:dns/promises';
import { execFileSync } from 'node:child_process';
import semver from 'semver';
import writeFileAtomic from 'write-file-atomic';
import {
  buildScopedEnv,
  detectSandboxCapabilities,
  inspectExecutable,
  type ExecutableInspection,
  type SandboxCapabilityReport,
} from '@shellgpt/sandbox';
import type { PermissionEngine } from '@shellgpt/permissions';

export type SupportedRuntimeId = 'antigravity' | 'codex' | 'hermes' | 'claude' | 'rea';

export type RuntimeReadinessState =
  | 'NOT_INSTALLED'
  | 'BROKEN_INSTALLATION'
  | 'VERSION_UNSUPPORTED'
  | 'AUTH_REQUIRED'
  | 'NETWORK_BLOCKED'
  | 'SANDBOX_UNSUPPORTED'
  | 'CONFIG_REQUIRED'
  | 'READY_UNVERIFIED'
  | 'FIXTURE_VERIFIED'
  | 'LIVE_VERIFIED'
  | 'DEGRADED'
  | 'UNSUPPORTED'
  | 'DISABLED';

export interface RuntimeDimensions {
  binaryDiscovered: boolean;
  binaryExecutable: boolean;
  versionDetected: string | null;
  versionSupported: boolean;
  protocolCompatible: boolean;
  configurationAvailable: boolean;
  authenticationConfirmed: boolean;
  sandboxCompatible: boolean;
  networkAvailable: boolean;
  sessionCreationVerified: boolean;
  liveInferenceVerified: boolean;
  streamingVerified?: boolean;
  toolInvocationVerified: boolean;
  permissionEnforcementVerified?: boolean;
  cancellationVerified?: boolean;
  delegationVerified: boolean;
  sessionContinuationVerified?: boolean;
  certificationLevel?: 'NOT_CERTIFIED' | 'FIXTURE_VERIFIED' | 'LIVE_VERIFIED';
}

export interface RuntimeVerificationEvidence {
  runtimeId: SupportedRuntimeId;
  binaryPath: string;
  version: string | null;
  verifiedAt: string;
  protocol?: string;
  sessionId?: string;
  fixtureOnly?: boolean;
  sessionCreationVerified: boolean;
  liveInferenceVerified: boolean;
  streamingVerified?: boolean;
  toolInvocationVerified: boolean;
  permissionEnforcementVerified?: boolean;
  cancellationVerified?: boolean;
  delegationVerified: boolean;
  sessionContinuationVerified?: boolean;
  supportedCapabilities?: string[];
  actualTestResults?: Array<{
    check: string;
    status: 'PASS' | 'FAIL' | 'BLOCKED' | 'SKIPPED';
    detail: string;
    durationMs?: number;
  }>;
  remainingLimitations?: string[];
  testEnvironment?: {
    platform: string;
    arch: string;
    nodeVersion: string;
    container?: boolean;
    wsl?: boolean;
  };
  latencyMs?: number;
  detail: string;
}

export interface RuntimeCapabilityRecord {
  runtimeId: SupportedRuntimeId;
  displayName: string;
  enabled: boolean;
  state: RuntimeReadinessState;
  binaryPath?: string;
  resolvedPath?: string;
  symlinkTarget?: string;
  brokenSymlink: boolean;
  dimensions: RuntimeDimensions;
  availableModels: string[];
  capabilities: string[];
  diagnostic: string;
  remediation: string[];
  lastCheckedAt: string;
  verificationEvidence?: RuntimeVerificationEvidence;
}

export interface RuntimeProbeAdapter {
  runtimeId: SupportedRuntimeId;
  displayName: string;
  enabled: boolean;
  binaryHint: string;
  extraCandidates?: string[];
  minVersion?: string;
  requiresNetwork?: boolean;
  probe: () => Promise<{
    installed: boolean;
    authenticated: boolean;
    version?: string;
    binaryPath?: string;
    symlinkPresent?: boolean;
    symlinkTarget?: string;
    protocolCompatible: boolean;
    configurationAvailable: boolean;
    sandboxCompatible: boolean;
    availableModels: string[];
    capabilities: string[];
    diagnostic: string;
    remediation?: string[];
  }>;
}

const DEFAULT_CACHE_TTL_MS = 10_000;

/**
 * Classifies every supported external runtime independently across all 12 readiness
 * dimensions and 11 granular states. Never promotes a runtime to LIVE_VERIFIED merely
 * because its binary exists or `--version` succeeds.
 */
export class RuntimeCapabilityRegistry {
  private readonly workspaceDir: string;
  private readonly permissions?: PermissionEngine;
  private readonly probes = new Map<SupportedRuntimeId, RuntimeProbeAdapter>();
  private readonly verificationFile: string;
  private cachedSnapshot?: {
    timestampMs: number;
    sandbox: SandboxCapabilityReport;
    networkAvailable: boolean;
    records: RuntimeCapabilityRecord[];
  };

  constructor(
    workspaceDir: string,
    permissions?: PermissionEngine,
    adapters: RuntimeProbeAdapter[] = [],
  ) {
    this.workspaceDir = path.resolve(workspaceDir);
    this.permissions = permissions;
    this.verificationFile = path.join(this.workspaceDir, '.shellgpt', 'runtime-verifications.json');
    for (const adapter of adapters) {
      this.probes.set(adapter.runtimeId, adapter);
    }
  }

  public registerProbe(adapter: RuntimeProbeAdapter): void {
    this.probes.set(adapter.runtimeId, adapter);
    this.cachedSnapshot = undefined;
  }

  public invalidateCache(): void {
    this.cachedSnapshot = undefined;
  }

  private readVerifications(): Partial<Record<SupportedRuntimeId, RuntimeVerificationEvidence>> {
    try {
      if (!fs.existsSync(this.verificationFile)) return {};
      const st = fs.lstatSync(this.verificationFile);
      if (st.isSymbolicLink() || !st.isFile()) return {};
      const raw = fs.readFileSync(this.verificationFile, 'utf8');
      return JSON.parse(raw) as Partial<Record<SupportedRuntimeId, RuntimeVerificationEvidence>>;
    } catch {
      return {};
    }
  }

  /**
   * Records genuine live verification evidence after an actual runtime session/inference/tool check.
   */
  public recordLiveVerification(evidence: RuntimeVerificationEvidence): void {
    const dir = path.dirname(this.verificationFile);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const current = this.readVerifications();
    current[evidence.runtimeId] = evidence;
    writeFileAtomic.sync(this.verificationFile, JSON.stringify(current, null, 2) + '\n', {
      mode: 0o600,
    });
    this.cachedSnapshot = undefined;
  }

  private async checkNetworkReachability(probeDns = false): Promise<boolean> {
    if (this.permissions) {
      const net = this.permissions.getNetworkPolicy();
      if (net.policy === 'deny') return false;
      if (net.policy === 'allowlist' && net.allowedHosts.length === 0) return false;
    }
    if (!probeDns) {
      // Conservative fast check: inside sandbox containers without outbound DNS/network, probe quickly if requested;
      // otherwise infer from PermissionEngine policy + explicit probe.
      try {
        await Promise.race([
          dns.lookup('github.com'),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('dns timeout')), 800)),
        ]);
        return true;
      } catch {
        return false;
      }
    }
    try {
      await Promise.race([
        dns.lookup('github.com'),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('dns timeout')), 1200)),
      ]);
      return true;
    } catch {
      return false;
    }
  }

  private isVersionSupported(versionDetected: string | null, minVersion?: string): boolean {
    if (!versionDetected || versionDetected === 'unknown') return true;
    if (!minVersion) return true;
    const parsed = semver.coerce(versionDetected);
    const minParsed = semver.coerce(minVersion);
    if (!parsed || !minParsed) return true;
    return semver.gte(parsed, minParsed);
  }

  public classifyState(params: {
    enabled: boolean;
    inspection: ExecutableInspection;
    dimensions: RuntimeDimensions;
    degraded?: boolean;
    unsupported?: boolean;
    fixtureOnlyEvidence?: boolean;
  }): RuntimeReadinessState {
    if (!params.enabled) return 'DISABLED';
    if (params.unsupported) return 'UNSUPPORTED';
    const d = params.dimensions;
    if (params.inspection.brokenSymlink) return 'BROKEN_INSTALLATION';
    if (!d.binaryDiscovered) return 'NOT_INSTALLED';
    if (!d.binaryExecutable) return 'BROKEN_INSTALLATION';
    if (!d.versionSupported) return 'VERSION_UNSUPPORTED';
    if (!d.protocolCompatible) return 'DEGRADED';
    if (!d.configurationAvailable) return 'CONFIG_REQUIRED';
    if (!d.authenticationConfirmed) return 'AUTH_REQUIRED';
    if (!d.sandboxCompatible) return 'SANDBOX_UNSUPPORTED';
    if (!d.networkAvailable) return 'NETWORK_BLOCKED';
    if (params.degraded) return 'DEGRADED';
    if (!params.fixtureOnlyEvidence && d.sessionCreationVerified && d.liveInferenceVerified) {
      return 'LIVE_VERIFIED';
    }
    if (params.fixtureOnlyEvidence) {
      return 'FIXTURE_VERIFIED';
    }
    return 'READY_UNVERIFIED';
  }

  public async discover(
    options: { refresh?: boolean; ttlMs?: number; probeNetwork?: boolean } = {},
  ): Promise<{
    cached: boolean;
    checkedAt: string;
    sandbox: SandboxCapabilityReport;
    networkAvailable: boolean;
    runtimes: RuntimeCapabilityRecord[];
  }> {
    const ttlMs = options.ttlMs ?? DEFAULT_CACHE_TTL_MS;
    if (
      !options.refresh &&
      this.cachedSnapshot &&
      Date.now() - this.cachedSnapshot.timestampMs < ttlMs
    ) {
      return {
        cached: true,
        checkedAt: new Date(this.cachedSnapshot.timestampMs).toISOString(),
        sandbox: this.cachedSnapshot.sandbox,
        networkAvailable: this.cachedSnapshot.networkAvailable,
        runtimes: this.cachedSnapshot.records,
      };
    }

    const sandbox = detectSandboxCapabilities();
    const networkAvailable = await this.checkNetworkReachability(options.probeNetwork);
    const verifications = this.readVerifications();
    const nowIso = new Date().toISOString();

    const records: RuntimeCapabilityRecord[] = [];
    for (const adapter of this.probes.values()) {
      const inspection = inspectExecutable(adapter.binaryHint, adapter.extraCandidates ?? []);
      const probeRes = await adapter.probe();

      const versionDetected = probeRes.version || null;
      const versionSupported = this.isVersionSupported(versionDetected, adapter.minVersion);
      const binaryDiscovered = inspection.discovered || probeRes.installed;
      const binaryExecutable = inspection.discovered ? inspection.executable : probeRes.installed;
      const runtimeNetOk = adapter.requiresNetwork === false ? true : networkAvailable;

      const recorded = verifications[adapter.runtimeId];
      const evidenceMatchesBinary =
        Boolean(recorded) &&
        Boolean(recorded?.binaryPath) &&
        recorded!.binaryPath === (inspection.binaryPath || probeRes.binaryPath) &&
        (recorded!.version === versionDetected || !versionDetected);

      const sessionCreationVerified = evidenceMatchesBinary
        ? Boolean(recorded!.sessionCreationVerified)
        : false;
      const liveInferenceVerified = evidenceMatchesBinary
        ? Boolean(recorded!.liveInferenceVerified) && !recorded?.fixtureOnly
        : false;
      const fixtureOnlyEvidence = Boolean(evidenceMatchesBinary && recorded?.fixtureOnly);
      const certificationLevel: RuntimeDimensions['certificationLevel'] = liveInferenceVerified && sessionCreationVerified
        ? 'LIVE_VERIFIED'
        : fixtureOnlyEvidence
          ? 'FIXTURE_VERIFIED'
          : 'NOT_CERTIFIED';

      const dimensions: RuntimeDimensions = {
        binaryDiscovered,
        binaryExecutable,
        versionDetected,
        versionSupported,
        protocolCompatible: probeRes.protocolCompatible,
        configurationAvailable: probeRes.configurationAvailable,
        authenticationConfirmed: probeRes.authenticated,
        sandboxCompatible: probeRes.sandboxCompatible,
        networkAvailable: runtimeNetOk,
        sessionCreationVerified,
        liveInferenceVerified,
        streamingVerified: evidenceMatchesBinary ? Boolean(recorded!.streamingVerified) : false,
        toolInvocationVerified: evidenceMatchesBinary
          ? Boolean(recorded!.toolInvocationVerified)
          : false,
        permissionEnforcementVerified: evidenceMatchesBinary
          ? Boolean(recorded!.permissionEnforcementVerified)
          : false,
        cancellationVerified: evidenceMatchesBinary
          ? Boolean(recorded!.cancellationVerified)
          : false,
        delegationVerified: evidenceMatchesBinary
          ? Boolean(recorded!.delegationVerified)
          : false,
        sessionContinuationVerified: evidenceMatchesBinary
          ? Boolean(recorded!.sessionContinuationVerified)
          : false,
        certificationLevel,
      };

      const state = this.classifyState({
        enabled: adapter.enabled,
        inspection,
        dimensions,
        fixtureOnlyEvidence,
      });

      const remediation = [...(probeRes.remediation || [])];
      if (state === 'NOT_INSTALLED') {
        remediation.push(`Run \`shellgpt setup ${adapter.runtimeId} --dry-run\` for installation guidance.`);
      } else if (state === 'BROKEN_INSTALLATION') {
        remediation.push(
          inspection.brokenSymlink
            ? `Symlink ${inspection.binaryPath} -> ${inspection.symlinkTarget} is broken or unmounted in this container.`
            : `Ensure ${inspection.binaryPath || adapter.binaryHint} has valid execute permissions.`,
        );
      } else if (state === 'AUTH_REQUIRED') {
        remediation.push(`Authenticate ${adapter.displayName} in an authorized host terminal before running live tasks.`);
      } else if (state === 'NETWORK_BLOCKED') {
        remediation.push('Verify outbound network access or adjust ShellGPT networkPolicy in .shellgpt/config.yaml.');
      } else if (state === 'SANDBOX_UNSUPPORTED') {
        remediation.push('Run in a host terminal or writable runtime home directory compatible with sandbox isolation.');
      }

      records.push({
        runtimeId: adapter.runtimeId,
        displayName: adapter.displayName,
        enabled: adapter.enabled,
        state,
        binaryPath: inspection.binaryPath || probeRes.binaryPath,
        resolvedPath: inspection.resolvedPath,
        symlinkTarget: inspection.symlinkTarget || probeRes.symlinkTarget,
        brokenSymlink: inspection.brokenSymlink,
        dimensions,
        availableModels: probeRes.availableModels,
        capabilities: probeRes.capabilities,
        diagnostic: probeRes.diagnostic,
        remediation: Array.from(new Set(remediation)),
        lastCheckedAt: nowIso,
        verificationEvidence: evidenceMatchesBinary ? recorded : undefined,
      });
    }

    this.cachedSnapshot = {
      timestampMs: Date.now(),
      sandbox,
      networkAvailable,
      records,
    };

    return {
      cached: false,
      checkedAt: nowIso,
      sandbox,
      networkAvailable,
      runtimes: records,
    };
  }

  public async checkRuntime(
    runtimeId: SupportedRuntimeId,
    options: { refresh?: boolean; probeNetwork?: boolean } = {},
  ): Promise<RuntimeCapabilityRecord | undefined> {
    const res = await this.discover(options);
    return res.runtimes.find((r) => r.runtimeId === runtimeId);
  }

  /**
   * Probes an arbitrary binary in PATH safely for runtime diagnostics.
   */
  public probeGenericBinary(binary: string): { found: boolean; version?: string; path?: string } {
    const probed = inspectExecutable(binary);
    if (!probed.executable || !probed.binaryPath) return { found: false };
    try {
      const ver = execFileSync(probed.binaryPath, ['--version'], {
        env: buildScopedEnv(),
        encoding: 'utf8',
        timeout: 2500,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      return { found: true, version: ver, path: probed.binaryPath };
    } catch {
      return { found: true, path: probed.binaryPath };
    }
  }
}
