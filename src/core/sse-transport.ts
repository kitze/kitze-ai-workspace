import { extractChatErrorMessage } from "./helpers";
import type {
  StreamChunk,
  StreamRequest,
  StreamTransportObject,
  ToolApprovalStatus,
} from "./types";

export type HeadersInput =
  | Record<string, string>
  | (() => Record<string, string> | Promise<Record<string, string>>);

export interface SseStreamTransportOptions {
  /** HTTP method. Defaults to `"POST"`. */
  method?: string;
  /** Static headers or sync/async factory (useful for CSRF or Bearer tokens). */
  headers?: HeadersInput;
  /** Fetch credentials mode. Defaults to `"same-origin"`. */
  credentials?: RequestCredentials;
  /** Custom fetch implementation for tests or non-browser runtimes. */
  fetch?: typeof globalThis.fetch;
  /** Customize the JSON body sent to the streaming endpoint. */
  buildBody?: (request: StreamRequest) => unknown;
  /**
   * Custom SSE event parser. Return a `StreamChunk`, an array of chunks,
   * `null` to skip, or `undefined` to fall back to the built-in parser.
   */
  parseEvent?: (
    rawData: string,
    eventName?: string
  ) => StreamChunk | StreamChunk[] | null | undefined;
  /** Customize error extraction from non-2xx responses. */
  parseError?: (response: Response) => Promise<string>;
}

interface RawSsePayload {
  type?: string;
  delta?: string;
  textDelta?: string;
  text?: string;
  reasoning?: string;
  threadId?: string;
  thread_id?: string;
  messageId?: string;
  message_id?: string;
  title?: string;
  toolCallId?: string;
  tool_call_id?: string;
  approvalId?: string;
  approval_id?: string;
  toolName?: string;
  tool_name?: string;
  input?: unknown;
  output?: unknown;
  status?: ToolApprovalStatus;
  error?: string;
  errorText?: string;
  message?: string;
  usage?: Record<string, unknown>;
  choices?: Array<{
    delta?: {
      content?: string | null;
      reasoning_content?: string | null;
      reasoning?: string | null;
    };
    finish_reason?: string | null;
  }>;
}

