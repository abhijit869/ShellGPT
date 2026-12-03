import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import { z } from 'zod';
import { ShellGPTOrchestrator } from '@shellgpt/core';
import {
  EventStreamBuffer,
  PROTOCOL_VERSION,
  serializeSseEvent,
  type CanonicalStreamEvent,
} from '@shellgpt/event-protocol';
import { redactSecrets } from '@shellgpt/telemetry';
import { RoutingStrategySchema } from '@shellgpt/router';
import { THEME_CATALOG } from '@shellgpt/ui-theme';

const MAX_BODY_BYTES = 1024 * 1024;
const DEFAULT_RATE_LIMIT_PER_MIN = 240;

const PromptSubmissionSchema = z.object({
  prompt: z.string().min(1).max(200_000),
  idempotencyKey: z.string().min(1).max(128).optional(),
  expectedRevision: z.number().int().nonnegative().optional(),
  mode: z.enum(['ask', 'plan', 'edit', 'agent', 'review', 'auto']).optional(),
  overrideAgent: z.string().max(64).optional(),
  overrideModel: z.string().max(128).optional(),
  teamMode: z.enum(['solo', 'pair', 'full', 'review', 'redteam', 'auto']).optional(),
  clientId: z.string().max(128).optional(),
});

const SessionCreateSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  primaryAgent: z.string().max(64).optional(),
  activeModel: z.string().max(128).optional(),
});

const PermissionResolveSchema = z.object({
  approved: z.boolean(),
  actor: z.string().max(128).optional(),
  reason: z.string().max(500).optional(),
});

const BrainSwitchSchema = z.object({
  brain: z.enum(['auto', 'antigravity', 'codex', 'hermes', 'api', 'local', 'reset']),
  modelOrProvider: z.string().max(128).optional(),
});

const TaskReprioritizeSchema = z.object({
  taskId: z.string().min(1).max(128),
  priority: z.number().int().min(0).max(1000),
});

const TaskModifySchema = z.object({
  taskId: z.string().min(1).max(128),
  objective: z.string().min(1).max(4000),
});

export interface LocalServiceOptions {
  orchestrator?: ShellGPTOrchestrator;
  workspaceDir?: string;
  customConfigPath?: string;
  host?: string;
  port?: number;
  unixSocketPath?: string;
  token?: string;
  allowedOrigins?: string[];
  rateLimitPerMinute?: number;
  enableWebDashboard?: boolean;
  webDashboardHtml?: string;
  webDashboardJs?: string;
  approvalTimeoutMs?: number;
}

export interface LocalServiceStartInfo {
  protocolVersion: typeof PROTOCOL_VERSION;
  baseUrl?: string;
  unixSocketPath?: string;
  tokenPath: string;
  workspaceDir: string;
}

/**
 * Authenticated Local IPC & HTTP+SSE Service wrapping the single authoritative ShellGPTOrchestrator.
 * Refuses external network interfaces, validates Host/Origin headers, enforces timing-safe Bearer auth,
 * prevents conflicting concurrent session mutations, and supports lossless SSE sequence replay.
 */
export class ShellGPTLocalService {
  public readonly orchestrator: ShellGPTOrchestrator;
  private readonly ownsOrchestrator: boolean;
  private readonly host: string;
  private readonly requestedPort: number;
  private readonly unixSocketPath?: string;
  private readonly token: string;
  private readonly tokenPath: string;
  private readonly allowedOrigins: Set<string>;
  private readonly rateLimitPerMinute: number;
  private readonly enableWebDashboard: boolean;
  private readonly webDashboardHtml?: string;
  private readonly webDashboardJs?: string;
  private readonly approvalTimeoutMs: number;

  public readonly events: EventStreamBuffer;
  private httpServer?: http.Server;
  private ipcServer?: http.Server;
  private actualPort?: number;

  private readonly sessionRevisions = new Map<string, number>();
  private readonly activeSessionTasks = new Map<
    string,
    { taskId: string; clientId?: string; abort: AbortController }
  >();
  private readonly idempotencyCache = new Map<string, { taskId: string; sessionId: string; revision: number }>();
  private readonly rateBuckets = new Map<string, number[]>();
  private readonly pendingApprovals = new Map<
    string,
    {
      resolve: (decision: { approved: boolean; reason?: string }) => void;
      timer: NodeJS.Timeout;
      sessionId: string;
    }
  >();

  private sseClients = new Set<{ res: http.ServerResponse; sessionId?: string }>();
  private unsubscribeEvents?: () => void;
  private onOrchAgentEvent?: (ev: Record<string, unknown>) => void;
  private onOrchLifecycle?: (ev: Record<string, unknown>) => void;

