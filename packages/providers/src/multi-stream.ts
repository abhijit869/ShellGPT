import * as crypto from 'node:crypto';
import type { GenerateRequest, GenerateResponse, ToolCallRequest } from './index.ts';

async function readSseFrames(
  body: ReadableStream<Uint8Array>,
  onFrame: (frame: string) => void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let totalBytes = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      totalBytes += next.value.byteLength;
      if (totalBytes > 8 * 1024 * 1024) {
        throw new Error('Provider SSE stream exceeded 8 MiB response limit.');
      }
      buffer += decoder.decode(next.value, { stream: true }).replace(/\r\n/g, '\n');
      let sep: number;
      while ((sep = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        if (frame.trim()) onFrame(frame);
      }
    }
    if (buffer.trim()) onFrame(buffer);
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function extractSseData(frame: string): string {
  return frame
    .split('\n')
    .filter((l) => l.startsWith('data:'))
    .map((l) => l.slice(5).trimStart())
    .join('\n');
}

export async function streamAnthropic(options: {
  endpoint: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  providerId: string;
  model: string;
  signal: AbortSignal;
  onChunk: (delta: { text?: string; toolCall?: ToolCallRequest }) => void;
}): Promise<{
  id: string;
  text: string;
  toolCalls: ToolCallRequest[];
  inputTokens?: number;
  outputTokens?: number;
}> {
  const res = await fetch(options.endpoint, {
    method: 'POST',
    headers: options.headers,
    body: JSON.stringify({ ...options.body, stream: true }),
    signal: options.signal,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`HTTP ${res.status} from ${options.providerId}: ${errText.slice(0, 300)}`);
  }

  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('text/event-stream') || !res.body) {
    const data = (await res.json()) as {
      id?: string;
      content?: Array<{ type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown> }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    const textParts: string[] = [];
    const toolCalls: ToolCallRequest[] = [];
    for (const block of data.content || []) {
      if (block.type === 'text' && block.text) {
        textParts.push(block.text);
        options.onChunk({ text: block.text });
      }
      if (block.type === 'tool_use' && block.name) {
        const tc: ToolCallRequest = {
          id: block.id || `toolu_${crypto.randomUUID().slice(0, 8)}`,
          name: block.name,
          arguments: block.input || {},
        };
        toolCalls.push(tc);
        options.onChunk({ toolCall: tc });
      }
    }
    return {
      id: data.id || `msg_${crypto.randomUUID().slice(0, 8)}`,
      text: textParts.join('\n'),
      toolCalls,
      inputTokens: data.usage?.input_tokens,
      outputTokens: data.usage?.output_tokens,
    };
  }

  let msgId = `msg_${crypto.randomUUID().slice(0, 8)}`;
  let text = '';
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;
  const activeBlocks = new Map<number, { type: string; id?: string; name?: string; jsonBuf: string }>();
  const toolCalls: ToolCallRequest[] = [];

  await readSseFrames(res.body, (frame) => {
    const rawData = extractSseData(frame);
    if (!rawData || rawData === '[DONE]') return;
    let ev: Record<string, unknown>;
    try {
      ev = JSON.parse(rawData) as Record<string, unknown>;
    } catch {
      return;
    }

    const evType = String(ev.type || '');
    if (evType === 'message_start') {
      const m = ev.message as { id?: string; usage?: { input_tokens?: number } } | undefined;
      if (m?.id) msgId = m.id;
      if (typeof m?.usage?.input_tokens === 'number') inputTokens = m.usage.input_tokens;
    } else if (evType === 'content_block_start') {
      const idx = Number(ev.index ?? 0);
      const cb = (ev.content_block || {}) as { type?: string; id?: string; name?: string };
      activeBlocks.set(idx, {
        type: String(cb.type || 'text'),
        id: cb.id,
        name: cb.name,
        jsonBuf: '',
      });
    } else if (evType === 'content_block_delta') {
      const idx = Number(ev.index ?? 0);
      const delta = (ev.delta || {}) as { type?: string; text?: string; partial_json?: string };
      if (delta.type === 'text_delta' && typeof delta.text === 'string') {
        text += delta.text;
        options.onChunk({ text: delta.text });
      } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
        const blk = activeBlocks.get(idx);
        if (blk) blk.jsonBuf += delta.partial_json;
      }
    } else if (evType === 'content_block_stop') {
      const idx = Number(ev.index ?? 0);
      const blk = activeBlocks.get(idx);
      if (blk && blk.type === 'tool_use' && blk.name) {
        let parsedArgs: Record<string, unknown> = {};
        try {
          parsedArgs = blk.jsonBuf ? (JSON.parse(blk.jsonBuf) as Record<string, unknown>) : {};
        } catch {
          parsedArgs = {};
        }
        const tc: ToolCallRequest = {
          id: blk.id || `toolu_${crypto.randomUUID().slice(0, 8)}`,
          name: blk.name,
          arguments: parsedArgs,
        };
        toolCalls.push(tc);
        options.onChunk({ toolCall: tc });
      }
      activeBlocks.delete(idx);
    } else if (evType === 'message_delta') {
      const u = ev.usage as { output_tokens?: number } | undefined;
      if (typeof u?.output_tokens === 'number') outputTokens = u.output_tokens;
    }
  });

  return { id: msgId, text, toolCalls, inputTokens, outputTokens };
}

