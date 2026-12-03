import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';

export type NetworkPolicy = 'allow' | 'deny' | 'allowlist';

export interface ScopedEnvOptions {
  /** Explicit allowlist of additional variable names or values scoped ONLY to this child. */
  allowedEnvNames?: string[];
  /** Explicit key/value pairs injected for this child only (e.g. a single provider's auth or MCP config env). */
  scopedEnv?: Record<string, string>;
  /** Override HOME to an isolated directory when running untrusted or sandboxed workloads. */
  isolatedHome?: string;
  /** Override TMPDIR/TEMP/TMP to an isolated directory. */
  isolatedTmp?: string;
  /** Disable outbound HTTP proxy access in sandbox/network-denied mode. */
  denyNetwork?: boolean;
}

const SAFE_BASE_ENV_KEYS = [
  'PATH',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'COLORTERM',
  'NO_COLOR',
  'TZ',
  'SHELL',
  'USER',
  'LOGNAME',
  'SYSTEMROOT',
  'COMSPEC',
  'PATHEXT',
  'WINDIR',
  'OS',
  'WSL_DISTRO_NAME',
  'NODE_OPTIONS',
];

const ALWAYS_STRIPPED_KEYS = new Set([
  'NODE_TEST_CONTEXT',
  'SHELLGPT_API_KEY',
  'SHELLGPT_MASTER_KEY',
  'ASEMPROTIC_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'GEMINI_API_KEY',
  'OPENROUTER_API_KEY',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDECODE',
  'GITHUB_TOKEN',
  'GITHUB_CODESPACE_TOKEN',
  'GH_TOKEN',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'AZURE_OPENAI_API_KEY',
  'DEEPSEEK_API_KEY',
  'GROQ_API_KEY',
  'TOGETHER_API_KEY',
  'FIREWORKS_API_KEY',
  'MISTRAL_API_KEY',
  'QWEN_API_KEY',
  'NVIDIA_API_KEY',
]);

/**
 * Constructs a strictly positive-allowlisted child environment so unrelated provider
 * credentials, host tokens, or secrets never leak into subprocesses, MCP servers, or hooks.
 */
export function buildScopedEnv(
  options: ScopedEnvOptions = {},
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};

  for (const key of SAFE_BASE_ENV_KEYS) {
    const val = baseEnv[key];
    if (val !== undefined) out[key] = val;
  }

  if (options.isolatedHome) {
    out.HOME = options.isolatedHome;
    out.USERPROFILE = options.isolatedHome;
  } else if (baseEnv.HOME) {
    out.HOME = baseEnv.HOME;
  }

  if (options.isolatedTmp) {
    out.TMPDIR = options.isolatedTmp;
    out.TEMP = options.isolatedTmp;
    out.TMP = options.isolatedTmp;
  } else if (baseEnv.TMPDIR) {
    out.TMPDIR = baseEnv.TMPDIR;
  }

  if (options.allowedEnvNames) {
    for (const name of options.allowedEnvNames) {
      if (ALWAYS_STRIPPED_KEYS.has(name)) continue;
      const val = baseEnv[name];
      if (val !== undefined) out[name] = val;
    }
  }

  if (options.scopedEnv) {
    for (const [k, v] of Object.entries(options.scopedEnv)) {
      if (k === 'NODE_TEST_CONTEXT') continue;
      out[k] = v;
    }
  }

  if (options.denyNetwork) {
    // Defense-in-depth proxy blackhole for HTTP clients when network is disabled.
    out.HTTP_PROXY = 'http://127.0.0.1:0';
    out.HTTPS_PROXY = 'http://127.0.0.1:0';
    out.ALL_PROXY = 'http://127.0.0.1:0';
    out.http_proxy = 'http://127.0.0.1:0';
    out.https_proxy = 'http://127.0.0.1:0';
    out.all_proxy = 'http://127.0.0.1:0';
    out.NO_PROXY = '';
  }

  return out;
}