function parseJsonPayloadToChunks(payload: RawSsePayload): StreamChunk[] {
  const chunks: StreamChunk[] = [];

  // OpenAI-compatible SSE shape: { choices: [{ delta: { content, reasoning_content } }] }
  if (Array.isArray(payload.choices) && payload.choices.length > 0) {
    const first = payload.choices[0];
    const reasoningChunk =
      first?.delta?.reasoning_content ?? first?.delta?.reasoning;
    if (typeof reasoningChunk === "string" && reasoningChunk.length > 0) {
      chunks.push({ type: "reasoning-delta", delta: reasoningChunk });
    }
    if (typeof first?.delta?.content === "string" && first.delta.content.length > 0) {
      chunks.push({ type: "text-delta", delta: first.delta.content });
    }
    if (first?.finish_reason) {
      chunks.push({
        type: "finish",
        threadId: payload.threadId ?? payload.thread_id,
        messageId: payload.messageId ?? payload.message_id,
        usage: payload.usage,
      });
    }
    return chunks;
  }

  switch (payload.type) {
    case "text-delta":
    case "text": {
      const delta = payload.delta ?? payload.textDelta ?? payload.text;
      if (typeof delta === "string" && delta.length > 0) {
        chunks.push({ type: "text-delta", delta });
      }
      break;
    }

    case "reasoning-delta":
    case "reasoning": {
      const delta = payload.delta ?? payload.textDelta ?? payload.reasoning ?? payload.text;
      if (typeof delta === "string" && delta.length > 0) {
        chunks.push({ type: "reasoning-delta", delta });
      }
      break;
    }

    case "tool-input-available":
      chunks.push({
        type: "tool-input-available",
        toolCallId: payload.toolCallId ?? payload.tool_call_id,
        toolName: payload.toolName ?? payload.tool_name,
        input: payload.input,
      });
      break;

    case "tool-output-available":
      chunks.push({
        type: "tool-output-available",
        toolCallId: payload.toolCallId ?? payload.tool_call_id,
        toolName: payload.toolName ?? payload.tool_name,
        output: payload.output,
      });
      break;

    case "tool-approval-request":
      chunks.push({
        type: "tool-approval-request",
        toolCallId: payload.toolCallId ?? payload.tool_call_id,
        approvalId: payload.approvalId ?? payload.approval_id,
        toolName: payload.toolName ?? payload.tool_name,
        input: payload.input,
        status: payload.status ?? "pending",
      });
      break;

    case "thread-created": {
      const threadId = payload.threadId ?? payload.thread_id;
      if (typeof threadId === "string" && threadId) {
        chunks.push({
          type: "thread-created",
          threadId,
          title: payload.title,
        });
      }
      break;
    }

    case "finish":
    case "done":
      chunks.push({
        type: "finish",
        threadId: payload.threadId ?? payload.thread_id,
        messageId: payload.messageId ?? payload.message_id,
        usage: payload.usage,
      });
      break;

    case "error":
      chunks.push({
        type: "error",
        error:
          payload.error ??
          payload.errorText ??
          payload.message ??
          "The AI stream returned an error.",
      });
      break;

    default: {
      // Support raw `{ delta: "..." }` payloads without an explicit type.
      if (typeof payload.delta === "string" && payload.delta.length > 0) {
        chunks.push({ type: "text-delta", delta: payload.delta });
      } else if (typeof payload.type === "string" && payload.type.length > 0) {
        // Ignore control frames like "start", "start-step", "finish-step", "text-start", "text-end"
        if (
          payload.type !== "start" &&
          payload.type !== "start-step" &&
          payload.type !== "finish-step" &&
          payload.type !== "text-start" &&
          payload.type !== "text-end" &&
          payload.type !== "reasoning-start" &&
          payload.type !== "reasoning-end"
        ) {
          chunks.push({
            type: "part",
            part: payload as Record<string, unknown> & { type: string },
          });
        }
      }
      break;
    }
  }

  return chunks;
}

/**
 * Parses a Vercel AI SDK legacy data-stream line (`0:"text"`, `g:"reasoning"`,
 * `3:"error"`, `d:{"finishReason":"stop"}`) if matched.
 */
function parseLegacyDataStreamLine(line: string): StreamChunk | null {
  const match = /^([0-9a-z]):(.*)$/.exec(line);
  if (!match) {
    return null;
  }

  const code = match[1];
  const rawValue = match[2] ?? "";

  try {
    const parsed: unknown = JSON.parse(rawValue);
    if (code === "0" && typeof parsed === "string") {
      return { type: "text-delta", delta: parsed };
    }
    if (code === "g" && typeof parsed === "string") {
      return { type: "reasoning-delta", delta: parsed };
    }
    if (code === "3" && typeof parsed === "string") {
      return { type: "error", error: parsed };
    }
    if (code === "d" && parsed && typeof parsed === "object") {
      const record = parsed as Record<string, unknown>;
      return {
        type: "finish",
        usage:
          record.usage && typeof record.usage === "object"
            ? (record.usage as Record<string, unknown>)
            : undefined,
      };
    }
  } catch {
    return null;
  }

  return null;
}

/**
 * Pure SSE event block parser.
 *
 * Understands:
 * - Standard SSE `data: {...}` frames from Laravel Go/Rust/PHP endpoints
 * - Vercel AI SDK UI Message Stream SSE frames
 * - OpenAI-compatible `choices[0].delta` SSE frames
 * - Vercel AI SDK legacy data-stream lines (`0:"..."`, `g:"..."`, `3:"..."`, `d:{...}`)
 */
interface ParsedSseBlockResult {
  chunks: StreamChunk[];
  done: boolean;
  sawFrame: boolean;
}

