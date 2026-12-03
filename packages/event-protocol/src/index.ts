import * as crypto from 'node:crypto';
import { z } from 'zod';

export const PROTOCOL_VERSION = 'v1' as const;

export const CanonicalEventTypeSchema = z.enum([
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
]);
export type CanonicalEventType = z.infer<typeof CanonicalEventTypeSchema>;

export const CanonicalStreamEventSchema = z.object({
  protocolVersion: z.literal(PROTOCOL_VERSION).default(PROTOCOL_VERSION),
  eventId: z.string().min(1),
  type: CanonicalEventTypeSchema,
  sessionId: z.string().min(1),
  taskId: z.string().optional(),
  seq: z.number().int().positive(),
  timestamp: z.string().min(1),
  replay: z.boolean().default(false),
  payload: z.record(z.string(), z.unknown()),
});
export type CanonicalStreamEvent = z.infer<typeof CanonicalStreamEventSchema>;

export type EventStreamListener = (event: CanonicalStreamEvent) => void;

/**
 * Redacts known secret strings recursively inside JSON payloads.
 */
function redactPayloadValue(
  value: unknown,
  redactFn: (text: string) => string,
  depth = 0,
): unknown {
  if (depth > 8) return '[truncated]';
  if (typeof value === 'string') return redactFn(value);
  if (Array.isArray(value)) return value.map((item) => redactPayloadValue(item, redactFn, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      if (/(?:api[_-]?key|token|secret|password|authorization|credential)/i.test(k) && typeof v === 'string') {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactPayloadValue(v, redactFn, depth + 1);
      }
    }
    return out;
  }
  return value;
}

/**
 * Sequential replay buffer guaranteeing monotonic event ordering (`seq`), secret redaction,
 * and unambiguous `replay: true` tagging for reconnecting CLI/Desktop/IDE/Web clients.
 */
export class EventStreamBuffer {
  private seq = 0;
  private readonly history: CanonicalStreamEvent[] = [];
  private readonly listeners = new Set<EventStreamListener>();
  private readonly maxHistory: number;
  private readonly redactFn: (text: string) => string;

  constructor(options: { maxHistory?: number; redactFn?: (text: string) => string } = {}) {
    this.maxHistory = options.maxHistory ?? 2000;
    this.redactFn = options.redactFn ?? ((s) => s);
  }

  public getCurrentSeq(): number {
    return this.seq;
  }

  public emit(params: {
    type: CanonicalEventType;
    sessionId: string;
    taskId?: string;
    payload?: Record<string, unknown>;
  }): CanonicalStreamEvent {
    this.seq += 1;
    const redactedPayload = redactPayloadValue(params.payload ?? {}, this.redactFn) as Record<
      string,
      unknown
    >;
    const ev: CanonicalStreamEvent = {
      protocolVersion: PROTOCOL_VERSION,
      eventId: `evt_${crypto.randomUUID().slice(0, 12)}`,
      type: params.type,
      sessionId: params.sessionId,
      ...(params.taskId ? { taskId: params.taskId } : {}),
      seq: this.seq,
      timestamp: new Date().toISOString(),
      replay: false,
      payload: redactedPayload,
    };
    this.history.push(ev);
    if (this.history.length > this.maxHistory) {
      this.history.shift();
    }
    for (const listener of Array.from(this.listeners)) {
      try {
        listener(ev);
      } catch {
        // Isolate misbehaving subscriber
      }
    }
    return ev;
  }

  public replayAfter(afterSeq = 0, sessionId?: string): CanonicalStreamEvent[] {
    return this.history
      .filter((ev) => ev.seq > afterSeq && (!sessionId || ev.sessionId === sessionId))
      .map((ev) => ({
        ...ev,
        replay: true,
      }));
  }

  public subscribe(listener: EventStreamListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

export function serializeSseEvent(event: CanonicalStreamEvent): string {
  return `id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

export function parseSseFrame(rawFrame: string): CanonicalStreamEvent | undefined {
  const dataLines: string[] = [];
  for (const line of rawFrame.split(/\r?\n/)) {
    if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart());
    }
  }
  if (dataLines.length === 0) return undefined;
  try {
    const parsed = JSON.parse(dataLines.join('\n'));
    const validated = CanonicalStreamEventSchema.safeParse(parsed);
    return validated.success ? validated.data : undefined;
  } catch {
    return undefined;
  }
}
