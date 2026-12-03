import * as http from 'node:http';
import {
  parseSseFrame,
  type CanonicalStreamEvent,
} from '@shellgpt/event-protocol';

export interface ShellGPTClientOptions {
  baseUrl?: string;
  socketPath?: string;
  token: string;
  clientName?: string;
}

export class ShellGPTClientError extends Error {
  public readonly statusCode: number;
  public readonly body: unknown;

  constructor(message: string, statusCode: number, body: unknown) {
    super(message);
    this.statusCode = statusCode;
    this.body = body;
  }
}

/**
 * Shared TypeScript SDK connecting CLI, Desktop, IDE extensions, and local Web Dashboard
 * to the single authenticated ShellGPTLocalService over Unix IPC socket or loopback HTTP+SSE.
 */
export class ShellGPTClient {
  private readonly baseUrl?: URL;
  private readonly socketPath?: string;
  private readonly token: string;
  private readonly clientName: string;

  constructor(options: ShellGPTClientOptions) {
    if (!options.baseUrl && !options.socketPath) {
      throw new Error('ShellGPTClient requires either baseUrl or socketPath.');
    }
    this.baseUrl = options.baseUrl ? new URL(options.baseUrl) : undefined;
    this.socketPath = options.socketPath;
    this.token = options.token;
    this.clientName = options.clientName || 'shellgpt-client';
  }

  private async requestJson<T = unknown>(
    method: string,
    pathname: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<T> {
    const payloadStr = body !== undefined ? JSON.stringify(body) : undefined;
    return new Promise<T>((resolve, reject) => {
      const reqOpts: http.RequestOptions = this.socketPath
        ? {
            socketPath: this.socketPath,
            path: pathname,
            method,
            headers: {
              Authorization: `Bearer ${this.token}`,
              'X-ShellGPT-Client': this.clientName,
              ...(payloadStr ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payloadStr) } : {}),
              ...headers,
            },
          }
        : {
            hostname: this.baseUrl!.hostname,
            port: Number(this.baseUrl!.port) || 80,
            path: pathname,
            method,
            headers: {
              Authorization: `Bearer ${this.token}`,
              'X-ShellGPT-Client': this.clientName,
              ...(payloadStr ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payloadStr) } : {}),
              ...headers,
            },
          };

