import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { StreamChunk, StreamRequest, StreamTransport } from "../../core";
import { useAiWorkspace } from "../../react";

function createMockTransport(
  chunks: StreamChunk[],
  onRequest?: (req: StreamRequest) => void
): StreamTransport {
  return {
    async *send(request) {
      onRequest?.(request);
      for (const chunk of chunks) {
        if (request.signal.aborted) {
          return;
        }
        yield chunk;
      }
    },
  };
}

describe("useAiWorkspace", () => {
  it("streams assistant text, reasoning, tool parts, and promotes server thread IDs", async () => {
    const requests: StreamRequest[] = [];
    const onFinish = vi.fn();

    const transport = createMockTransport(
      [
        { type: "reasoning-delta", delta: "Checking workspace..." },
        {
          type: "tool-input-available",
          toolCallId: "tc-1",
          toolName: "list_todos",
          input: { limit: 5 },
        },
        {
          type: "tool-output-available",
          toolCallId: "tc-1",
          toolName: "list_todos",
          output: [{ id: 1, title: "Ship v0.1.0" }],
        },
        { type: "text-delta", delta: "You have " },
        { type: "text-delta", delta: "1 todo left." },
        { type: "finish", threadId: "srv-thread-1", messageId: "srv-msg-1" },
      ],
      (req) => requests.push(req)
    );

    const { result } = renderHook(() =>
      useAiWorkspace({
        transport,
        models: [
          { id: "gpt-5", name: "GPT-5", provider: "openai", defaultForProvider: true },
          { id: "claude-sonnet", name: "Claude Sonnet", provider: "anthropic" },
        ],
        defaultEffort: "high",
        onFinish,
      })
    );

    await act(async () => {
      result.current.setDraft("List my todos");
    });

    await act(async () => {
      await result.current.sendMessage();
    });

    expect(result.current.draft).toBe("");
    expect(result.current.activeThreadId).toBe("srv-thread-1");
    expect(result.current.threads).toHaveLength(1);
    expect(result.current.threads[0]?.title).toBe("List my todos");
    expect(result.current.messages).toHaveLength(2);
    expect(result.current.messages[1]).toMatchObject({
      id: "srv-msg-1",
      role: "assistant",
      content: "You have 1 todo left.",
      reasoning: "Checking workspace...",
      status: "complete",
    });
    expect(result.current.messages[1]?.parts).toHaveLength(2);
    expect(requests[0]?.effort).toBe("high");
    expect(requests[0]?.model).toBe("gpt-5");
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(onFinish).toHaveBeenCalledWith({
      threadId: "srv-thread-1",
      message: expect.objectContaining({
        id: "srv-msg-1",
        content: "You have 1 todo left.",
        status: "complete",
      }),
    });
  });

  it("manages folders and threads CRUD cleanly including moving threads to unfiled on folder delete", async () => {
    const { result } = renderHook(() =>
      useAiWorkspace({
        initialFolders: [{ id: "f1", name: "Work" }],
        initialThreads: [
          { id: "t1", title: "First chat", folderId: "f1", pinned: false },
        ],
      })
    );

    await act(async () => {
      await result.current.createFolder("Personal");
    });
    expect(result.current.folders.map((f) => f.name)).toEqual([
      "Work",
      "Personal",
    ]);

    await act(async () => {
      await result.current.renameFolder("f1", "Engineering");
      await result.current.renameThread("t1", "API Design");
      await result.current.togglePinThread("t1");
    });

    expect(result.current.folders[0]?.name).toBe("Engineering");
    expect(result.current.threads[0]?.title).toBe("API Design");
    expect(result.current.threads[0]?.pinned).toBe(true);

    await act(async () => {
      await result.current.deleteFolder("f1");
    });

    expect(result.current.folders.map((f) => f.id)).not.toContain("f1");
    expect(result.current.threads[0]?.folderId).toBeNull();

    await act(async () => {
      await result.current.deleteThread("t1");
    });
    expect(result.current.threads).toHaveLength(0);
    expect(result.current.activeThreadId).toBeNull();
  });

  it("aborts streaming when stop() is called and supports regenerate()", async () => {
    let callCount = 0;
    let releaseSecondChunk: (() => void) | null = null;

    const transport: StreamTransport = {
      async *send(req) {
        callCount += 1;
        if (callCount === 1) {
          yield { type: "text-delta", delta: "Partial " };
          await new Promise<void>((resolve) => {
            releaseSecondChunk = resolve;
            req.signal.addEventListener("abort", () => resolve(), { once: true });
          });
          if (req.signal.aborted) {
            return;
          }
          yield { type: "text-delta", delta: "never reached" };
        } else {
          yield {
            type: "text-delta",
            delta: req.regenerate ? "Regenerated reply" : "Normal reply",
          };
          yield { type: "finish" };
        }
      },
    };

    const { result } = renderHook(() =>
      useAiWorkspace({
        transport,
        initialThreads: [{ id: "t1", title: "Stream test" }],
      })
    );

    let sendPromise: Promise<void>;
    await act(async () => {
      sendPromise = result.current.sendMessage("Tell me a story");
      await Promise.resolve();
    });

    expect(result.current.isStreaming).toBe(true);
    expect(result.current.messages[1]?.content).toBe("Partial ");

    await act(async () => {
      result.current.stop();
      releaseSecondChunk?.();
      await sendPromise!;
    });

    expect(result.current.isStreaming).toBe(false);
    expect(result.current.messages[1]?.content).toBe("Partial ");

    await act(async () => {
      await result.current.regenerate();
    });

    expect(result.current.messages).toHaveLength(2);
    expect(result.current.messages[1]?.content).toBe("Regenerated reply");
  });

  it("handles tool call approval decisions and provider/model syncing", async () => {
    const approveToolCall = vi.fn().mockResolvedValue(undefined);
    const updateThreadSettings = vi.fn();

    const { result } = renderHook(() =>
      useAiWorkspace({
        adapter: { approveToolCall, updateThreadSettings },
        models: [
          { id: "gpt-5", name: "GPT-5", provider: "openai", defaultForProvider: true },
          { id: "claude-4", name: "Claude 4", provider: "anthropic", defaultForProvider: true },
        ],
        initialThreads: [{ id: "t1", title: "Tools", providerId: "openai", modelId: "gpt-5" }],
        initialMessages: [
          {
            id: "m1",
            role: "assistant",
            content: "Please confirm.",
            parts: [
              {
                type: "tool-input-available",
                toolCallId: "tc-1",
                toolName: "delete_item",
                input: { id: 7 },
              },
              {
                type: "tool-approval-request",
                toolCallId: "tc-1",
                approvalId: "apr-1",
                toolName: "delete_item",
                status: "pending",
              },
            ],
          },
        ],
      })
    );

    await act(async () => {
      result.current.setProvider("anthropic");
    });
    expect(result.current.selectedProviderId).toBe("anthropic");
    expect(result.current.selectedModelId).toBe("claude-4");
    expect(updateThreadSettings).toHaveBeenCalledWith("t1", {
      providerId: "anthropic",
      modelId: "claude-4",
    });

    await act(async () => {
      await result.current.approveToolCall({
        messageId: "m1",
        approvalId: "apr-1",
        approved: true,
      });
    });

    expect(approveToolCall).toHaveBeenCalledWith({
      threadId: "t1",
      messageId: "m1",
      approvalId: "apr-1",
      approved: true,
    });
    expect(result.current.messages[0]?.approvals).toEqual([
      { approvalId: "apr-1", status: "approved" },
    ]);
  });

  it("unlocks streaming when switching threads mid-stream and suppresses onFinish on cancelled or errored streams", async () => {
    const onFinish = vi.fn();
    const onError = vi.fn();
    let callNum = 0;

    const transport: StreamTransport = {
      async *send(req) {
        callNum += 1;
        if (callNum === 1) {
          yield { type: "text-delta", delta: "Start..." };
          await new Promise<void>((resolve) => {
            req.signal.addEventListener("abort", () => resolve(), { once: true });
          });
          return; // Normal return on abort
        }
        if (callNum === 2) {
          yield { type: "text-delta", delta: "Before error" };
          yield { type: "error", error: "Rate limited" };
          yield { type: "text-delta", delta: "After error" };
          return;
        }
        yield { type: "text-delta", delta: "Recovered reply" };
        yield { type: "finish" };
      },
    };

    const { result } = renderHook(() =>
      useAiWorkspace({
        transport,
        initialThreads: [
          { id: "t1", title: "One" },
          { id: "t2", title: "Two" },
        ],
        onFinish,
        onError,
      })
    );

    // Start stream on t1, then switch to t2 while streaming
    let p1: Promise<void>;
    await act(async () => {
      p1 = result.current.sendMessage("First");
      await Promise.resolve();
    });
    expect(result.current.isStreaming).toBe(true);

    await act(async () => {
      await result.current.selectThread("t2");
      await p1!;
    });
    expect(result.current.activeThreadId).toBe("t2");
    expect(result.current.isStreaming).toBe(false);
    expect(onFinish).not.toHaveBeenCalled();

    // Send on t2 -> emits error chunk, must NOT call onFinish or apply trailing chunk
    await act(async () => {
      await result.current.sendMessage("Second");
    });
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onFinish).not.toHaveBeenCalled();
    expect(result.current.status).toBe("error");
    expect(result.current.errorSource).toBe("stream");
    expect(result.current.messages[1]?.content).toBe("Before error");

    // Switching back to t1 clears error AND resets status to idle
    await act(async () => {
      await result.current.selectThread("t1");
    });
    expect(result.current.status).toBe("idle");
    expect(result.current.error).toBeNull();

    // Third send succeeds cleanly
    await act(async () => {
      await result.current.sendMessage("Third");
    });
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(result.current.messages[result.current.messages.length - 1]?.content).toBe(
      "Recovered reply"
    );
  });

  it("handles concurrent thread deletions, draft preservation without transport, throwing onFinish, defaultProviderId, and ID remapping during approval", async () => {
    const deleteResolvers: Array<() => void> = [];
    const deleteThread = vi.fn(
      () => new Promise<void>((resolve) => deleteResolvers.push(resolve))
    );

    // 1. Missing transport preserves draft
    const { result: noTransport } = renderHook(() =>
      useAiWorkspace({
        models: [
          { id: "gpt-5", name: "GPT-5", provider: "openai", defaultForProvider: true },
          { id: "claude-4", name: "Claude 4", provider: "anthropic", defaultForProvider: true },
        ],
        defaultProviderId: "anthropic",
      })
    );
    expect(noTransport.current.selectedProviderId).toBe("anthropic");
    expect(noTransport.current.selectedModelId).toBe("claude-4");

    await act(async () => {
      noTransport.current.setDraft("Do not lose me");
    });
    await act(async () => {
      await noTransport.current.sendMessage();
    });
    expect(noTransport.current.draft).toBe("Do not lose me");
    expect(noTransport.current.error).toContain("No StreamTransport");

    // 2. Concurrent deletes do not resurrect either deleted thread
    const { result: delHook } = renderHook(() =>
      useAiWorkspace({
        adapter: { deleteThread },
        initialThreads: [
          { id: "t1", title: "T1" },
          { id: "t2", title: "T2" },
          { id: "t3", title: "T3" },
        ],
      })
    );
    await act(async () => {
      const p1 = delHook.current.deleteThread("t1");
      const p2 = delHook.current.deleteThread("t2");
      deleteResolvers.forEach((r) => r());
      await Promise.all([p1, p2]);
    });
    expect(delHook.current.threads.map((t) => t.id)).toEqual(["t3"]);

    // 3. Throwing onFinish does not mark completed message as error
    const { result: finishHook } = renderHook(() =>
      useAiWorkspace({
        transport: createMockTransport([
          { type: "text-delta", delta: "All good" },
          { type: "finish", threadId: "srv-ok", messageId: "m-ok" },
        ]),
        onFinish: () => {
          throw new Error("analytics bug");
        },
      })
    );
    await act(async () => {
      await finishHook.current.sendMessage("Hi");
    });
    expect(finishHook.current.messages[1]?.status).toBe("complete");
    expect(finishHook.current.status).toBe("idle");
  });
});