function parseSseEventBlockDetailed(
  block: string,
  customParser?: SseStreamTransportOptions["parseEvent"]
): ParsedSseBlockResult {
  const lines = block.split(/\r?\n/);
  const dataLines: string[] = [];
  const legacyChunks: StreamChunk[] = [];
  let eventName: string | undefined;
  let sawCommentOrControl = false;

  for (const line of lines) {
    if (!line) {
      continue;
    }
    if (line.startsWith(":")) {
      sawCommentOrControl = true;
      continue;
    }

    if (line.startsWith("event:")) {
      eventName = line.slice(6).trim();
      sawCommentOrControl = true;
      continue;
    }

    if (line.startsWith("data:")) {
      const value = line.slice(5);
      dataLines.push(value.startsWith(" ") ? value.slice(1) : value);
      continue;
    }

    if (line.startsWith("id:") || line.startsWith("retry:")) {
      sawCommentOrControl = true;
      continue;
    }

    const legacy = parseLegacyDataStreamLine(line.trim());
    if (legacy) {
      legacyChunks.push(legacy);
    }
  }

  if (dataLines.length === 0) {
    return {
      chunks: legacyChunks,
      done: false,
      sawFrame: legacyChunks.length > 0 || sawCommentOrControl,
    };
  }

  const rawData = dataLines.join("\n");
  if (rawData.length === 0) {
    return {
      chunks: legacyChunks,
      done: false,
      sawFrame: true,
    };
  }

  if (rawData.trim() === "[DONE]") {
    return {
      chunks: legacyChunks,
      done: true,
      sawFrame: true,
    };
  }

  if (customParser) {
    const customResult = customParser(rawData, eventName);
    if (customResult !== undefined) {
      if (customResult === null) {
        return { chunks: legacyChunks, done: false, sawFrame: true };
      }
      return {
        chunks: Array.isArray(customResult)
          ? [...legacyChunks, ...customResult]
          : [...legacyChunks, customResult],
        done: false,
        sawFrame: true,
      };
    }
  }

  try {
    const parsed: unknown = JSON.parse(rawData);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const record = parsed as RawSsePayload;
      if (!record.type && eventName) {
        record.type = eventName;
      }
      return {
        chunks: [...legacyChunks, ...parseJsonPayloadToChunks(record)],
        done: false,
        sawFrame: true,
      };
    }
  } catch {
    // Plain text SSE data line fallback when not a JSON object.
  }

  if (eventName === "error") {
    return {
      chunks: [...legacyChunks, { type: "error", error: rawData }],
      done: false,
      sawFrame: true,
    };
  }
  return {
    chunks: [...legacyChunks, { type: "text-delta", delta: rawData }],
    done: false,
    sawFrame: true,
  };
}

export function parseSseEventBlock(
  block: string,
  customParser?: SseStreamTransportOptions["parseEvent"]
): StreamChunk[] {
  return parseSseEventBlockDetailed(block, customParser).chunks;
}

async function defaultParseError(response: Response): Promise<string> {
  const fallback = `Chat request failed (${response.status})`;
  try {
    const text = await response.text();
    if (!text.trim()) {
      return fallback;
    }
    return extractChatErrorMessage(text, fallback);
  } catch {
    return fallback;
  }
}

function defaultBuildBody(request: StreamRequest): Record<string, unknown> {
  return {
    threadId: request.threadId,
    message: request.message,
    messages: request.messages.map((m) => ({
      id: m.id,
      role: m.role,
      content: m.content,
    })),
    provider: request.provider,
    model: request.model,
    effort: request.effort,
    regenerate: request.regenerate ?? false,
  };
}

export interface SseStreamTransport extends StreamTransportObject {
  send(request: StreamRequest): AsyncIterable<StreamChunk>;
}

/**
 * Creates a framework-agnostic SSE `StreamTransport` backed by `fetch` + `ReadableStream`.
 *
 * Works out of the box with Laravel Go/Rust/PHP SSE chat endpoints, OpenAI-compatible
 * SSE endpoints, and Vercel AI SDK streams (or any custom protocol via `parseEvent`).
 */
