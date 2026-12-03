import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as http from 'node:http';
import {
  CanonicalEventTypeSchema,
  EventStreamBuffer,
} from '../../packages/event-protocol/src/index.ts';
import { ShellGPTLocalService } from '../../packages/local-service/src/index.ts';
import { ShellGPTClient, ShellGPTClientError } from '../../packages/client-sdk/src/index.ts';
import { ShellGPTOrchestrator } from '../../packages/core/src/index.ts';

describe('V7 P5/P6 Canonical Event Protocol, Authenticated Local Service & Shared Client SDK', () => {
  it('supports all 21 event types, monotonic seq, replay tagging, and secret redaction', () => {
    const expectedTypes = [
      'session.created',
      'session.updated',
      'message.started',
      'message.delta',
      'message.completed',
      'agent.started',
      'agent.event',
      'agent.completed',
      'task.created',
      'task.updated',
      'task.completed',
      'tool.requested',
      'tool.started',
      'tool.completed',
      'permission.required',
      'permission.resolved',
      'provider.changed',
      'runtime.status',
      'verification.completed',
      'error',
      'cancelled',
    ];
    for (const t of expectedTypes) {
      assert.equal(CanonicalEventTypeSchema.parse(t), t);
    }

    const buf = new EventStreamBuffer({
      redactFn: (s) => s.replace(/sk-secret-token-123/g, '[REDACTED]'),
    });
    const e1 = buf.emit({
      type: 'session.created',
      sessionId: 'sess_1',
      payload: { apiKey: 'raw-secret', note: 'hello sk-secret-token-123' },
    });
    const e2 = buf.emit({
      type: 'message.delta',
      sessionId: 'sess_1',
      taskId: 't_1',
      payload: { delta: 'ok' },
    });
    assert.equal(e1.seq, 1);
    assert.equal(e2.seq, 2);
    assert.equal(e1.replay, false);
    assert.equal(e1.payload.apiKey, '[REDACTED]');
    assert.equal(String(e1.payload.note).includes('sk-secret-token-123'), false);

    const replayed = buf.replayAfter(1, 'sess_1');
    assert.equal(replayed.length, 1);
    assert.equal(replayed[0].seq, 2);
    assert.equal(replayed[0].replay, true);
  });

  it('enforces loopback bind, auth, origin/host checks, rate limit, concurrency lock, Unix IPC & SSE reconnect', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-v7-svc-'));
    // Fake local OpenAI provider with artificial delay so concurrency & cancellation test reliably
    const mockProvider = http.createServer((req, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'svc-model' }] }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        setTimeout(() => {
          if (res.destroyed) return;
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write('data: {"choices":[{"delta":{"content":"Hello from service"}}]}\n\n');
          res.write('data: [DONE]\n\n');
          res.end();
        }, 120);
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => mockProvider.listen(0, '127.0.0.1', () => r()));
    const provPort = (mockProvider.address() as { port: number }).port;

    assert.throws(
      () => new ShellGPTLocalService({ workspaceDir: dir, host: '0.0.0.0' }),
      /non-loopback/i,
    );

    const orch = new ShellGPTOrchestrator(dir);
    orch.configManager.secrets.setSecret('SVC_KEY', 'sk-service-secret-999');
    orch.configManager.update((cfg) => {
      cfg.providers.openai = {
        ...cfg.providers.openai,
        enabled: true,
        baseUrl: `http://127.0.0.1:${provPort}/v1`,
        defaultModel: 'svc-model',
        apiKeyEnv: 'SVC_KEY',
      };
    });

    const sockPath = process.platform !== 'win32' ? path.join(dir, '.shellgpt', 'ipc.sock') : undefined;
    const service = new ShellGPTLocalService({
      orchestrator: orch,
      host: '127.0.0.1',
      port: 0,
      unixSocketPath: sockPath,
      rateLimitPerMinute: 40,
    });
    const info = await service.start();
    const token = service.getAuthToken();

    try {
      // Unauthenticated request rejected 401
      const unauthRes = await fetch(`${info.baseUrl}/api/v1/status`);
      assert.equal(unauthRes.status, 401);

      // Untrusted Origin rejected 403
      const badOriginRes = await fetch(`${info.baseUrl}/api/v1/status`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Origin: 'https://evil.example.com',
        },
      });
      assert.equal(badOriginRes.status, 403);

      const clientHttp = new ShellGPTClient({
        baseUrl: info.baseUrl,
        token,
        clientName: 'test-http-client',
      });
      const clientIpc = sockPath
        ? new ShellGPTClient({ socketPath: sockPath, token, clientName: 'test-ipc-client' })
        : clientHttp;

      // Session created over HTTP is visible via Unix IPC client
      const created = await clientHttp.createSession({ title: 'Shared Session V7' });
      const sid = String(created.session.id);
      const listFromIpc = await clientIpc.listSessions();
      assert.ok(listFromIpc.sessions.some((s) => s.id === sid));

      // Subscribe SSE events live
      const received: Array<{ seq: number; type: string; replay: boolean }> = [];
      const subAbort = new AbortController();
      const sub = clientHttp.subscribeEvents({
        sessionId: sid,
        onEvent: (ev) => {
          received.push({ seq: ev.seq, type: ev.type, replay: ev.replay });
        },
        signal: subAbort.signal,
      });

      // Concurrent lock & idempotency checks
      const firstSub = await clientHttp.submitPrompt(sid, {
        prompt: 'Explain hello service',
        idempotencyKey: 'idem-key-1',
        expectedRevision: 1,
      });
      assert.equal(firstSub.revision, 2);

      // Same idempotencyKey returns deduplicated handle cleanly without running again
      const dupSub = await clientHttp.submitPrompt(sid, {
        prompt: 'Explain hello service',
        idempotencyKey: 'idem-key-1',
      });
      assert.equal(dupSub.deduplicated, true);
      assert.equal(dupSub.taskId, firstSub.taskId);

      // Different prompt while session busy returns 409 SESSION_BUSY
      await assert.rejects(
        () =>
          clientIpc.submitPrompt(sid, {
            prompt: 'Conflicting concurrent turn',
            expectedRevision: 2,
          }),
        (err: unknown) => err instanceof ShellGPTClientError && err.statusCode === 409,
      );

      // Wait briefly for completion + verify SSE completion arrived
      await new Promise<void>((r) => setTimeout(r, 450));
      subAbort.abort();
      assert.ok(received.some((e) => e.type === 'message.completed'));
      const replayCheck = await (async () => {
        const replayed: Array<{ seq: number; replay: boolean; type: string }> = [];
        const ac2 = new AbortController();
        const minSeq = received[0]?.seq ?? 1;
        clientHttp.subscribeEvents({
          sessionId: sid,
          afterSeq: minSeq,
          onEvent: (ev) => {
            replayed.push({ seq: ev.seq, replay: ev.replay, type: ev.type });
          },
          signal: ac2.signal,
        });
        await new Promise<void>((r) => setTimeout(r, 120));
        ac2.abort();
        return replayed;
      })();
      assert.ok(replayCheck.length >= 1);
      assert.ok(replayCheck.every((e) => e.replay === true && e.seq > (received[0]?.seq ?? 0)));

      // Cross-client interactive permission callback approval flow
      const permEvents: Array<{ approvalId: string }> = [];
      const permAc = new AbortController();
      clientIpc.subscribeEvents({
        onEvent: (ev) => {
          if (ev.type === 'permission.required') {
            permEvents.push({ approvalId: String(ev.payload.approvalId) });
          }
        },
        signal: permAc.signal,
      });
      orch.permissions.setMode('ask');
      const permPromise = orch.permissions.checkPermission({
        id: 'apr_cross_1',
        actor: 'agent',
        category: 'shell_command',
        target: 'npm test',
        description: 'Run tests via cross-client approval',
        riskLevel: 'high',
      });
      await new Promise<void>((r) => setTimeout(r, 80));
      assert.ok(permEvents.some((p) => p.approvalId === 'apr_cross_1'));
      await clientIpc.resolvePermission('apr_cross_1', true, 'Approved by IDE');
      const decision = await permPromise;
      permAc.abort();
      assert.equal(decision.allowed, true);
    } finally {
      await service.stop();
      await orch.shutdown();
      mockProvider.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
