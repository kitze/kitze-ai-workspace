import { describe, expect, it, vi } from "vitest";
import {
  applyStreamChunkToMessage,
  createSseStreamTransport,
  deriveThreadTitle,
  extractChatErrorMessage,
  groupModelsByProvider,
  groupThreadsForSidebar,
  parseSseEventBlock,
  type ChatFolder,
  type ChatMessage,
  type ChatThread,
  type StreamChunk,
} from "../../core";

function createByteStream(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = chunks[index];
      if (!next) {
        controller.close();
        return;
      }
      index += 1;
      controller.enqueue(next);
    },
  });
}

describe("parseSseEventBlock", () => {
  it("parses Laravel Go/Rust/PHP SSE text, reasoning, tool, and finish frames", () => {
    expect(
      parseSseEventBlock('data: {"type":"text-delta","delta":"Hello "}')
    ).toEqual([{ type: "text-delta", delta: "Hello " }]);

    expect(
      parseSseEventBlock('data: {"type":"reasoning-delta","delta":"Plan"}')
    ).toEqual([{ type: "reasoning-delta", delta: "Plan" }]);

    expect(
      parseSseEventBlock(
        'data: {"type":"tool-approval-request","toolCallId":"tc1","approvalId":"ap1","toolName":"delete_todo","input":{"id":42}}'
      )
    ).toEqual([
      {
        type: "tool-approval-request",
        toolCallId: "tc1",
        approvalId: "ap1",
        toolName: "delete_todo",
        input: { id: 42 },
        status: "pending",
      },
    ]);

    expect(
      parseSseEventBlock(
        'data: {"type":"finish","threadId":"th-9","messageId":"msg-9"}'
      )
    ).toEqual([{ type: "finish", threadId: "th-9", messageId: "msg-9" }]);
  });

  it("ignores comments and [DONE] sentinels and joins multi-line data frames", () => {
    expect(parseSseEventBlock(": keep-alive\ndata: [DONE]")).toEqual([]);

    const multiline = [
      'data: {"type":"text-delta",',
      'data: "delta":"joined"}',
    ].join("\r\n");
    expect(parseSseEventBlock(multiline)).toEqual([
      { type: "text-delta", delta: "joined" },
    ]);
  });

  it("parses OpenAI-compatible choices delta SSE frames", () => {
    const chunks = parseSseEventBlock(
      'data: {"choices":[{"delta":{"reasoning_content":"Think","content":"Answer"},"finish_reason":null}]}'
    );
    expect(chunks).toEqual([
      { type: "reasoning-delta", delta: "Think" },
      { type: "text-delta", delta: "Answer" },
    ]);
  });

  it("parses Vercel AI SDK legacy data stream protocol lines", () => {
    const block = [
      'g:"checking docs"',
      '0:"Hello world"',
      'd:{"finishReason":"stop","usage":{"totalTokens":12}}',
    ].join("\n");
    expect(parseSseEventBlock(block)).toEqual([
      { type: "reasoning-delta", delta: "checking docs" },
      { type: "text-delta", delta: "Hello world" },
      { type: "finish", usage: { totalTokens: 12 } },
    ]);
  });

  it("supports custom event parsers with fallback", () => {
    const custom = (raw: string, eventName?: string): StreamChunk | undefined => {
      if (eventName === "token") {
        return { type: "text-delta", delta: `[${raw}]` };
      }
      return undefined;
    };

    expect(parseSseEventBlock("event: token\ndata: ping", custom)).toEqual([
      { type: "text-delta", delta: "[ping]" },
    ]);
    expect(
      parseSseEventBlock('data: {"type":"error","error":"Quota exceeded"}', custom)
    ).toEqual([{ type: "error", error: "Quota exceeded" }]);
  });

  it("preserves leading/trailing whitespace and numeric/boolean plain-text SSE frames", () => {
    expect(parseSseEventBlock("data: Hello ")).toEqual([
      { type: "text-delta", delta: "Hello " },
    ]);
    expect(parseSseEventBlock("data:  world")).toEqual([
      { type: "text-delta", delta: " world" },
    ]);
    expect(parseSseEventBlock("data: 42")).toEqual([
      { type: "text-delta", delta: "42" },
    ]);
    expect(parseSseEventBlock("data: true")).toEqual([
      { type: "text-delta", delta: "true" },
    ]);
  });
});