export async function streamGemini(options: {
  endpoint: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  providerId: string;
  model: string;
  signal: AbortSignal;
  onChunk: (delta: { text?: string; toolCall?: ToolCallRequest }) => void;
}): Promise<{
  id: string;
  text: string;
  toolCalls: ToolCallRequest[];
  inputTokens?: number;
  outputTokens?: number;
}> {
  const res = await fetch(options.endpoint, {
    method: 'POST',
    headers: options.headers,
    body: JSON.stringify(options.body),
    signal: options.signal,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`HTTP ${res.status} from ${options.providerId}: ${errText.slice(0, 300)}`);
  }

  let text = '';
  const toolCalls: ToolCallRequest[] = [];
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;

  const consumePayload = (data: Record<string, unknown>) => {
    const candidates = Array.isArray(data.candidates)
      ? (data.candidates as Array<{ content?: { parts?: Array<{ text?: string; functionCall?: { name: string; args?: Record<string, unknown> } }> } }>)
      : [];
    const parts = candidates[0]?.content?.parts || [];
    for (const p of parts) {
      if (typeof p.text === 'string' && p.text) {
        text += p.text;
        options.onChunk({ text: p.text });
      }
      if (p.functionCall?.name) {
        const tc: ToolCallRequest = {
          id: `call_${crypto.randomUUID().slice(0, 8)}`,
          name: p.functionCall.name,
          arguments: p.functionCall.args || {},
        };
        toolCalls.push(tc);
        options.onChunk({ toolCall: tc });
      }
    }
    const um = data.usageMetadata as { promptTokenCount?: number; candidatesTokenCount?: number } | undefined;
    if (typeof um?.promptTokenCount === 'number') inputTokens = um.promptTokenCount;
    if (typeof um?.candidatesTokenCount === 'number') outputTokens = um.candidatesTokenCount;
  };

  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('text/event-stream') || !res.body) {
    const json = (await res.json()) as Record<string, unknown>;
    consumePayload(json);
  } else {
    await readSseFrames(res.body, (frame) => {
      const rawData = extractSseData(frame);
      if (!rawData || rawData === '[DONE]') return;
      try {
        consumePayload(JSON.parse(rawData) as Record<string, unknown>);
      } catch {
        // Ignore malformed SSE chunks
      }
    });
  }

  return {
    id: `gem_${crypto.randomUUID().slice(0, 8)}`,
    text,
    toolCalls,
    inputTokens,
    outputTokens,
  };
}

export type ProtocolPluginHandler = (params: {
  baseUrl: string;
  model: string;
  request: GenerateRequest;
  signal: AbortSignal;
  apiKey?: string;
  onChunk?: (delta: { text?: string; toolCall?: ToolCallRequest }) => void;
}) => Promise<GenerateResponse>;

