import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as dns from 'node:dns/promises';
import { execFileSync } from 'node:child_process';
import {
  buildScopedEnv,
  detectSandboxCapabilities,
  inspectExecutable,
  runSandboxedProcess,
} from '@shellgpt/sandbox';
import type { PermissionMode } from '@shellgpt/config';
import type { PermissionEngine } from '@shellgpt/permissions';
import type {
  SupportedRuntimeId,
  RuntimeCapabilityRegistry,
  RuntimeCapabilityRecord,
} from './runtime-registry.ts';

export type HostEnvironmentKind =
  | 'windows'
  | 'linux'
  | 'macos'
  | 'wsl'
  | 'docker'
  | 'github-codespaces'
  | 'restricted-container'
  | 'other';

export interface HostEnvironmentProfile {
  os: 'windows' | 'linux' | 'macos' | 'other';
  environmentKind: HostEnvironmentKind;
  arch: string;
  nodeVersion: string;
  pythonVersion: string | null;
  gitVersion: string | null;
  packageManagers: Array<{ name: string; path: string }>;
  searchPaths: string[];
  writableDirs: {
    workspace: boolean;
    home: boolean;
    localBin: boolean;
    shellgptWorkspace: boolean;
    shellgptHome: boolean;
  };
  sandbox: ReturnType<typeof detectSandboxCapabilities>;
  network: {
    policy: string;
    reachable: boolean;
    detail: string;
  };
  permissionMode: PermissionMode;
  dependencies: {
    node22Plus: boolean;
    python3: boolean;
    git: boolean;
    objdump: boolean;
    gdb: boolean;
    rizin: boolean;
    ghidra: boolean;
  };
}

export interface SetupCommandStep {
  command: string;
  args: string[];
  description: string;
  requiresApproval: boolean;
  risk: 'medium' | 'high';
}

export interface SetupPlan {
  target: SupportedRuntimeId | 'all';
  dryRun: boolean;
  environment: HostEnvironmentProfile;
  canInstallLocally: boolean;
  blockerReasons: string[];
  officialSourceUrl: string;
  packageSourceVerification: string;
  proposedCommands: SetupCommandStep[];
  hostSideInstructions: string[];
  subPlans?: SetupPlan[];
}

export interface SetupExecutionResult {
  target: SupportedRuntimeId | 'all';
  dryRun: boolean;
  executed: boolean;
  approved: boolean;
  status: 'planned' | 'installed' | 'blocked' | 'denied';
  plan: SetupPlan;
  outputs: Array<{ command: string; exitCode: number | null; stdout: string; stderr: string }>;
  diagnostic: string;
}

const RUNTIME_INSTALL_SPECS: Record<
  SupportedRuntimeId,
  {
    officialUrl: string;
    sourceVerification: string;
    buildCommands: (env: HostEnvironmentProfile) => SetupCommandStep[];
    hostInstructions: (env: HostEnvironmentProfile) => string[];
  }