/**
 * Terminates a child process and its entire descendant process group safely across POSIX and Windows.
 */
export function killProcessTree(child: ChildProcess, signal: NodeJS.Signals = 'SIGKILL'): void {
  const pid = child.pid;
  if (!pid) {
    try {
      child.kill(signal);
    } catch {
      // Process already exited
    }
    return;
  }

  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        timeout: 3000,
      });
    } catch {
      try {
        child.kill(signal);
      } catch {
        // Ignore
      }
    }
    return;
  }

  try {
    // Negative PID targets the entire process group created via detached: true
    process.kill(-pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // Process already exited
    }
  }
}

/**
 * Best-effort cross-platform termination of a known child PID / process group.
 */
export function killPid(pid: number, signal: NodeJS.Signals = 'SIGKILL'): void {
  if (!pid || pid <= 0) return;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        timeout: 3000,
      });
    } catch {
      // Process already exited
    }
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // Process already exited
    }
  }
}

export interface ExecutableInspection {
  discovered: boolean;
  executable: boolean;
  symlinkPresent: boolean;
  brokenSymlink: boolean;
  binaryPath?: string;
  resolvedPath?: string;
  symlinkTarget?: string;
}

export interface SandboxCapabilityReport {
  platform: NodeJS.Platform;
  arch: string;
  isWsl: boolean;
  isContainer: boolean;
  isCodespaces: boolean;
  bwrapInstalled: boolean;
  bwrapOperational: boolean;
  unshareInstalled: boolean;
  unshareNetOperational: boolean;
  sandboxExecInstalled: boolean;
  dockerInstalled: boolean;
  osFilesystemIsolationAvailable: boolean;
  osNetworkIsolationAvailable: boolean;
  readOnlyHomeSubdirs: string[];
}