  constructor(options: LocalServiceOptions = {}) {
    const host = (options.host || '127.0.0.1').trim();
    if (!['127.0.0.1', '::1', 'localhost'].includes(host)) {
      throw new Error(
        `Security policy violation: ShellGPTLocalService refuses non-loopback bind host "${host}".`,
      );
    }
    this.host = host;
    this.requestedPort = options.port ?? 0;
    this.unixSocketPath = options.unixSocketPath;
    this.rateLimitPerMinute = options.rateLimitPerMinute ?? DEFAULT_RATE_LIMIT_PER_MIN;
    this.enableWebDashboard = Boolean(options.enableWebDashboard);
    this.webDashboardHtml = options.webDashboardHtml;
    this.webDashboardJs = options.webDashboardJs;
    this.approvalTimeoutMs = options.approvalTimeoutMs ?? 120_000;
    this.allowedOrigins = new Set(options.allowedOrigins ?? []);

    if (options.orchestrator) {
      this.orchestrator = options.orchestrator;
      this.ownsOrchestrator = false;
    } else {
      this.orchestrator = new ShellGPTOrchestrator(
        options.workspaceDir || process.cwd(),
        options.customConfigPath,
      );
      this.ownsOrchestrator = true;
    }

    this.token = options.token || crypto.randomBytes(32).toString('hex');
    this.tokenPath = path.join(this.orchestrator.workspaceDir, '.shellgpt', 'service.token');

    this.events = new EventStreamBuffer({
      redactFn: (s) =>
        redactSecrets(s, [
          ...this.orchestrator.configManager.secrets.getKnownSecrets(),
          this.token,
        ]),
    });
  }

  public getAuthToken(): string {
    return this.token;
  }

  public getStartInfo(): LocalServiceStartInfo {
    return {
      protocolVersion: PROTOCOL_VERSION,
      ...(this.actualPort !== undefined ? { baseUrl: `http://${this.host}:${this.actualPort}` } : {}),
      ...(this.unixSocketPath ? { unixSocketPath: this.unixSocketPath } : {}),
      tokenPath: this.tokenPath,
      workspaceDir: this.orchestrator.workspaceDir,
    };
  }

