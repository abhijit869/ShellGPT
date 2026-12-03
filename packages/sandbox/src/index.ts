import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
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

let cachedUnshareNetSupport: boolean | undefined;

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
  const isolationApplied: string[] = ['positive-env-allowlist', 'process-group-pgid'];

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

  if (denyNetwork && process.platform === 'linux') {
    if (cachedUnshareNetSupport === undefined) {
      cachedUnshareNetSupport = canUseLinuxUnshareNet();
    }
    if (cachedUnshareNetSupport) {
      execArgs = ['--net', '--map-root-user', execBin, ...execArgs];
      execBin = 'unshare';
      isolationApplied.push('linux-netns-unshare');
    }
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