> = {
  antigravity: {
    officialUrl: 'https://antigravity.google/docs/sdk/overview',
    sourceVerification: 'Official Google Antigravity CLI (`agy`) & `google-antigravity` package metadata',
    buildCommands: () => {
      const agy = inspectExecutable(process.env.ANTIGRAVITY_BIN || 'agy', [
        '/home/codespace/.local/bin/agy',
        '/usr/local/bin/agy',
      ]);
      if (!agy.executable || !agy.binaryPath) return [];
      return [
        {
          command: agy.binaryPath,
          args: ['acp', '--login'],
          description: 'Run official interactive Google Antigravity terminal login',
          requiresApproval: true,
          risk: 'medium',
        },
      ];
    },
    hostInstructions: (env) => {
      const osHint =
        env.os === 'windows'
          ? '1. Install Google Antigravity CLI on Windows via https://antigravity.google/docs/sdk/overview (PowerShell / winget / official installer).'
          : env.os === 'macos'
            ? '1. Install Google Antigravity CLI on macOS via https://antigravity.google/docs/sdk/overview.'
            : '1. Install Google Antigravity CLI on your host machine via https://antigravity.google/docs/sdk/overview.';
      return [
        osHint,
        env.sandbox.readOnlyHomeSubdirs.includes('.gemini/antigravity-cli')
          ? '2. In restricted containers where ~/.gemini/antigravity-cli is read-only, authenticate in an interactive host terminal or set ANTIGRAVITY_HOME to a writable directory.'
          : '2. Authenticate on the host with `agy acp --login` and verify models via `agy models`.',
        '3. Verify readiness with `./bin/shellgpt runtime check antigravity --json`.',
      ];
    },
  },
  codex: {
    officialUrl: 'https://developers.openai.com/codex',
    sourceVerification: 'Official npm package `@openai/codex` from registry.npmjs.org',
    buildCommands: (env) => {
      const npmBin = env.packageManagers.find((m) => m.name === 'npm');
      return npmBin
        ? [
            {
              command: npmBin.path,
              args: ['install', '-g', '@openai/codex'],
              description: 'Install official OpenAI Codex CLI from npm registry',
              requiresApproval: true,
              risk: 'high',
            },
          ]
        : [];
    },
    hostInstructions: (env) => [
      env.os === 'macos'
        ? '1. Install OpenAI Codex CLI on macOS: `npm install -g @openai/codex` (or `brew install --cask codex`).'
        : env.os === 'windows'
          ? '1. Install OpenAI Codex CLI on Windows PowerShell/WSL: `npm install -g @openai/codex`.'
          : '1. Install OpenAI Codex CLI on your host: `npm install -g @openai/codex`.',
      '2. Authenticate with `codex login` (or configure `OPENAI_API_KEY` via `shellgpt secret set`).',
      ...(env.environmentKind === 'github-codespaces' || env.environmentKind === 'restricted-container' || env.environmentKind === 'docker'
        ? ['3. If running inside a container where `~/.local/bin/codex` is a symlink to an unmounted host directory, run ShellGPT in the host terminal or install `@openai/codex` directly inside the container.']
        : []),
      '4. Verify readiness with `./bin/shellgpt runtime check codex --json`.',
    ],
  },
  hermes: {
    officialUrl: 'https://hermes-agent.nousresearch.com/docs/',
    sourceVerification: 'Official NousResearch `hermes-agent` GitHub release / PyPI distribution (`uv` / `pipx`)',
    buildCommands: (env) => {
      const uvBin = env.packageManagers.find((m) => m.name === 'uv');
      const pipxBin = env.packageManagers.find((m) => m.name === 'pipx');
      if (uvBin) {
        return [
          {
            command: uvBin.path,
            args: ['tool', 'install', 'hermes-agent'],
            description: 'Install Hermes Agent CLI via uv tool from verified PyPI source',
            requiresApproval: true,
            risk: 'high',
          },
        ];
      }
      if (pipxBin) {
        return [
          {
            command: pipxBin.path,
            args: ['install', 'hermes-agent'],
            description: 'Install Hermes Agent CLI via pipx',
            requiresApproval: true,
            risk: 'high',
          },
        ];
      }
      return [];
    },
    hostInstructions: () => [
      '1. Install Hermes Agent on your host via official docs (https://hermes-agent.nousresearch.com/docs/) using `uv tool install hermes-agent` or `pipx install hermes-agent`.',
      '2. Configure `$HERMES_HOME` and verify `hermes acp` starts cleanly.',
      '3. Safely import non-secret Hermes configs/skills into ShellGPT with `./bin/shellgpt import hermes --dry-run`.',
      '4. Verify readiness with `./bin/shellgpt runtime check hermes --json`.',
    ],
  },
  claude: {
    officialUrl: 'https://code.claude.com/docs/en/cli-reference',
    sourceVerification: 'Optional `@anthropic-ai/claude-code` npm package (disabled by default)',
    buildCommands: (env) => {
      const npmBin = env.packageManagers.find((m) => m.name === 'npm');
      return npmBin
        ? [
            {
              command: npmBin.path,
              args: ['install', '-g', '@anthropic-ai/claude-code'],
              description: 'Install optional Claude Code CLI from npm registry',
              requiresApproval: true,
              risk: 'high',
            },
          ]
        : [];
    },
    hostInstructions: () => [
      '1. Optional: install Claude Code CLI via `npm install -g @anthropic-ai/claude-code`.',
      '2. Note: Claude runtime remains disabled by default; ShellGPT works fully without Claude authentication.',
      '3. To enable the optional adapter after installing, set `agents.claude.enabled: true` in `.shellgpt/config.yaml` and run `claude auth login`.',
    ],
  },
  rea: {
    officialUrl: 'https://github.com/morluto/rea',
    sourceVerification: 'Official `rea-agents` npm package (morluto/rea) over MCP stdio boundary',
    buildCommands: (env) => {
      const npmBin = env.packageManagers.find((m) => m.name === 'npm');
      return npmBin
        ? [
            {
              command: npmBin.path,
              args: ['install', '-g', 'rea-agents'],
              description: 'Install official REA (`rea-agents`) CLI & MCP server from npm registry',
              requiresApproval: true,
              risk: 'high',
            },
          ]
        : [];
    },
    hostInstructions: () => [
      '1. Install REA on your host: `npm install -g rea-agents` (or build from https://github.com/morluto/rea).',
      '2. Install only the RE analysis engines required for your authorized workflows (e.g., `objdump`, `gdb`, `rizin`, or `GHIDRA_INSTALL_DIR`).',
      '3. Inspect and approve the REA MCP server before running analysis (`./bin/shellgpt rea doctor`).',
    ],
  },
};