  private writeTokenFileSafely(): void {
    const metaDir = path.dirname(this.tokenPath);
    if (fs.existsSync(metaDir) && fs.lstatSync(metaDir).isSymbolicLink()) {
      throw new Error('Refusing symlinked .shellgpt directory for service token.');
    }
    fs.mkdirSync(metaDir, { recursive: true, mode: 0o700 });
    if (fs.existsSync(this.tokenPath) && fs.lstatSync(this.tokenPath).isSymbolicLink()) {
      throw new Error('Refusing symlinked service.token path.');
    }
    const fd = fs.openSync(
      this.tokenPath,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | (fs.constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    try {
      fs.writeFileSync(fd, this.token + '\n', 'utf8');
    } finally {
      fs.closeSync(fd);
    }
  }

  private redactJsonString(payload: unknown): string {
    const raw = JSON.stringify(payload);
    return redactSecrets(raw, [
      ...this.orchestrator.configManager.secrets.getKnownSecrets(),
      this.token,
    ]);
  }

  private sendJson(res: http.ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string> = {}): void {
    const json = this.redactJsonString(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    });
    res.end(json);
  }

  private isAuthorized(req: http.IncomingMessage): boolean {
    const auth = req.headers.authorization;
    if (!auth || !auth.startsWith('Bearer ')) return false;
    const supplied = Buffer.from(auth.slice(7).trim(), 'utf8');
    const expected = Buffer.from(this.token, 'utf8');
    if (supplied.length !== expected.length) return false;
    return crypto.timingSafeEqual(supplied, expected);
  }

  private validateHostAndOrigin(req: http.IncomingMessage, isUnixSocket: boolean): { ok: boolean; reason?: string } {
    if (!isUnixSocket && req.headers.host) {
      const hostVal = req.headers.host.toLowerCase();
      const portRe = this.actualPort !== undefined ? `:${this.actualPort}` : '(?::\\d+)?';
      const allowedHostRx = new RegExp(`^(?:127\\.0\\.0\\.1|localhost|\\[::1\\])${portRe}$`);
      if (!allowedHostRx.test(hostVal)) {
        return { ok: false, reason: `Untrusted Host header "${hostVal}".` };
      }
    }
    const origin = req.headers.origin;
    if (origin) {
      const portSuffix = this.actualPort !== undefined ? `:${this.actualPort}` : '';
      const validLoopbackOrigin =
        origin === `http://127.0.0.1${portSuffix}` ||
        origin === `http://localhost${portSuffix}` ||
        origin === `http://[::1]${portSuffix}`;
      if (!validLoopbackOrigin && !this.allowedOrigins.has(origin)) {
        return { ok: false, reason: `Cross-origin request rejected from Origin "${origin}".` };
      }
    }
    return { ok: true };
  }

  private checkRateLimit(clientKey: string): boolean {
    const now = Date.now();
    const cutoff = now - 60_000;
    const prev = (this.rateBuckets.get(clientKey) ?? []).filter((ts) => ts > cutoff);
    if (prev.length >= this.rateLimitPerMinute) {
      this.rateBuckets.set(clientKey, prev);
      return false;
    }
    prev.push(now);
    this.rateBuckets.set(clientKey, prev);
    return true;
  }

  private async readJsonBody(req: http.IncomingMessage): Promise<unknown> {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
          reject(Object.assign(new Error('Request body exceeds 1 MiB limit.'), { statusCode: 413 }));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        if (!text) {
          resolve({});
          return;
        }
        try {
          resolve(JSON.parse(text));
        } catch {
          reject(Object.assign(new Error('Malformed JSON payload.'), { statusCode: 400 }));
        }
      });
      req.on('error', reject);
    });
  }

  private attachOrchestratorListeners(): void {
    this.onOrchAgentEvent = (ev) => {
      const typeRaw = String(ev.type || 'agent.event');
      const sessionId = String(ev.sessionId || this.orchestrator.getActiveSession().id);
      const taskId = ev.taskId ? String(ev.taskId) : undefined;
      const mappedType =
        typeRaw === 'agent.task.started'
          ? 'agent.started'
          : typeRaw === 'agent.task.completed'
            ? 'agent.completed'
            : typeRaw === 'agent.task.failed'
              ? 'error'
              : typeRaw === 'agent.task.cancelled'
                ? 'cancelled'
                : typeRaw === 'agent.tool.started'
                  ? 'tool.started'
                  : typeRaw === 'agent.tool.completed'
                    ? 'tool.completed'
                    : 'agent.event';
      this.events.emit({ type: mappedType, sessionId, taskId, payload: ev });
    };

    this.onOrchLifecycle = (ev) => {
      const stage = String(ev.stage || '');
      const taskId = ev.requestId ? String(ev.requestId) : undefined;
      const sessionId = this.orchestrator.getActiveSession().id;
      if (stage === 'RUN_TESTS' || stage === 'VALIDATE_CHANGES') {
        this.events.emit({ type: 'task.updated', sessionId, taskId, payload: ev });
      }
    };

    this.orchestrator.on('agent.event', this.onOrchAgentEvent);
    this.orchestrator.on('lifecycle', this.onOrchLifecycle);

    this.orchestrator.permissions.setApprovalCallback(async (req) => {
      const approvalId = req.id || `apr_${crypto.randomUUID().slice(0, 10)}`;
      const sessionId = this.orchestrator.getActiveSession().id;
      this.events.emit({
        type: 'permission.required',
        sessionId,
        payload: {
          approvalId,
          actor: req.actor,
          category: req.category,
          target: req.target,
          description: req.description,
          riskLevel: req.riskLevel,
        },
      });
      return new Promise<{ approved: boolean; reason?: string }>((resolve) => {
        const timer = setTimeout(() => {
          this.pendingApprovals.delete(approvalId);
          this.events.emit({
            type: 'permission.resolved',
            sessionId,
            payload: { approvalId, approved: false, reason: 'Timed out waiting for client approval' },
          });
          resolve({ approved: false, reason: 'Permission approval timed out.' });
        }, this.approvalTimeoutMs);
        this.pendingApprovals.set(approvalId, { resolve, timer, sessionId });
      });
    });

    this.unsubscribeEvents = this.events.subscribe((ev: CanonicalStreamEvent) => {
      const serialized = serializeSseEvent(ev);
      for (const client of Array.from(this.sseClients)) {
        if (client.res.destroyed || client.res.writableEnded) {
          this.sseClients.delete(client);
          continue;
        }
        if (client.sessionId && client.sessionId !== ev.sessionId) continue;
        try {
          client.res.write(serialized);
        } catch {
          this.sseClients.delete(client);
        }
      }
    });
  }

  private async handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    isUnixSocket: boolean,
  ): Promise<void> {
    const hoCheck = this.validateHostAndOrigin(req, isUnixSocket);
    if (!hoCheck.ok) {
      this.sendJson(res, 403, { error: 'FORBIDDEN_ORIGIN_OR_HOST', detail: hoCheck.reason });
      return;
    }

    const clientKey = isUnixSocket ? 'unix-ipc' : req.socket.remoteAddress || '127.0.0.1';
    if (!this.checkRateLimit(clientKey)) {
      this.sendJson(res, 429, { error: 'RATE_LIMITED' }, { 'Retry-After': '60' });
      return;
    }

    const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = parsedUrl.pathname;
    const method = (req.method || 'GET').toUpperCase();

    // Optional Web Dashboard shell on loopback root (strict CSP; dashboard obtains token from user prompt)
    if (this.enableWebDashboard && method === 'GET' && pathname === '/' && this.webDashboardHtml) {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy':
          "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
        'X-Frame-Options': 'DENY',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Cache-Control': 'no-store',
      });
      res.end(this.webDashboardHtml);
      return;
    }
    if (this.enableWebDashboard && method === 'GET' && pathname === '/app.js' && this.webDashboardJs) {
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Cache-Control': 'no-store',
      });
      res.end(this.webDashboardJs);
      return;
    }

    // Minimal unauthenticated liveness ping exposing zero sensitive metadata
    if (method === 'GET' && pathname === '/api/v1/health') {
      this.sendJson(res, 200, { ok: true, protocolVersion: PROTOCOL_VERSION, authRequired: true });
      return;
    }

    if (!this.isAuthorized(req)) {
      this.sendJson(res, 401, { error: 'UNAUTHORIZED', detail: 'Valid Bearer token required.' });
      return;
    }

    try {
      if (method === 'GET' && pathname === '/api/v1/status') {
        const [route, git, runtimes, mcp] = await Promise.all([
          this.orchestrator.resolveRoute(),
          Promise.resolve(this.orchestrator.toolkit.gitStatus()),
          this.orchestrator.runtimeRegistry.discover({ refresh: false, probeNetwork: false }),
          Promise.resolve(this.orchestrator.mcp.getAllStatuses()),
        ]);
        const activeSess = this.orchestrator.getActiveSession();
        this.sendJson(res, 200, {
          protocolVersion: PROTOCOL_VERSION,
          workspaceDir: this.orchestrator.workspaceDir,
          activeSessionId: activeSess.id,
          sessionRevision: this.sessionRevisions.get(activeSess.id) ?? 0,
          permissionMode: this.orchestrator.permissions.getMode(),
          executionMode: this.orchestrator.configManager.get().general.executionMode,
          route,
          git,
          runtimes: runtimes.runtimes,
          mcpServers: mcp,
          teamStatus: this.orchestrator.getTeamStatus(),
          activeLocks: Array.from(this.activeSessionTasks.entries()).map(([sessionId, v]) => ({
            sessionId,
            taskId: v.taskId,
            clientId: v.clientId,
          })),
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/v1/events') {
        const sessionFilter = parsedUrl.searchParams.get('sessionId') || undefined;
        const lastIdRaw =
          (typeof req.headers['last-event-id'] === 'string' ? req.headers['last-event-id'] : undefined) ||
          parsedUrl.searchParams.get('afterSeq') ||
          '0';
        const afterSeq = Math.max(0, Number.parseInt(lastIdRaw, 10) || 0);

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Content-Type-Options': 'nosniff',
        });
        res.write(': connected\n\n');

        for (const ev of this.events.replayAfter(afterSeq, sessionFilter)) {
          res.write(serializeSseEvent(ev));
        }

        const clientRec = { res, sessionId: sessionFilter };
        this.sseClients.add(clientRec);
        req.on('close', () => {
          this.sseClients.delete(clientRec);
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/v1/sessions') {
        const sessions = this.orchestrator.memory.listSessions().map((s) => ({
          ...s,
          revision: this.sessionRevisions.get(s.id) ?? 0,
        }));
        this.sendJson(res, 200, {
          activeSessionId: this.orchestrator.getActiveSession().id,
          sessions,
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/v1/sessions') {
        const parsed = SessionCreateSchema.parse(await this.readJsonBody(req));
        const sess = this.orchestrator.memory.createSession({
          title: parsed.title || 'ShellGPT Session',
          primaryAgent: parsed.primaryAgent || 'auto',
          activeModel: parsed.activeModel || 'default',
        });
        this.sessionRevisions.set(sess.id, 1);
        this.events.emit({ type: 'session.created', sessionId: sess.id, payload: { session: sess } });
        this.sendJson(res, 201, { session: sess, revision: 1 });
        return;
      }

      const sessMatch = /^\/api\/v1\/sessions\/([a-zA-Z0-9_-]+)$/.exec(pathname);
      if (sessMatch && method === 'GET') {
        const id = sessMatch[1];
        const sess = this.orchestrator.memory.getSession(id);
        if (!sess) {
          this.sendJson(res, 404, { error: 'SESSION_NOT_FOUND' });
          return;
        }
        const messages = this.orchestrator.memory.getMessages(id, 200);
        const tasks = this.orchestrator.memory.listSessionTasks(id);
        this.sendJson(res, 200, {
          session: sess,
          revision: this.sessionRevisions.get(id) ?? 0,
          messages,
          tasks,
        });
        return;
      }

      const resumeMatch = /^\/api\/v1\/sessions\/([a-zA-Z0-9_-]+)\/resume$/.exec(pathname);
      if (resumeMatch && method === 'POST') {
        const id = resumeMatch[1];
        const sess = this.orchestrator.memory.getSession(id);
        if (!sess) {
          this.sendJson(res, 404, { error: 'SESSION_NOT_FOUND' });
          return;
        }
        this.orchestrator.setActiveSession(sess);
        const rev = (this.sessionRevisions.get(id) ?? 0) + 1;
        this.sessionRevisions.set(id, rev);
        this.events.emit({ type: 'session.updated', sessionId: id, payload: { active: true, revision: rev } });
        this.sendJson(res, 200, { session: sess, revision: rev });
        return;
      }

      const promptMatch = /^\/api\/v1\/sessions\/([a-zA-Z0-9_-]+)\/prompts$/.exec(pathname);
      if (promptMatch && method === 'POST') {
        const sessionId = promptMatch[1];
        const sess = this.orchestrator.memory.getSession(sessionId);
        if (!sess) {
          this.sendJson(res, 404, { error: 'SESSION_NOT_FOUND' });
          return;
        }
        const body = PromptSubmissionSchema.parse(await this.readJsonBody(req));

        if (body.idempotencyKey) {
          const cached = this.idempotencyCache.get(`${sessionId}::${body.idempotencyKey}`);
          if (cached) {
            this.sendJson(res, 200, { deduplicated: true, ...cached });
            return;
          }
        }

        const currentRev = this.sessionRevisions.get(sessionId) ?? 0;
        if (body.expectedRevision !== undefined && body.expectedRevision !== currentRev) {
          this.sendJson(res, 409, {
            error: 'REVISION_MISMATCH',
            expectedRevision: body.expectedRevision,
            currentRevision: currentRev,
          });
          return;
        }

        const existingLock = this.activeSessionTasks.get(sessionId);
        if (existingLock) {
          this.sendJson(res, 409, {
            error: 'SESSION_BUSY',
            activeTaskId: existingLock.taskId,
          });
          return;
        }

        const nextRev = currentRev + 1;
        this.sessionRevisions.set(sessionId, nextRev);
        const taskId = `svc_${crypto.randomUUID().slice(0, 10)}`;
        const abortCtrl = new AbortController();
        this.activeSessionTasks.set(sessionId, {
          taskId,
          clientId: body.clientId,
          abort: abortCtrl,
        });
        if (body.idempotencyKey) {
          this.idempotencyCache.set(`${sessionId}::${body.idempotencyKey}`, {
            taskId,
            sessionId,
            revision: nextRev,
          });
        }

        this.orchestrator.setActiveSession(sess);
        this.events.emit({
          type: 'task.created',
          sessionId,
          taskId,
          payload: { objective: body.prompt.slice(0, 200), clientId: body.clientId, revision: nextRev },
        });
        this.events.emit({
          type: 'message.started',
          sessionId,
          taskId,
          payload: { role: 'assistant', prompt: body.prompt },
        });

        // Execute asynchronously so SSE streams deltas and clients receive immediate task handle
        void (async () => {
          try {
            if (body.teamMode) {
              const teamRes = await this.orchestrator.runAutonomousTeam(body.prompt, {
                teamMode: body.teamMode,
                signal: abortCtrl.signal,
              });
              this.events.emit({
                type: 'verification.completed',
                sessionId,
                taskId,
                payload: { verified: teamRes.allVerified, teamMode: teamRes.teamModeSelected },
              });
              this.events.emit({
                type: 'task.completed',
                sessionId,
                taskId,
                payload: { tasksPlanned: teamRes.tasksPlanned, allVerified: teamRes.allVerified },
              });
              this.events.emit({
                type: 'message.completed',
                sessionId,
                taskId,
                payload: {
                  text: `Autonomous team (${teamRes.teamModeSelected}) finished ${teamRes.outcomes.length} task(s).`,
                  verified: teamRes.allVerified,
                },
              });
            } else {
              const resTurn = await this.orchestrator.processUserRequest({
                prompt: body.prompt,
                mode: body.mode,
                overrideAgent: body.overrideAgent,
                overrideModel: body.overrideModel,
                signal: abortCtrl.signal,
                onStreamChunk: (chunk) => {
                  this.events.emit({
                    type: 'message.delta',
                    sessionId,
                    taskId,
                    payload: { delta: chunk },
                  });
                },
              });
              this.events.emit({
                type: 'verification.completed',
                sessionId,
                taskId,
                payload: { verified: resTurn.verified },
              });
              this.events.emit({
                type: 'task.completed',
                sessionId,
                taskId,
                payload: { verified: resTurn.verified, route: resTurn.route },
              });
              this.events.emit({
                type: 'message.completed',
                sessionId,
                taskId,
                payload: { text: resTurn.responseText, verified: resTurn.verified },
              });
            }
          } catch (err) {
            const msg = (err as Error).message || String(err);
            const isCancel = abortCtrl.signal.aborted || /\bcancelled|aborted\b/i.test(msg);
            this.events.emit({
              type: isCancel ? 'cancelled' : 'error',
              sessionId,
              taskId,
              payload: { message: msg },
            });
          } finally {
            this.activeSessionTasks.delete(sessionId);
          }
        })();

        this.sendJson(res, 202, { taskId, sessionId, revision: nextRev });
        return;
      }

      if (method === 'GET' && pathname === '/api/v1/tasks') {
        const sid = parsedUrl.searchParams.get('sessionId') || this.orchestrator.getActiveSession().id;
        if (!this.orchestrator.memory.getSession(sid, true)) {
          this.sendJson(res, 404, { error: 'SESSION_NOT_FOUND' });
          return;
        }
        this.sendJson(res, 200, {
          tasks: this.orchestrator.memory.listSessionTasks(sid),
          teamStatus: this.orchestrator.getTeamStatus(),
        });
        return;
      }

      const taskCancelMatch = /^\/api\/v1\/tasks\/([a-zA-Z0-9_-]+)\/cancel$/.exec(pathname);
      if (taskCancelMatch && method === 'POST') {
        const targetId = taskCancelMatch[1];
        let matched = false;
        for (const [sid, lock] of this.activeSessionTasks.entries()) {
          if (lock.taskId === targetId) {
            lock.abort.abort(new Error('Cancelled via local service API'));
            matched = true;
            this.events.emit({ type: 'cancelled', sessionId: sid, taskId: targetId, payload: { source: 'local-service' } });
          }
        }
        const persistedTask = this.orchestrator.memory.getTaskRecord(targetId);
        const taskOwnedByWorkspace = Boolean(
          persistedTask && this.orchestrator.memory.getSession(persistedTask.sessionId, true),
        );
        if (!matched && !taskOwnedByWorkspace) {
          this.sendJson(res, 404, { error: 'TASK_NOT_FOUND' });
          return;
        }
        const orchCancelled = this.orchestrator.cancelActiveTask(targetId);
        if (taskOwnedByWorkspace) {
          this.orchestrator.memory.updateTaskControl(targetId, { cancellationRequested: true });
        }
        this.sendJson(res, 200, { taskId: targetId, cancelled: matched || orchCancelled || taskOwnedByWorkspace });
        return;
      }

      if (method === 'POST' && pathname === '/api/v1/team/pause') {
        this.sendJson(res, 200, this.orchestrator.pauseTeamDispatch());
        return;
      }
      if (method === 'POST' && pathname === '/api/v1/team/resume') {
        this.sendJson(res, 200, this.orchestrator.resumeTeamDispatch());
        return;
      }
      if (method === 'POST' && pathname === '/api/v1/team/reprioritize') {
        if (this.orchestrator.permissions.getMode() === 'read-only') {
          this.sendJson(res, 403, { error: 'READ_ONLY_MODE', detail: 'Task reprioritization denied in read-only mode.' });
          return;
        }
        const parsed = TaskReprioritizeSchema.parse(await this.readJsonBody(req));
        const ok = this.orchestrator.reprioritizeTeamTask(parsed.taskId, parsed.priority);
        this.sendJson(res, 200, { ok, taskId: parsed.taskId, priority: parsed.priority });
        return;
      }
      if (method === 'POST' && pathname === '/api/v1/team/modify') {
        if (this.orchestrator.permissions.getMode() === 'read-only') {
          this.sendJson(res, 403, { error: 'READ_ONLY_MODE', detail: 'Task instruction modification denied in read-only mode.' });
          return;
        }
        const parsed = TaskModifySchema.parse(await this.readJsonBody(req));
        const ok = this.orchestrator.modifyTeamTask(parsed.taskId, parsed.objective);
        this.sendJson(res, 200, { ok, taskId: parsed.taskId });
        return;
      }
      if (method === 'POST' && pathname === '/api/v1/team/cancel') {
        const cancelled = this.orchestrator.cancelTeamRun();
        this.sendJson(res, 200, { cancelled });
        return;
      }

      const permMatch = /^\/api\/v1\/permissions\/([a-zA-Z0-9_-]+)\/resolve$/.exec(pathname);
      if (permMatch && method === 'POST') {
        const approvalId = permMatch[1];
        const parsed = PermissionResolveSchema.parse(await this.readJsonBody(req));
        const pending = this.pendingApprovals.get(approvalId);
        if (!pending) {
          this.sendJson(res, 404, { error: 'APPROVAL_NOT_FOUND' });
          return;
        }
        clearTimeout(pending.timer);
        this.pendingApprovals.delete(approvalId);
        this.events.emit({
          type: 'permission.resolved',
          sessionId: pending.sessionId,
          payload: {
            approvalId,
            approved: parsed.approved,
            actor: parsed.actor || 'client',
            reason: parsed.reason,
          },
        });
        pending.resolve({ approved: parsed.approved, reason: parsed.reason });
        this.sendJson(res, 200, { approvalId, approved: parsed.approved });
        return;
      }

      if (method === 'GET' && pathname === '/api/v1/models') {
        const cfg = this.orchestrator.configManager.get();
        const [catalog, route, health] = await Promise.all([
          this.orchestrator.providers.registry.listModels({ refresh: false }),
          this.orchestrator.resolveRoute(),
          this.orchestrator.providers.checkAllHealth(),
        ]);
        const redactedConfig = this.orchestrator.configManager.getEffectiveRedacted();
        this.sendJson(res, 200, {
          activeModel: route.activeModel,
          activeBrain: route.primaryBrain,
          strategy: cfg.routing.modelStrategy,
          providerPriority: cfg.routing.providerPriority,
          catalog,
          providersHealth: health,
          providersConfig: redactedConfig.providers,
          credentialProfiles: redactedConfig.credentialProfiles,
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/v1/route/brain') {
        const parsed = BrainSwitchSchema.parse(await this.readJsonBody(req));
        const result = await this.orchestrator.selectBrain(parsed.brain, parsed.modelOrProvider);
        const sid = this.orchestrator.getActiveSession().id;
        this.events.emit({
          type: 'provider.changed',
          sessionId: sid,
          payload: { brain: parsed.brain, route: result.route },
        });
        this.sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && pathname === '/api/v1/route/strategy') {
        const body = z.object({ strategy: RoutingStrategySchema }).parse(await this.readJsonBody(req));
        this.orchestrator.configManager.update((cfg) => {
          cfg.routing.modelStrategy = body.strategy;
        });
        this.events.emit({
          type: 'provider.changed',
          sessionId: this.orchestrator.getActiveSession().id,
          payload: { strategy: body.strategy },
        });
        this.sendJson(res, 200, { strategy: body.strategy });
        return;
      }

      if (method === 'POST' && pathname === '/api/v1/route/model') {
        const body = z.object({ model: z.string().min(1).max(200) }).parse(await this.readJsonBody(req));
        this.orchestrator.configManager.update((cfg) => {
          cfg.routing.activeModel = body.model;
        });
        this.events.emit({
          type: 'provider.changed',
          sessionId: this.orchestrator.getActiveSession().id,
          payload: { model: body.model },
        });
        this.sendJson(res, 200, { model: body.model });
        return;
      }

      if (method === 'GET' && pathname === '/api/v1/mcp') {
        const statuses = this.orchestrator.mcp.getAllStatuses();
        this.sendJson(res, 200, { servers: statuses });
        return;
      }

      if (method === 'GET' && pathname === '/api/v1/runtimes') {
        const discovery = await this.orchestrator.runtimeRegistry.discover({
          refresh: false,
          probeNetwork: false,
        });
        this.events.emit({
          type: 'runtime.status',
          sessionId: this.orchestrator.getActiveSession().id,
          payload: { count: discovery.runtimes.length },
        });
        this.sendJson(res, 200, discovery);
        return;
      }

      if (method === 'GET' && pathname === '/api/v1/diff') {
        const target = parsedUrl.searchParams.get('target') || undefined;
        const git = this.orchestrator.toolkit.gitStatus();
        const diff = this.orchestrator.toolkit.gitDiff(target);
        const checkpoints = this.orchestrator.memory.listCheckpoints(
          this.orchestrator.getActiveSession().id,
        );
        this.sendJson(res, 200, { git, diff, checkpoints });
        return;
      }

      if (method === 'GET' && pathname === '/api/v1/logs') {
        const logs = this.orchestrator.telemetry.getRecentLogs(100);
        const tests = this.orchestrator.memory.getTestResults(this.orchestrator.getActiveSession().id);
        this.sendJson(res, 200, { logs, verificationResults: tests });
        return;
      }

      if (method === 'GET' && pathname === '/api/v1/usage') {
        this.sendJson(res, 200, this.orchestrator.telemetry.getDashboardSummary());
        return;
      }

      if (method === 'GET' && pathname === '/api/v1/themes') {
        this.sendJson(res, 200, {
          activeTheme: this.orchestrator.configManager.get().general.theme,
          activeLayout: this.orchestrator.configManager.get().general.layout,
          themes: THEME_CATALOG,
        });
        return;
      }

      this.sendJson(res, 404, { error: 'NOT_FOUND', path: pathname });
    } catch (err) {
      const code = (err as { statusCode?: number }).statusCode || (err instanceof z.ZodError ? 400 : 500);
      this.sendJson(res, code, {
        error: code === 400 ? 'VALIDATION_ERROR' : 'INTERNAL_ERROR',
        message: (err as Error).message || 'Request failed',
      });
    }
  }

  public async start(): Promise<LocalServiceStartInfo> {
    this.writeTokenFileSafely();
    this.attachOrchestratorListeners();

    this.httpServer = http.createServer((req, res) => {
      void this.handleRequest(req, res, false);
    });
    await new Promise<void>((resolve, reject) => {
      this.httpServer!.once('error', reject);
      this.httpServer!.listen(this.requestedPort, this.host, () => {
        const addr = this.httpServer!.address() as { port: number };
        this.actualPort = addr.port;
        resolve();
      });
    });

    if (this.unixSocketPath) {
      const sockDir = path.dirname(this.unixSocketPath);
      fs.mkdirSync(sockDir, { recursive: true, mode: 0o700 });
      if (process.platform !== 'win32' && fs.existsSync(this.unixSocketPath)) {
        const st = fs.lstatSync(this.unixSocketPath);
        if (st.isSymbolicLink()) {
          throw new Error(`Refusing symlinked IPC socket path: ${this.unixSocketPath}`);
        }
        fs.unlinkSync(this.unixSocketPath);
      }
      this.ipcServer = http.createServer((req, res) => {
        void this.handleRequest(req, res, true);
      });
      await new Promise<void>((resolve, reject) => {
        this.ipcServer!.once('error', reject);
        this.ipcServer!.listen(this.unixSocketPath, () => {
          if (process.platform !== 'win32') {
            try {
              fs.chmodSync(this.unixSocketPath!, 0o600);
            } catch {
              // Non-fatal on filesystems ignoring chmod
            }
          }
          resolve();
        });
      });
    }

    return this.getStartInfo();
  }

  public async stop(): Promise<void> {
    for (const [id, pending] of this.pendingApprovals.entries()) {
      clearTimeout(pending.timer);
      pending.resolve({ approved: false, reason: 'Local service stopped' });
      this.pendingApprovals.delete(id);
    }
    this.orchestrator.permissions.setApprovalCallback(undefined);
    for (const lock of this.activeSessionTasks.values()) {
      lock.abort.abort(new Error('Local service stopped'));
    }
    this.activeSessionTasks.clear();
    for (const client of this.sseClients) {
      try {
        client.res.end();
      } catch {
        // ignore
      }
    }
    this.sseClients.clear();
    this.unsubscribeEvents?.();
    if (this.onOrchAgentEvent) {
      this.orchestrator.off('agent.event', this.onOrchAgentEvent);
    }
    if (this.onOrchLifecycle) {
      this.orchestrator.off('lifecycle', this.onOrchLifecycle);
    }

    if (this.httpServer) {
      await new Promise<void>((r) => this.httpServer!.close(() => r()));
      this.httpServer = undefined;
    }
    if (this.ipcServer) {
      await new Promise<void>((r) => this.ipcServer!.close(() => r()));
      this.ipcServer = undefined;
    }
    if (this.unixSocketPath && process.platform !== 'win32' && fs.existsSync(this.unixSocketPath)) {
      try {
        fs.unlinkSync(this.unixSocketPath);
      } catch {
        // ignore
      }
    }
    if (this.ownsOrchestrator) {
      await this.orchestrator.shutdown();
    }
  }
}
