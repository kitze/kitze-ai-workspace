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
});