export async function streamOpenAIResponses(options: {
  endpoint: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  providerId: string;
  model: string;
  signal: AbortSignal;
  onChunk: (delta: { text?: string; toolCall?: ToolCallRequest }) => void;
}): Promise<{
  id: string;
  text: string;
  toolCalls: ToolCallRequest[];
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}> {
  const res = await fetch(options.endpoint, {
    method: 'POST',
    headers: options.headers,
    body: JSON.stringify({ ...options.body, stream: true }),
    signal: options.signal,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`HTTP ${res.status} from ${options.providerId}: ${errText.slice(0, 300)}`);
  }

  let responseId = `resp_${crypto.randomUUID().slice(0, 8)}`;
  let text = '';
  const toolCalls: ToolCallRequest[] = [];
  const callBuffers = new Map<string, { callId: string; name: string; argsBuf: string }>();
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;
  let totalTokens: number | undefined;

  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('text/event-stream') || !res.body) {
    const data = (await res.json()) as {
      id?: string;
      output_text?: string;
      output?: Array<{
        type?: string;
        content?: Array<{ type?: string; text?: string }>;
        call_id?: string;
        name?: string;
        arguments?: string;
      }>;
      usage?: { input_tokens?: number; output_tokens?: number; total_tokens?: number };
    };
    if (data.id) responseId = data.id;
    const textParts: string[] = [];
    if (typeof data.output_text === 'string' && data.output_text) {
      textParts.push(data.output_text);
      options.onChunk({ text: data.output_text });
    }
    for (const item of data.output || []) {
      if (item.type === 'message' && Array.isArray(item.content) && !data.output_text) {
        for (const c of item.content) {
          if (c.text) {
            textParts.push(c.text);
            options.onChunk({ text: c.text });
          }
        }
      } else if (item.type === 'function_call' && item.name) {
        let parsedArgs: Record<string, unknown> = {};
        try {
          parsedArgs = item.arguments ? (JSON.parse(item.arguments) as Record<string, unknown>) : {};
        } catch {
          parsedArgs = {};
        }
        const tc: ToolCallRequest = {
          id: item.call_id || `call_${crypto.randomUUID().slice(0, 8)}`,
          name: item.name,
          arguments: parsedArgs,
        };
        toolCalls.push(tc);
        options.onChunk({ toolCall: tc });
      }
    }
    return {
      id: responseId,
      text: textParts.join('\n'),
      toolCalls,
      inputTokens: data.usage?.input_tokens,
      outputTokens: data.usage?.output_tokens,
      totalTokens: data.usage?.total_tokens,
    };
  }

  await readSseFrames(res.body, (frame) => {
    const rawData = extractSseData(frame);
    if (!rawData || rawData === '[DONE]') return;
    let ev: Record<string, unknown>;
    try {
      ev = JSON.parse(rawData) as Record<string, unknown>;
    } catch {
      return;
    }

    const evType = String(ev.type || '');
    if (evType === 'response.output_text.delta' && typeof ev.delta === 'string') {
      text += ev.delta;
      options.onChunk({ text: ev.delta });
    } else if (evType === 'response.output_item.added') {
      const item = ev.item as { id?: string; type?: string; call_id?: string; name?: string } | undefined;
      if (item?.type === 'function_call' && item.id) {
        callBuffers.set(item.id, {
          callId: item.call_id || item.id,
          name: item.name || '',
          argsBuf: '',
        });
      }
    } else if (evType === 'response.function_call_arguments.delta') {
      const itemId = String(ev.item_id || '');
      const delta = typeof ev.delta === 'string' ? ev.delta : '';
      const buf = callBuffers.get(itemId);
      if (buf) buf.argsBuf += delta;
    } else if (evType === 'response.output_item.done') {
      const item = ev.item as {
        id?: string;
        type?: string;
        call_id?: string;
        name?: string;
        arguments?: string;
      } | undefined;
      if (item?.type === 'function_call' && item.name) {
        const buf = item.id ? callBuffers.get(item.id) : undefined;
        const rawArgs = item.arguments ?? buf?.argsBuf ?? '{}';
        let parsedArgs: Record<string, unknown> = {};
        try {
          parsedArgs = rawArgs ? (JSON.parse(rawArgs) as Record<string, unknown>) : {};
        } catch {
          parsedArgs = {};
        }
        const tc: ToolCallRequest = {
          id: item.call_id || buf?.callId || `call_${crypto.randomUUID().slice(0, 8)}`,
          name: item.name,
          arguments: parsedArgs,
        };
        toolCalls.push(tc);
        options.onChunk({ toolCall: tc });
        if (item.id) callBuffers.delete(item.id);
      }
    } else if (evType === 'response.completed') {
      const resp = ev.response as {
        id?: string;
        usage?: { input_tokens?: number; output_tokens?: number; total_tokens?: number };
      } | undefined;
      if (resp?.id) responseId = resp.id;
      if (typeof resp?.usage?.input_tokens === 'number') inputTokens = resp.usage.input_tokens;
      if (typeof resp?.usage?.output_tokens === 'number') outputTokens = resp.usage.output_tokens;
      if (typeof resp?.usage?.total_tokens === 'number') totalTokens = resp.usage.total_tokens;
    }
  });

  return { id: responseId, text, toolCalls, inputTokens, outputTokens, totalTokens };
}