function isExecutableFile(targetPath: string): boolean {
  try {
    const st = fs.statSync(targetPath);
    if (!st.isFile()) return false;
    if (process.platform === 'win32') return true;
    fs.accessSync(targetPath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Shared cross-platform binary and symlink inspection used by all runtime adapters.
 * Distinguishes working symlinks (executable=true) from dangling/unmounted symlinks (brokenSymlink=true).
 */
export function inspectExecutable(
  binaryHint: string,
  extraCandidates: string[] = [],
): ExecutableInspection {
  const candidates = Array.from(new Set([binaryHint, ...extraCandidates].filter(Boolean)));
  const finder = process.platform === 'win32' ? 'where' : 'which';

  for (const candidate of candidates) {
    let candidatePath: string | undefined;
    if (path.isAbsolute(candidate)) {
      candidatePath = candidate;
    } else {
      try {
        const found = execFileSync(finder, [candidate], {
          env: buildScopedEnv(),
          encoding: 'utf8',
          timeout: 2500,
          stdio: ['ignore', 'pipe', 'ignore'],
        })
          .trim()
          .split(/\r?\n/)[0];
        if (found) candidatePath = found;
      } catch {
        continue;
      }
    }

    if (!candidatePath) continue;
    try {
      const lstat = fs.lstatSync(candidatePath);
      if (lstat.isSymbolicLink()) {
        const symlinkTarget = fs.readlinkSync(candidatePath);
        const targetExists = fs.existsSync(candidatePath);
        const executable = targetExists && isExecutableFile(candidatePath);
        let resolvedPath: string | undefined;
        if (targetExists) {
          try {
            resolvedPath = fs.realpathSync(candidatePath);
          } catch {
            resolvedPath = undefined;
          }
        }
        return {
          discovered: true,
          executable,
          symlinkPresent: true,
          brokenSymlink: !targetExists,
          binaryPath: candidatePath,
          resolvedPath,
          symlinkTarget,
        };
      }
      if (lstat.isFile()) {
        return {
          discovered: true,
          executable: isExecutableFile(candidatePath),
          symlinkPresent: false,
          brokenSymlink: false,
          binaryPath: candidatePath,
          resolvedPath: fs.realpathSync(candidatePath),
        };
      }
    } catch {
      continue;
    }
  }

  return {
    discovered: false,
    executable: false,
    symlinkPresent: false,
    brokenSymlink: false,
  };
}

export interface SandboxedSpawnOptions {
  command: string;
  args: string[];
  cwd: string;
  workspaceRoot: string;
  envOptions?: ScopedEnvOptions;
  timeoutMs?: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
  sandboxMode?: 'none' | 'restricted' | 'strict';
  networkPolicy?: NetworkPolicy;
  filesystemIsolation?: 'none' | 'workspace-ro' | 'workspace-rw';
  requireOsIsolation?: boolean;
  stdinData?: string;
  onStdoutLine?: (line: string) => void;
  onStderrChunk?: (text: string) => void;
  onSpawned?: (child: ChildProcess) => void;
}

export interface SandboxedExecResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  cancelled: boolean;
  truncatedOutput: boolean;
  durationMs: number;
  isolationApplied: string[];
}

function commandExists(bin: string): boolean {
  try {
    execFileSync(process.platform === 'win32' ? 'where' : 'which', [bin], {
      stdio: 'ignore',
      timeout: 1500,
    });
    return true;
  } catch {
    return false;
  }
}

function canUseLinuxUnshareNet(): boolean {
  if (process.platform !== 'linux' || !commandExists('unshare')) return false;
  try {
    execFileSync('unshare', ['--net', '--map-root-user', 'true'], {
      stdio: 'ignore',
      timeout: 1500,
    });
    return true;
  } catch {
    return false;
  }
}

function canUseLinuxBwrap(): boolean {
  if (process.platform !== 'linux' || !commandExists('bwrap')) return false;
  try {
    execFileSync('bwrap', ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', 'true'], {
      stdio: 'ignore',
      timeout: 1500,
    });
    return true;
  } catch {
    return false;
  }
}

function canUseDarwinSandboxExec(): boolean {
  if (process.platform !== 'darwin' || !commandExists('sandbox-exec')) return false;
  try {
    execFileSync('sandbox-exec', ['-p', '(version 1)(allow default)', '/usr/bin/true'], {
      stdio: 'ignore',
      timeout: 1500,
    });
    return true;
  } catch {
    return false;
  }
}

let cachedUnshareNetSupport: boolean | undefined;
let cachedBwrapSupport: boolean | undefined;
let cachedDarwinSandboxExecSupport: boolean | undefined;

/**
 * Probes host/container OS-level sandbox primitives without attempting any container escape.
 */
export function detectSandboxCapabilities(): SandboxCapabilityReport {
  let isWsl = Boolean(process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP);
  if (!isWsl && process.platform === 'linux') {
    try {
      const procVer = fs.readFileSync('/proc/version', 'utf8');
      isWsl = /microsoft|wsl/i.test(procVer);
    } catch {
      // Ignore
    }
  }

  let isContainer = fs.existsSync('/.dockerenv') || fs.existsSync('/run/.containerenv');
  if (!isContainer && process.platform === 'linux') {
    try {
      const cgroup = fs.readFileSync('/proc/1/cgroup', 'utf8');
      isContainer = /(docker|containerd|kubepods|lxc)/i.test(cgroup);
    } catch {
      // Ignore
    }
  }
  const isCodespaces = Boolean(process.env.CODESPACES || process.env.GITHUB_CODESPACE_TOKEN);
  if (isCodespaces) isContainer = true;

  const bwrapInstalled = process.platform === 'linux' && commandExists('bwrap');
  if (cachedBwrapSupport === undefined) {
    cachedBwrapSupport = canUseLinuxBwrap();
  }
  const unshareInstalled = process.platform === 'linux' && commandExists('unshare');
  if (cachedUnshareNetSupport === undefined) {
    cachedUnshareNetSupport = canUseLinuxUnshareNet();
  }
  const sandboxExecInstalled = process.platform === 'darwin' && commandExists('sandbox-exec');
  if (cachedDarwinSandboxExecSupport === undefined) {
    cachedDarwinSandboxExecSupport = canUseDarwinSandboxExec();
  }
  const dockerInstalled = commandExists('docker');

  const readOnlyHomeSubdirs: string[] = [];
  const home = os.homedir();
  for (const rel of ['.gemini/antigravity-cli', '.codex', '.claude', '.hermes', '.local/bin']) {
    const abs = path.join(home, rel);
    if (fs.existsSync(abs)) {
      try {
        fs.accessSync(abs, fs.constants.W_OK);
      } catch {
        readOnlyHomeSubdirs.push(rel);
      }
    }
  }

  return {
    platform: process.platform,
    arch: process.arch,
    isWsl,
    isContainer,
    isCodespaces,
    bwrapInstalled,
    bwrapOperational: cachedBwrapSupport,
    unshareInstalled,
    unshareNetOperational: cachedUnshareNetSupport,
    sandboxExecInstalled,
    dockerInstalled,
    osFilesystemIsolationAvailable: cachedBwrapSupport || cachedDarwinSandboxExecSupport,
    osNetworkIsolationAvailable: cachedUnshareNetSupport || cachedBwrapSupport,
    readOnlyHomeSubdirs,
  };
}

/**
 * Executes a subprocess inside an enforced process-group, environment, working-directory,
 * output-limit, and network/sandbox isolation boundary.
 */
export async function runSandboxedProcess(
  options: SandboxedSpawnOptions,
): Promise<SandboxedExecResult> {
  options.signal?.throwIfAborted();

  const resolvedRoot = fs.realpathSync(path.resolve(options.workspaceRoot));
  const resolvedCwd = fs.realpathSync(path.resolve(options.workspaceRoot, options.cwd));
  if (resolvedCwd !== resolvedRoot && !resolvedCwd.startsWith(resolvedRoot + path.sep)) {
    throw new Error('Sandbox boundary violation: cwd resolves outside the approved workspace.');
  }

  const sandboxMode = options.sandboxMode ?? 'restricted';
  const denyNetwork = options.networkPolicy === 'deny' || sandboxMode === 'strict';
  const fsIsolation = options.filesystemIsolation ?? 'none';
  const isolationApplied: string[] = ['positive-env-allowlist', 'process-group-pgid'];

  if (cachedUnshareNetSupport === undefined) {
    cachedUnshareNetSupport = canUseLinuxUnshareNet();
  }
  if (cachedBwrapSupport === undefined) {
    cachedBwrapSupport = canUseLinuxBwrap();
  }
  if (cachedDarwinSandboxExecSupport === undefined) {
    cachedDarwinSandboxExecSupport = canUseDarwinSandboxExec();
  }

  if (options.requireOsIsolation) {
    const hasNetIso = !denyNetwork || cachedUnshareNetSupport || cachedBwrapSupport;
    const hasFsIso = fsIsolation === 'none' || cachedBwrapSupport || cachedDarwinSandboxExecSupport;
    if (!hasNetIso || !hasFsIso) {
      throw new Error(
        `Strict OS sandbox isolation requested (denyNetwork=${denyNetwork}, fs=${fsIsolation}) but required kernel primitives (bwrap/unshare/sandbox-exec) are unavailable in this environment.`,
      );
    }
  }

  let tempIsolatedDir: string | undefined;
  let isolatedHome = options.envOptions?.isolatedHome;
  let isolatedTmp = options.envOptions?.isolatedTmp;
  if (sandboxMode !== 'none' && (!isolatedHome || !isolatedTmp)) {
    tempIsolatedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-sbx-'));
    if (!isolatedHome) {
      isolatedHome = path.join(tempIsolatedDir, 'home');
      fs.mkdirSync(isolatedHome, { recursive: true, mode: 0o700 });
    }
    if (!isolatedTmp) {
      isolatedTmp = path.join(tempIsolatedDir, 'tmp');
      fs.mkdirSync(isolatedTmp, { recursive: true, mode: 0o700 });
    }
    isolationApplied.push('isolated-home-tmp');
  }

  const env = buildScopedEnv({
    ...options.envOptions,
    isolatedHome,
    isolatedTmp,
    denyNetwork,
  });

  if (denyNetwork) {
    isolationApplied.push('network-proxy-blackhole');
  }

  let execBin = options.command;
  let execArgs = [...options.args];

  if (process.platform === 'linux' && fsIsolation !== 'none' && cachedBwrapSupport) {
    const bwrapArgs = [
      '--die-with-parent',
      '--ro-bind',
      '/',
      '/',
      '--dev',
      '/dev',
      '--proc',
      '/proc',
      ...(fsIsolation === 'workspace-rw'
        ? ['--bind', resolvedRoot, resolvedRoot]
        : ['--ro-bind', resolvedRoot, resolvedRoot]),
      ...(isolatedTmp ? ['--bind', isolatedTmp, isolatedTmp] : []),
      ...(isolatedHome ? ['--bind', isolatedHome, isolatedHome] : []),
      ...(denyNetwork ? ['--unshare-net'] : []),
      '--chdir',
      resolvedCwd,
      execBin,
      ...execArgs,
    ];
    execBin = 'bwrap';
    execArgs = bwrapArgs;
    isolationApplied.push(`linux-bwrap-${fsIsolation}`);
    if (denyNetwork) isolationApplied.push('linux-bwrap-netns');
  } else if (process.platform === 'darwin' && fsIsolation !== 'none' && cachedDarwinSandboxExecSupport) {
    const escapedPaths = [resolvedRoot, isolatedTmp, isolatedHome]
      .filter((p): p is string => Boolean(p))
      .map((p) => `(subpath "${p.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}")`)
      .join(' ');
    const profile =
      fsIsolation === 'workspace-rw'
        ? `(version 1)(allow default)${denyNetwork ? '(deny network*)' : ''}(deny file-write*)(allow file-write* ${escapedPaths})`
        : `(version 1)(allow default)${denyNetwork ? '(deny network*)' : ''}(deny file-write*)${isolatedTmp || isolatedHome ? `(allow file-write* ${[isolatedTmp, isolatedHome].filter(Boolean).map((p) => `(subpath "${String(p).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}")`).join(' ')})` : ''}`;
    execArgs = ['-p', profile, execBin, ...execArgs];
    execBin = 'sandbox-exec';
    isolationApplied.push(`darwin-sandbox-exec-${fsIsolation}`);
  } else if (denyNetwork && process.platform === 'linux' && cachedUnshareNetSupport) {
    execArgs = ['--net', '--map-root-user', execBin, ...execArgs];
    execBin = 'unshare';
    isolationApplied.push('linux-netns-unshare');
  }

  const timeoutMs = options.timeoutMs ?? 60000;
  const maxOutputBytes = options.maxOutputBytes ?? 2 * 1024 * 1024;
  const startTime = Date.now();

  return new Promise<SandboxedExecResult>((resolve) => {
    const child = spawn(execBin, execArgs, {
      cwd: resolvedCwd,
      env,
      detached: process.platform !== 'win32',
      stdio: [options.stdinData !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    });
    options.onSpawned?.(child);

    let stdout = '';
    let stderr = '';
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let truncatedOutput = false;
    let timedOut = false;
    let cancelled = false;
    let lineRemainder = '';

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child, 'SIGKILL');
    }, timeoutMs);

    const onAbort = () => {
      cancelled = true;
      killProcessTree(child, 'SIGKILL');
    };
    if (options.signal?.aborted) {
      onAbort();
    } else {
      options.signal?.addEventListener('abort', onAbort, { once: true });
    }

    const cleanup = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      if (tempIsolatedDir) {
        try {
          fs.rmSync(tempIsolatedDir, { recursive: true, force: true });
        } catch {
          // Ignore cleanup errors
        }
      }
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdoutBytes < maxOutputBytes) {
        const remaining = maxOutputBytes - stdoutBytes;
        const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
        const text = slice.toString('utf8');
        stdout += text;
        stdoutBytes += slice.length;
        if (chunk.length > remaining) truncatedOutput = true;

        if (options.onStdoutLine) {
          lineRemainder += text;
          const lines = lineRemainder.split(/\r?\n/);
          lineRemainder = lines.pop() ?? '';
          for (const line of lines) {
            if (line.trim()) options.onStdoutLine(line);
          }
        }
      } else {
        truncatedOutput = true;
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBytes < maxOutputBytes) {
        const remaining = maxOutputBytes - stderrBytes;
        const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
        const text = slice.toString('utf8');
        stderr += text;
        stderrBytes += slice.length;
        if (chunk.length > remaining) truncatedOutput = true;
        options.onStderrChunk?.(text);
      } else {
        truncatedOutput = true;
      }
    });

    if (options.stdinData !== undefined && child.stdin) {
      child.stdin.on('error', (err: NodeJS.ErrnoException) => {
        if (err.code !== 'EPIPE') stderr += `\nStdin error: ${err.message}`;
      });
      child.stdin.write(options.stdinData);
      child.stdin.end();
    }

    child.on('close', (code) => {
      if (options.onStdoutLine && lineRemainder.trim()) {
        options.onStdoutLine(lineRemainder);
      }
      cleanup();
      resolve({
        exitCode: code,
        stdout,
        stderr,
        timedOut,
        cancelled: cancelled || Boolean(options.signal?.aborted),
        truncatedOutput,
        durationMs: Date.now() - startTime,
        isolationApplied,
      });
    });

    child.on('error', (err) => {
      cleanup();
      resolve({
        exitCode: 1,
        stdout,
        stderr: stderr ? `${stderr}\n${err.message}` : err.message,
        timedOut,
        cancelled: cancelled || Boolean(options.signal?.aborted),
        truncatedOutput,
        durationMs: Date.now() - startTime,
        isolationApplied,
      });
    });
  });
}