export function createSseStreamTransport(
  url: string,
  options: SseStreamTransportOptions = {}
): SseStreamTransport {
  const {
    method = "POST",
    headers: headersOption,
    credentials = "same-origin",
    fetch: fetchImpl,
    buildBody = defaultBuildBody,
    parseEvent,
    parseError = defaultParseError,
  } = options;

  return {
    async *send(request: StreamRequest): AsyncIterable<StreamChunk> {
      const resolvedFetch = fetchImpl ?? globalThis.fetch;
      if (typeof resolvedFetch !== "function") {
        throw new Error("Fetch API is not available in this environment.");
      }

      const customHeaders =
        typeof headersOption === "function"
          ? await headersOption()
          : (headersOption ?? {});

      const response = await resolvedFetch(url, {
        method,
        credentials,
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
          ...customHeaders,
        },
        body: JSON.stringify(buildBody(request)),
        signal: request.signal,
      });

      if (!response.ok) {
        const message = await parseError(response);
        throw new Error(message);
      }

      const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
      if (!parseEvent && contentType.includes("application/json")) {
        const bodyText = await response.text().catch(() => "");
        let message = "Expected a streaming SSE response, but received JSON.";
        if (bodyText.trim()) {
          try {
            const parsed: unknown = JSON.parse(bodyText);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              const rec = parsed as Record<string, unknown>;
              const errStr =
                typeof rec.error === "string"
                  ? rec.error
                  : typeof rec.message === "string"
                    ? rec.message
                    : typeof rec.detail === "string"
                      ? rec.detail
                      : null;
              if (errStr && errStr.trim()) {
                message = errStr.trim();
              }
            }
          } catch {
            // Keep default protocol mismatch message.
          }
        }
        throw new Error(message);
      }

      if (!response.body) {
        throw new Error("Streaming response body is unavailable.");
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let reachedEof = false;
      let streamDone = false;
      let sawProtocolFrame = false;
      let totalBytesRead = 0;

      try {
        while (!streamDone) {
          const { done, value } = await reader.read();
          if (done) {
            reachedEof = true;
            break;
          }
          totalBytesRead += value.byteLength;
          buffer += decoder.decode(value, { stream: true });

          // Support both double-newline SSE framing AND single-newline legacy data streams.
          if (buffer.includes("\n\n") || buffer.includes("\r\n\r\n")) {
            const blocks = buffer.split(/\r?\n\r?\n/);
            buffer = blocks.pop() ?? "";
            for (const block of blocks) {
              if (!block.trim()) {
                continue;
              }
              const parsed = parseSseEventBlockDetailed(block, parseEvent);
              if (parsed.sawFrame) {
                sawProtocolFrame = true;
              }
              for (const chunk of parsed.chunks) {
                yield chunk;
              }
              if (parsed.done) {
                streamDone = true;
                break;
              }
            }
          } else if (
            /^[0-9a-z]:/.test(buffer.trimStart()) &&
            buffer.includes("\n")
          ) {
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() ?? "";
            for (const line of lines) {
              if (!line.trim()) {
                continue;
              }
              const parsed = parseSseEventBlockDetailed(line, parseEvent);
              if (parsed.sawFrame) {
                sawProtocolFrame = true;
              }
              for (const chunk of parsed.chunks) {
                yield chunk;
              }
              if (parsed.done) {
                streamDone = true;
                break;
              }
            }
          }
        }

        if (!streamDone) {
          // Flush any multi-byte UTF-8 remainder in TextDecoder.
          buffer += decoder.decode();

          if (buffer.trim()) {
            const trailingBlocks = buffer.split(/\r?\n\r?\n/);
            for (const block of trailingBlocks) {
              if (!block.trim()) {
                continue;
              }
              const parsed = parseSseEventBlockDetailed(block, parseEvent);
              if (parsed.sawFrame) {
                sawProtocolFrame = true;
              }
              for (const chunk of parsed.chunks) {
                yield chunk;
              }
              if (parsed.done) {
                streamDone = true;
                break;
              }
            }
          }

          if (!sawProtocolFrame && !parseEvent) {
            if (totalBytesRead === 0) {
              throw new Error("Streaming response ended without any events.");
            }
            throw new Error(
              "Streaming response did not contain any valid SSE frames."
            );
          }
        }
      } finally {
        if (!reachedEof) {
          try {
            await reader.cancel();
          } catch {
            // Preserve the original stream error.
          }
        }
        reader.releaseLock();
      }
    },
  };
}