function isDirWritable(target: string): boolean {
  try {
    let cur = path.resolve(target);
    while (!fs.existsSync(cur)) {
      const parent = path.dirname(cur);
      if (parent === cur) return false;
      cur = parent;
    }
    fs.accessSync(cur, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function getVersionLine(bin: string, args: string[]): string | null {
  const probed = inspectExecutable(bin);
  if (!probed.executable || !probed.binaryPath) return null;
  try {
    return execFileSync(probed.binaryPath, args, {
      env: buildScopedEnv(),
      encoding: 'utf8',
      timeout: 2500,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .trim()
      .split(/\r?\n/)[0];
  } catch {
    return null;
  }
}

/**
 * Host-aware runtime installation planner and guarded setup executor.
 * Never executes downloaded shell scripts silently or bypasses container boundaries.
 */
export class SetupManager {
  private readonly workspaceDir: string;
  private readonly permissions?: PermissionEngine;

  constructor(workspaceDir: string, permissions?: PermissionEngine) {
    this.workspaceDir = path.resolve(workspaceDir);
    this.permissions = permissions;
  }

  public async detectEnvironment(
    options: { probeNetwork?: boolean } = {},
  ): Promise<HostEnvironmentProfile> {
    const sandbox = detectSandboxCapabilities();
    const osName: HostEnvironmentProfile['os'] =
      process.platform === 'win32'
        ? 'windows'
        : process.platform === 'darwin'
          ? 'macos'
          : process.platform === 'linux'
            ? 'linux'
            : 'other';

    let environmentKind: HostEnvironmentKind = osName;
    if (sandbox.isCodespaces) {
      environmentKind = 'github-codespaces';
    } else if (sandbox.isContainer) {
      environmentKind =
        sandbox.readOnlyHomeSubdirs.length > 0 ? 'restricted-container' : 'docker';
    } else if (sandbox.isWsl) {
      environmentKind = 'wsl';
    }

    const mgrNames = [
      'npm',
      'pnpm',
      'yarn',
      'pip',
      'pip3',
      'uv',
      'pipx',
      'brew',
      'apt-get',
      'dnf',
      'pacman',
      'winget',
      'choco',
      'scoop',
      'cargo',
    ];
    const packageManagers: Array<{ name: string; path: string }> = [];
    for (const name of mgrNames) {
      const probed = inspectExecutable(name);
      if (probed.executable && probed.binaryPath) {
        packageManagers.push({ name, path: probed.binaryPath });
      }
    }

    const searchPaths = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
    const home = os.homedir();
    const writableDirs = {
      workspace: isDirWritable(this.workspaceDir),
      home: isDirWritable(home),
      localBin: isDirWritable(path.join(home, '.local', 'bin')),
      shellgptWorkspace: isDirWritable(path.join(this.workspaceDir, '.shellgpt')),
      shellgptHome: isDirWritable(path.join(home, '.shellgpt')),
    };

    const netPolicy = this.permissions?.getNetworkPolicy().policy || 'allow';
    let reachable = false;
    let netDetail = `Network policy is "${netPolicy}"`;
    if (netPolicy === 'deny') {
      netDetail = 'Outbound network access is denied by active PermissionEngine policy.';
    } else if (options.probeNetwork !== false) {
      try {
        await Promise.race([
          dns.lookup('registry.npmjs.org'),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 1000)),
        ]);
        reachable = true;
        netDetail = 'Outbound DNS resolution to registry.npmjs.org succeeded.';
      } catch {
        reachable = false;
        netDetail = 'Outbound network/DNS unavailable in current sandbox or offline environment.';
      }
    }

    const nodeMajor = Number(process.versions.node.split('.')[0] || 0);
    const pythonVersion = getVersionLine('python3', ['--version']);
    const gitVersion = getVersionLine('git', ['--version']);
    const ghidraDir = process.env.GHIDRA_INSTALL_DIR || '';

    return {
      os: osName,
      environmentKind,
      arch: process.arch,
      nodeVersion: process.version,
      pythonVersion,
      gitVersion,
      packageManagers,
      searchPaths,
      writableDirs,
      sandbox,
      network: {
        policy: netPolicy,
        reachable,
        detail: netDetail,
      },
      permissionMode: this.permissions?.getMode() || 'ask',
      dependencies: {
        node22Plus: nodeMajor >= 22,
        python3: Boolean(pythonVersion),
        git: Boolean(gitVersion),
        objdump: inspectExecutable('objdump').executable,
        gdb: inspectExecutable('gdb').executable,
        rizin: inspectExecutable('rizin').executable || inspectExecutable('rz-bin').executable,
        ghidra: Boolean(ghidraDir && fs.existsSync(ghidraDir)),
      },
    };
  }

  public async planSetup(
    target: SupportedRuntimeId | 'all' = 'all',
    options: { dryRun?: boolean; probeNetwork?: boolean } = {},
  ): Promise<SetupPlan> {
    const env = await this.detectEnvironment({ probeNetwork: options.probeNetwork });
    const dryRun = Boolean(options.dryRun);

    if (target === 'all') {
      const targets: SupportedRuntimeId[] = ['antigravity', 'codex', 'hermes', 'claude', 'rea'];
      const subPlans = await Promise.all(
        targets.map((t) => this.buildSinglePlan(t, env, dryRun)),
      );
      return {
        target: 'all',
        dryRun,
        environment: env,
        canInstallLocally: subPlans.some((p) => p.canInstallLocally),
        blockerReasons: Array.from(new Set(subPlans.flatMap((p) => p.blockerReasons))),
        officialSourceUrl: 'https://github.com/abhijit869/ShellGPT',
        packageSourceVerification: 'Individual official runtime sources inspected per runtime',
        proposedCommands: subPlans.flatMap((p) => p.proposedCommands),
        hostSideInstructions: subPlans.flatMap((p) => [`## ${p.target}`, ...p.hostSideInstructions]),
        subPlans,
      };
    }

    return this.buildSinglePlan(target, env, dryRun);
  }

  private async buildSinglePlan(
    target: SupportedRuntimeId,
    env: HostEnvironmentProfile,
    dryRun: boolean,
  ): Promise<SetupPlan> {
    const spec = RUNTIME_INSTALL_SPECS[target];
    const proposedCommands = spec.buildCommands(env);
    const blockerReasons: string[] = [];

    if (!env.network.reachable) {
      blockerReasons.push(env.network.detail);
    }
    if (proposedCommands.length === 0) {
      blockerReasons.push(`No automated package manager command available for "${target}" in this environment.`);
    }
    if (target === 'antigravity' && env.sandbox.readOnlyHomeSubdirs.includes('.gemini/antigravity-cli')) {
      blockerReasons.push('~/.gemini/antigravity-cli is mounted read-only in this container sandbox.');
    }
    if (target === 'codex') {
      const codexProbe = inspectExecutable(process.env.CODEX_BIN || 'codex', [
        '/home/codespace/.local/bin/codex',
      ]);
      if (codexProbe.brokenSymlink) {
        blockerReasons.push(
          `Existing symlink ${codexProbe.binaryPath} -> ${codexProbe.symlinkTarget} points to an unmounted host path.`,
        );
      }
    }
    if (!env.writableDirs.localBin && !env.writableDirs.home) {
      blockerReasons.push('User home and ~/.local/bin are not writable.');
    }
    if (env.permissionMode === 'read-only' || env.permissionMode === 'sandbox') {
      blockerReasons.push(`Permission mode "${env.permissionMode}" prohibits installing external system packages.`);
    }

    return {
      target,
      dryRun,
      environment: env,
      canInstallLocally: blockerReasons.length === 0 && proposedCommands.length > 0,
      blockerReasons,
      officialSourceUrl: spec.officialUrl,
      packageSourceVerification: spec.sourceVerification,
      proposedCommands,
      hostSideInstructions: spec.hostInstructions(env),
    };
  }

  public async executeSetup(
    target: SupportedRuntimeId | 'all',
    options: {
      dryRun?: boolean;
      approved?: boolean;
      probeNetwork?: boolean;
    } = {},
  ): Promise<SetupExecutionResult> {
    const plan = await this.planSetup(target, {
      dryRun: options.dryRun,
      probeNetwork: options.probeNetwork,
    });

    if (options.dryRun) {
      return {
        target,
        dryRun: true,
        executed: false,
        approved: false,
        status: 'planned',
        plan,
        outputs: [],
        diagnostic: `Dry-run setup plan generated for ${target}. No external packages were modified.`,
      };
    }

    if (!plan.canInstallLocally) {
      return {
        target,
        dryRun: false,
        executed: false,
        approved: false,
        status: 'blocked',
        plan,
        outputs: [],
        diagnostic: `Setup blocked in current environment: ${plan.blockerReasons.join(' ')}`,
      };
    }

    // Require explicit user approval AND PermissionEngine consent before running external installers.
    let approved = Boolean(options.approved);
    if (this.permissions) {
      const cmdDesc = plan.proposedCommands
        .map((c) => `${c.command} ${c.args.join(' ')}`)
        .join(' && ');
      const decision = await this.permissions.checkPermission({
        id: `setup_${target}_${Date.now()}`,
        actor: 'shellgpt-setup',
        category: 'shell_command',
        target: cmdDesc,
        description: `Install/configure external runtime "${target}" from verified source (${plan.packageSourceVerification})`,
        riskLevel: 'high',
      });
      if (!decision.allowed) {
        approved = false;
      } else if (options.approved) {
        approved = true;
      } else {
        // External installers require explicit caller consent (--yes / approved: true) even in trusted-automation mode.
        approved = false;
      }
    }

    if (!approved) {
      return {
        target,
        dryRun: false,
        executed: false,
        approved: false,
        status: 'denied',
        plan,
        outputs: [],
        diagnostic:
          'Explicit approval is required before executing external software installation. Re-run with `--yes` after reviewing `--dry-run` or run the host-side instructions manually.',
      };
    }

    const outputs: SetupExecutionResult['outputs'] = [];
    for (const step of plan.proposedCommands) {
      // Never execute downloaded remote shell scripts or raw `curl | sh`
      const joined = `${step.command} ${step.args.join(' ')}`;
      if (/\b(curl|wget)\b[^|]*\|\s*(bash|sh)/i.test(joined)) {
        return {
          target,
          dryRun: false,
          executed: false,
          approved: true,
          status: 'blocked',
          plan,
          outputs,
          diagnostic: `Refused unsafe piped script installation step: ${joined}`,
        };
      }
      const res = await runSandboxedProcess({
        command: step.command,
        args: step.args,
        cwd: this.workspaceDir,
        workspaceRoot: this.workspaceDir,
        sandboxMode: 'none',
        networkPolicy: this.permissions?.getNetworkPolicy().policy || 'allow',
        timeoutMs: 120000,
      });
      outputs.push({
        command: joined,
        exitCode: res.exitCode,
        stdout: res.stdout,
        stderr: res.stderr,
      });
      if (res.exitCode !== 0) {
        return {
          target,
          dryRun: false,
          executed: true,
          approved: true,
          status: 'blocked',
          plan,
          outputs,
          diagnostic: `Setup command "${joined}" exited with code ${res.exitCode}: ${res.stderr.slice(0, 300)}`,
        };
      }
    }

    return {
      target,
      dryRun: false,
      executed: true,
      approved: true,
      status: 'installed',
      plan,
      outputs,
      diagnostic: `Completed setup steps for "${target}". Run \`shellgpt runtime check ${target}\` to verify readiness.`,
    };
  }

  public async repairRuntime(
    target: SupportedRuntimeId,
    options: {
      dryRun?: boolean;
      approved?: boolean;
      probeNetwork?: boolean;
      checkResult?: {
        state: string;
        binaryPath?: string;
        symlinkTarget?: string;
        brokenSymlink?: boolean;
        diagnostic: string;
        remediation: string[];
      };
    } = {},
  ): Promise<{
    target: SupportedRuntimeId;
    dryRun: boolean;
    executed: boolean;
    approved: boolean;
    requiresManualAuth: boolean;
    status: 'planned' | 'repaired' | 'denied' | 'blocked' | 'healthy';
    detectedState: string;
    actions: string[];
    manualAuthInstructions: string[];
    setupPlan?: SetupPlan;
    diagnostic: string;
  }> {
    const dryRun = options.dryRun !== false && !options.approved ? true : Boolean(options.dryRun);
    const setupPlan = await this.planSetup(target, { dryRun: true, probeNetwork: options.probeNetwork });
    const detectedState = options.checkResult?.state || 'UNKNOWN';
    const actions: string[] = [];
    const manualAuthInstructions: string[] = [];
    let requiresManualAuth = false;

    if (detectedState === 'LIVE_VERIFIED' || detectedState === 'READY_UNVERIFIED') {
      return {
        target,
        dryRun,
        executed: false,
        approved: Boolean(options.approved),
        requiresManualAuth: false,
        status: 'healthy',
        detectedState,
        actions: ['No filesystem or package repair required.'],
        manualAuthInstructions: [],
        setupPlan,
        diagnostic: `Runtime "${target}" is ${detectedState}. Run \`shellgpt verify live --runtime ${target}\` to certify live execution.`,
      };
    }

    if (detectedState === 'AUTH_REQUIRED' || detectedState === 'SANDBOX_UNSUPPORTED') {
      requiresManualAuth = true;
      actions.push(`Verify writable user configuration directory or host terminal access for "${target}".`);
      manualAuthInstructions.push(...setupPlan.hostSideInstructions);
      return {
        target,
        dryRun,
        executed: false,
        approved: Boolean(options.approved),
        requiresManualAuth,
        status: dryRun ? 'planned' : 'blocked',
        detectedState,
        actions,
        manualAuthInstructions,
        setupPlan,
        diagnostic: `Runtime "${target}" requires manual user authentication (${options.checkResult?.diagnostic || detectedState}). ShellGPT never copies or bypasses credentials.`,
      };
    }

    if (detectedState === 'BROKEN_INSTALLATION') {
      actions.push(
        options.checkResult?.brokenSymlink
          ? `Inspect unresolved symlink ${options.checkResult.binaryPath} -> ${options.checkResult.symlinkTarget} (never auto-deleting external binaries without explicit approval).`
          : `Reinstall or fix execute permissions for ${options.checkResult?.binaryPath || target}.`,
      );
      actions.push(...setupPlan.proposedCommands.map((c) => `${c.command} ${c.args.join(' ')}`));
    } else if (detectedState === 'NOT_INSTALLED' || detectedState === 'VERSION_UNSUPPORTED') {
      actions.push(...setupPlan.proposedCommands.map((c) => `${c.command} ${c.args.join(' ')}`));
    } else {
      actions.push(...(options.checkResult?.remediation || setupPlan.hostSideInstructions));
    }

    if (dryRun) {
      return {
        target,
        dryRun: true,
        executed: false,
        approved: false,
        requiresManualAuth,
        status: 'planned',
        detectedState,
        actions,
        manualAuthInstructions,
        setupPlan,
        diagnostic: `Dry-run repair plan generated for "${target}" (state=${detectedState}). Pass \`--yes\` explicitly to execute permitted local setup steps.`,
      };
    }

    if (this.permissions?.getMode() === 'read-only' || !setupPlan.canInstallLocally) {
      return {
        target,
        dryRun: false,
        executed: false,
        approved: Boolean(options.approved),
        requiresManualAuth,
        status: 'blocked',
        detectedState,
        actions,
        manualAuthInstructions: setupPlan.hostSideInstructions,
        setupPlan,
        diagnostic:
          this.permissions?.getMode() === 'read-only'
            ? 'Repair blocked: active permission mode is read-only.'
            : `Repair blocked in current environment: ${setupPlan.blockerReasons.join(' ')}`,
      };
    }

    if (!options.approved) {
      return {
        target,
        dryRun: false,
        executed: false,
        approved: false,
        requiresManualAuth,
        status: 'denied',
        detectedState,
        actions,
        manualAuthInstructions,
        setupPlan,
        diagnostic: `Repair refused: explicit authorization (\`--yes\`) is required before modifying or installing external runtime "${target}".`,
      };
    }

    const execRes = await this.executeSetup(target, {
      dryRun: false,
      approved: true,
      probeNetwork: options.probeNetwork,
    });
    return {
      target,
      dryRun: false,
      executed: execRes.executed,
      approved: execRes.approved,
      requiresManualAuth,
      status: execRes.status === 'installed' ? 'repaired' : execRes.status === 'denied' ? 'denied' : 'blocked',
      detectedState,
      actions,
      manualAuthInstructions,
      setupPlan,
      diagnostic: execRes.diagnostic,
    };
  }

  /**
   * Produces a comprehensive cross-platform host activation report covering OS/WSL/container environment,
   * blocked runtimes, exact manual auth prerequisites, and safe dry-run repair actions.
   */
  public async generateHostActivationReport(
    registry: RuntimeCapabilityRegistry,
    options: { probeNetwork?: boolean } = {},
  ): Promise<{
    generatedAt: string;
    environment: HostEnvironmentProfile;
    runtimes: Array<{
      runtimeId: SupportedRuntimeId;
      state: RuntimeCapabilityRecord['state'];
      certificationLevel: string;
      readyForLive: boolean;
      requiresManualAuth: boolean;
      repairStatus: string;
      actions: string[];
      manualAuthInstructions: string[];
      diagnostic: string;
    }>;
    hostReadyCount: number;
    blockedCount: number;
    markdownSummary: string;
  }> {
    const env = await this.detectEnvironment({ probeNetwork: options.probeNetwork ?? true });
    const discovery = await registry.discover({
      refresh: true,
      probeNetwork: options.probeNetwork ?? true,
    });
    const runtimes: Array<{
      runtimeId: SupportedRuntimeId;
      state: RuntimeCapabilityRecord['state'];
      certificationLevel: string;
      readyForLive: boolean;
      requiresManualAuth: boolean;
      repairStatus: string;
      actions: string[];
      manualAuthInstructions: string[];
      diagnostic: string;
    }> = [];

    for (const rec of discovery.runtimes) {
      const repair = await this.repairRuntime(rec.runtimeId, {
        dryRun: true,
        probeNetwork: false,
        checkResult: {
          state: rec.state,
          binaryPath: rec.binaryPath,
          symlinkTarget: rec.symlinkTarget,
          brokenSymlink: rec.brokenSymlink,
          diagnostic: rec.diagnostic,
          remediation: rec.remediation,
        },
      });
      runtimes.push({
        runtimeId: rec.runtimeId,
        state: rec.state,
        certificationLevel: rec.dimensions.certificationLevel || 'NOT_CERTIFIED',
        readyForLive: rec.state === 'READY_UNVERIFIED' || rec.state === 'LIVE_VERIFIED',
        requiresManualAuth: repair.requiresManualAuth,
        repairStatus: repair.status,
        actions: repair.actions,
        manualAuthInstructions: repair.manualAuthInstructions,
        diagnostic: rec.diagnostic,
      });
    }

    const hostReadyCount = runtimes.filter((r) => r.readyForLive).length;
    const blockedCount = runtimes.filter((r) => !r.readyForLive && r.state !== 'DISABLED').length;
    const markdownSummary = [
      `# ShellGPT Host Activation Report`,
      `- **OS / Environment**: ${env.os} / ${env.environmentKind} (${env.arch}) | Node ${env.nodeVersion}`,
      `- **Writable Paths**: workspace=${env.writableDirs.workspace}, home=${env.writableDirs.home}, ~/.local/bin=${env.writableDirs.localBin}`,
      `- **Network**: ${env.network.detail} (policy=${env.network.policy})`,
      `- **Runtimes Ready for Live Check**: ${hostReadyCount}/${runtimes.length} (${blockedCount} blocked)`,
      ``,
      ...runtimes.map((r) =>
        [
          `## ${r.runtimeId} — \`${r.state}\` (cert=${r.certificationLevel})`,
          `- Diagnostic: ${r.diagnostic}`,
          `- Requires Manual Auth: ${r.requiresManualAuth}`,
          ...(r.actions.length > 0 ? [`- Repair Plan: ${r.actions.join(' | ')}`] : []),
          ...(r.manualAuthInstructions.length > 0
            ? [`- Host Instructions:\n  ${r.manualAuthInstructions.join('\n  ')}`]
            : []),
        ].join('\n'),
      ),
    ].join('\n');

    return {
      generatedAt: new Date().toISOString(),
      environment: env,
      runtimes,
      hostReadyCount,
      blockedCount,
      markdownSummary,
    };
  }
}