describe("createSseStreamTransport", () => {
  it("streams chunks split across arbitrary UTF-8 byte boundaries and sends async headers", async () => {
    const encoder = new TextEncoder();
    const fullPayload = [
      'data: {"type":"reasoning-delta","delta":"Step 1"}\n\n',
      'data: {"type":"text-delta","delta":"Hi 🚀"}\n\n',
      'data: {"type":"finish","threadId":"srv-1","messageId":"m-1"}\n\n',
    ].join("");
    const allBytes = encoder.encode(fullPayload);

    // Slice into tiny 7-byte chunks so UTF-8 emoji and SSE delimiters split mid-sequence.
    const slices: Uint8Array[] = [];
    for (let i = 0; i < allBytes.length; i += 7) {
      slices.push(allBytes.slice(i, i + 7));
    }

    const fetchMock = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(createByteStream(slices), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      })
    );

    const transport = createSseStreamTransport("/api/chat", {
      fetch: fetchMock,
      headers: async () => ({ "X-XSRF-TOKEN": "csrf-abc" }),
    });

    const controller = new AbortController();
    const collected: StreamChunk[] = [];

    for await (const chunk of transport.send({
      threadId: null,
      message: "Hello",
      messages: [],
      provider: "openai",
      model: "gpt-5",
      effort: "high",
      signal: controller.signal,
    })) {
      collected.push(chunk);
    }

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("/api/chat");
    expect((init?.headers as Record<string, string>)["X-XSRF-TOKEN"]).toBe(
      "csrf-abc"
    );
    expect(JSON.parse(String(init?.body))).toMatchObject({
      threadId: null,
      message: "Hello",
      provider: "openai",
      model: "gpt-5",
      effort: "high",
    });

    expect(collected).toEqual([
      { type: "reasoning-delta", delta: "Step 1" },
      { type: "text-delta", delta: "Hi 🚀" },
      { type: "finish", threadId: "srv-1", messageId: "m-1" },
    ]);
  });

  it("unwraps JSON error responses on non-2xx status", async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(JSON.stringify({ error: "Insufficient AI credits" }), {
        status: 402,
        headers: { "Content-Type": "application/json" },
      })
    );

    const transport = createSseStreamTransport("/api/chat", { fetch: fetchMock });

    await expect(async () => {
      for await (const _chunk of transport.send({
        threadId: "t1",
        message: "Hi",
        messages: [],
        signal: new AbortController().signal,
      })) {
        // consume
      }
    }).rejects.toThrow("Insufficient AI credits");
  });

  it("stops immediately on [DONE] without waiting for EOF and cancels reader on early break", async () => {
    const encoder = new TextEncoder();
    const cancelSpy = vi.fn().mockResolvedValue(undefined);
    let pulledOnce = false;
    const hangingStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!pulledOnce) {
          pulledOnce = true;
          controller.enqueue(
            encoder.encode(
              'data: {"type":"text-delta","delta":"Final"}\n\ndata: [DONE]\n\n'
            )
          );
        }
        // Intentionally never close the stream
      },
      cancel: cancelSpy,
    });

    const fetchMock = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(hangingStream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      })
    );

    const transport = createSseStreamTransport("/api/chat", { fetch: fetchMock });
    const chunks: StreamChunk[] = [];
    for await (const chunk of transport.send({
      threadId: "t1",
      message: "Hi",
      messages: [],
      signal: new AbortController().signal,
    })) {
      chunks.push(chunk);
    }
    expect(chunks).toEqual([{ type: "text-delta", delta: "Final" }]);
    expect(cancelSpy).toHaveBeenCalledTimes(1);
  });

  it("rejects non-streaming 200 JSON responses instead of silently returning empty reply", async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(JSON.stringify({ id: "cmpl-1", choices: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );

    const transport = createSseStreamTransport("/api/chat", { fetch: fetchMock });
    await expect(async () => {
      for await (const _chunk of transport.send({
        threadId: "t1",
        message: "Hi",
        messages: [],
        signal: new AbortController().signal,
      })) {
        // consume
      }
    }).rejects.toThrow(/streaming SSE/i);
  });
});