/**
 * Safely snapshots regular files in a workspace without following symbolic links.
 */
export function captureWorkspaceSnapshot(rootDir: string): Map<string, string> {
  const snap = new Map<string, string>();
  const skipDirs = new Set(['.git', 'node_modules', '__pycache__', '.shellgpt', 'dist']);
  const noFollow = typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0;

  const walk = (dir: string, depth = 0): void => {
    if (depth > 6) return;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (skipDirs.has(e.name) || e.isSymbolicLink()) continue;
      const full = path.join(dir, e.name);
      const rel = path.relative(rootDir, full).replace(/\\/g, '/');
      if (e.isDirectory()) {
        walk(full, depth + 1);
      } else if (e.isFile()) {
        try {
          const lstat = fs.lstatSync(full);
          if (lstat.isSymbolicLink() || !lstat.isFile()) continue;
          if (lstat.size <= 512 * 1024) {
            const fd = fs.openSync(full, fs.constants.O_RDONLY | noFollow);
            try {
              const buf = fs.readFileSync(fd);
              snap.set(rel, crypto.createHash('sha256').update(buf).digest('hex'));
            } finally {
              fs.closeSync(fd);
            }
          } else {
            snap.set(rel, `${lstat.size}:${lstat.mtimeMs}`);
          }
        } catch {
          // Ignore unreadable or changing files
        }
      }
    }
  };
  walk(rootDir);
  return snap;
}

/**
 * Computes sorted relative paths created, modified, or removed between two snapshots.
 */
export function diffWorkspaceSnapshots(
  before: Map<string, string>,
  after: Map<string, string>,
): string[] {
  const changed: string[] = [];
  for (const [rel, hash] of after.entries()) {
    if (before.get(rel) !== hash) {
      changed.push(rel);
    }
  }
  for (const rel of before.keys()) {
    if (!after.has(rel)) {
      changed.push(rel);
    }
  }
  return changed.sort();
}