      const req = http.request(reqOpts, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed: unknown = {};
          try {
            parsed = text ? JSON.parse(text) : {};
          } catch {
            parsed = { raw: text };
          }
          const code = res.statusCode || 500;
          if (code >= 400) {
            reject(
              new ShellGPTClientError(
                `ShellGPT local service ${method} ${pathname} returned HTTP ${code}`,
                code,
                parsed,
              ),
            );
            return;
          }
          resolve(parsed as T);
        });
      });
      req.on('error', reject);
      if (payloadStr) {
        req.write(payloadStr);
      }
      req.end();
    });
  }

  public getStatus(): Promise<Record<string, unknown>> {
    return this.requestJson('GET', '/api/v1/status');
  }

  public listSessions(): Promise<{ activeSessionId: string; sessions: Array<Record<string, unknown>> }> {
    return this.requestJson('GET', '/api/v1/sessions');
  }

  public createSession(params: { title?: string; primaryAgent?: string; activeModel?: string } = {}) {
    return this.requestJson<{ session: Record<string, unknown>; revision: number }>(
      'POST',
      '/api/v1/sessions',
      params,
    );
  }

  public getSession(sessionId: string) {
    return this.requestJson<{
      session: Record<string, unknown>;
      revision: number;
      messages: Array<Record<string, unknown>>;
      tasks: Array<Record<string, unknown>>;
    }>('GET', `/api/v1/sessions/${encodeURIComponent(sessionId)}`);
  }

  public resumeSession(sessionId: string) {
    return this.requestJson<{ session: Record<string, unknown>; revision: number }>(
      'POST',
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/resume`,
      {},
    );
  }

  public submitPrompt(
    sessionId: string,
    params: {
      prompt: string;
      idempotencyKey?: string;
      expectedRevision?: number;
      mode?: 'ask' | 'plan' | 'edit' | 'agent' | 'review' | 'auto';
      overrideAgent?: string;
      overrideModel?: string;
      teamMode?: 'solo' | 'pair' | 'full' | 'review' | 'redteam' | 'auto';
    },
  ) {
    return this.requestJson<{ taskId: string; sessionId: string; revision: number; deduplicated?: boolean }>(
      'POST',
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/prompts`,
      { ...params, clientId: this.clientName },
    );
  }

  public listTasks(sessionId?: string) {
    const q = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : '';
    return this.requestJson<{ tasks: Array<Record<string, unknown>>; teamStatus: Record<string, unknown> }>(
      'GET',
      `/api/v1/tasks${q}`,
    );
  }

  public cancelTask(taskId: string) {
    return this.requestJson<{ taskId: string; cancelled: boolean }>(
      'POST',
      `/api/v1/tasks/${encodeURIComponent(taskId)}/cancel`,
      {},
    );
  }

  public pauseTeam() {
    return this.requestJson('POST', '/api/v1/team/pause', {});
  }

  public resumeTeam() {
    return this.requestJson('POST', '/api/v1/team/resume', {});
  }

  public reprioritizeTask(taskId: string, priority: number) {
    return this.requestJson('POST', '/api/v1/team/reprioritize', { taskId, priority });
  }

  public modifyTask(taskId: string, objective: string) {
    return this.requestJson('POST', '/api/v1/team/modify', { taskId, objective });
  }

  public cancelTeam() {
    return this.requestJson('POST', '/api/v1/team/cancel', {});
  }

  public resolvePermission(approvalId: string, approved: boolean, reason?: string) {
    return this.requestJson<{ approvalId: string; approved: boolean }>(
      'POST',
      `/api/v1/permissions/${encodeURIComponent(approvalId)}/resolve`,
      { approved, actor: this.clientName, reason },
    );
  }

  public getModelStudio() {
    return this.requestJson<Record<string, unknown>>('GET', '/api/v1/models');
  }

  public switchBrain(
    brain: 'auto' | 'antigravity' | 'codex' | 'hermes' | 'api' | 'local' | 'reset',
    modelOrProvider?: string,
  ) {
    return this.requestJson<Record<string, unknown>>('POST', '/api/v1/route/brain', {
      brain,
      modelOrProvider,
    });
  }

  public setModel(model: string) {
    return this.requestJson<{ model: string }>('POST', '/api/v1/route/model', { model });
  }

  public setRoutingStrategy(strategy: string) {
    return this.requestJson<{ strategy: string }>('POST', '/api/v1/route/strategy', { strategy });
  }

  public getMcpStatus() {
    return this.requestJson<{ servers: Array<Record<string, unknown>> }>('GET', '/api/v1/mcp');
  }

  public getRuntimes() {
    return this.requestJson<Record<string, unknown>>('GET', '/api/v1/runtimes');
  }

  public getDiff(target?: string) {
    const q = target ? `?target=${encodeURIComponent(target)}` : '';
    return this.requestJson<{ git: Record<string, unknown>; diff: string; checkpoints: Array<Record<string, unknown>> }>(
      'GET',
      `/api/v1/diff${q}`,
    );
  }

  public getLogs() {
    return this.requestJson<{ logs: Array<Record<string, unknown>>; verificationResults: Array<Record<string, unknown>> }>(
      'GET',
      '/api/v1/logs',
    );
  }

  public getUsage() {
    return this.requestJson<Record<string, unknown>>('GET', '/api/v1/usage');
  }

  public getThemes() {
    return this.requestJson<Record<string, unknown>>('GET', '/api/v1/themes');
  }

  /**
   * Subscribes to the live SSE event stream with monotonic `Last-Event-ID` / `afterSeq` tracking
   * so reconnecting clients receive buffered replay (`replay: true`) seamlessly.
   */
  public subscribeEvents(options: {
    sessionId?: string;
    afterSeq?: number;
    onEvent: (event: CanonicalStreamEvent) => void;
    onError?: (err: Error) => void;
    signal?: AbortSignal;
  }): { close: () => void; getLastSeq: () => number } {
    let lastSeq = options.afterSeq ?? 0;
    const qs = new URLSearchParams();
    if (options.sessionId) qs.set('sessionId', options.sessionId);
    if (lastSeq > 0) qs.set('afterSeq', String(lastSeq));
    const pathUrl = `/api/v1/events${qs.toString() ? `?${qs.toString()}` : ''}`;

    const reqOpts: http.RequestOptions = this.socketPath
      ? {
          socketPath: this.socketPath,
          path: pathUrl,
          method: 'GET',
          headers: {
            Authorization: `Bearer ${this.token}`,
            Accept: 'text/event-stream',
            ...(lastSeq > 0 ? { 'Last-Event-ID': String(lastSeq) } : {}),
          },
        }
      : {
          hostname: this.baseUrl!.hostname,
          port: Number(this.baseUrl!.port) || 80,
          path: pathUrl,
          method: 'GET',
          headers: {
            Authorization: `Bearer ${this.token}`,
            Accept: 'text/event-stream',
            ...(lastSeq > 0 ? { 'Last-Event-ID': String(lastSeq) } : {}),
          },
        };

    const req = http.request(reqOpts, (res) => {
      if ((res.statusCode || 500) >= 400) {
        options.onError?.(new Error(`Event stream failed with HTTP ${res.statusCode}`));
        res.resume();
        return;
      }
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        buf += chunk;
        let idx = buf.indexOf('\n\n');
        while (idx >= 0) {
          const frame = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const ev = parseSseFrame(frame);
          if (ev) {
            if (ev.seq > lastSeq) lastSeq = ev.seq;
            options.onEvent(ev);
          }
          idx = buf.indexOf('\n\n');
        }
      });
    });

    req.on('error', (err) => {
      if (!options.signal?.aborted) {
        options.onError?.(err);
      }
    });

    const onAbort = () => {
      req.destroy();
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });
    req.end();

    return {
      close: () => req.destroy(),
      getLastSeq: () => lastSeq,
    };
  }
}