describe("core helpers", () => {
  it("applies stream chunks immutably onto assistant messages", () => {
    let msg: ChatMessage = {
      id: "local-1",
      role: "assistant",
      content: "",
      status: "streaming",
    };

    msg = applyStreamChunkToMessage(msg, {
      type: "reasoning-delta",
      delta: "Thinking",
    });
    msg = applyStreamChunkToMessage(msg, {
      type: "text-delta",
      delta: "Hello",
    });
    msg = applyStreamChunkToMessage(msg, {
      type: "tool-input-available",
      toolCallId: "c1",
      toolName: "list_todos",
      input: { done: false },
    });
    msg = applyStreamChunkToMessage(msg, {
      type: "finish",
      messageId: "persisted-1",
    });

    expect(msg.id).toBe("persisted-1");
    expect(msg.reasoning).toBe("Thinking");
    expect(msg.content).toBe("Hello");
    expect(msg.parts).toHaveLength(1);
    expect(msg.status).toBe("complete");
  });

  it("groups threads cleanly into pinned, folder buckets, and unfiled with search", () => {
    const folders: ChatFolder[] = [
      { id: "f1", name: "Backend" },
      { id: "f2", name: "Empty" },
    ];
    const threads: ChatThread[] = [
      { id: "t1", title: "Pinned API", folderId: "f1", pinned: true },
      { id: "t2", title: "Rust Migration", folderId: "f1", pinned: false },
      { id: "t3", title: "Random Note", folderId: null, pinned: false },
      { id: "t4", title: "Orphaned Folder Thread", folderId: "missing", pinned: false },
    ];

    const grouped = groupThreadsForSidebar(threads, folders);
    expect(grouped.pinned.map((t) => t.id)).toEqual(["t1"]);
    expect(grouped.byFolder.f1?.map((t) => t.id)).toEqual(["t2"]);
    expect(grouped.byFolder.f2).toEqual([]);
    expect(grouped.unfiled.map((t) => t.id)).toEqual(["t3", "t4"]);

    const searched = groupThreadsForSidebar(threads, folders, {
      searchQuery: "rust",
    });
    expect(searched.visible.map((t) => t.id)).toEqual(["t2"]);
  });

  it("extracts JSON errors, derives titles, and groups models by provider", () => {
    expect(extractChatErrorMessage(new Error('{"error":"Rate limited"}'))).toBe(
      "Rate limited"
    );
    expect(deriveThreadTitle("   Build a clean React chat shell   ", 20)).toBe(
      "Build a clean Rea..."
    );

    const grouped = groupModelsByProvider(
      [
        { id: "gpt-5", name: "GPT-5", provider: "openai" },
        { id: "claude-4", name: "Claude 4", provider: "anthropic" },
        { id: "gpt-4o", name: "GPT-4o", provider: "openai" },
      ],
      [
        { id: "openai", name: "OpenAI" },
        { id: "anthropic", name: "Anthropic" },
      ]
    );
    expect(grouped).toHaveLength(2);
    expect(grouped[0]?.label).toBe("OpenAI");
    expect(grouped[0]?.models.map((m) => m.id)).toEqual(["gpt-5", "gpt-4o"]);
  });
});
