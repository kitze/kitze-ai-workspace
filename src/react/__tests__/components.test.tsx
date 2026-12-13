import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { StreamTransport } from "../../core";
import {
  AiWorkspace,
  ChatComposer,
  ChatMessageList,
  ChatSidebar,
  StarterPromptGrid,
} from "../../react";

describe("AiWorkspace & components", () => {
  it("renders starter prompts, streams replies, plugs in custom renderers, and supports regenerate", async () => {
    let run = 0;
    const transport: StreamTransport = async function* (req) {
      run += 1;
      yield {
        type: "text-delta",
        delta: run === 1 ? `Reply to: ${req.message}` : "Second take",
      };
      yield {
        type: "part",
        part: { type: "custom-badge", label: "verified" },
      };
      yield { type: "finish", threadId: "th-1", messageId: `m-${run}` };
    };

    render(
      <AiWorkspace
        transport={transport}
        models={[
          { id: "gpt-5", name: "GPT-5", provider: "openai", defaultForProvider: true },
          { id: "claude-4", name: "Claude 4", provider: "anthropic" },
        ]}
        starterPrompts={[
          { title: "Summarize PR", prompt: "Summarize my latest pull request" },
        ]}
        renderMessageContent={(msg) => (
          <div data-testid={`custom-md-${msg.role}`}>{msg.content}</div>
        )}
        renderMessageParts={(parts) => (
          <div data-testid="custom-parts">{parts.map((p) => p.type).join(",")}</div>
        )}
      />
    );

    // Click starter prompt
    fireEvent.click(screen.getByRole("button", { name: /Summarize PR/i }));

    await waitFor(() => {
      expect(screen.getByTestId("custom-md-assistant").textContent).toBe(
        "Reply to: Summarize my latest pull request"
      );
    });
    expect(screen.getByTestId("custom-parts").textContent).toBe("custom-badge");

    // Regenerate
    fireEvent.click(screen.getByRole("button", { name: /Regenerate response/i }));
    await waitFor(() => {
      expect(screen.getByTestId("custom-md-assistant").textContent).toBe(
        "Second take"
      );
    });
  });

  it("toggles collapsible sidebar and shows credit & error banners", async () => {
    const failingTransport: StreamTransport = async function* () {
      throw new Error('{"error":"Upstream model timeout"}');
    };

    render(
      <AiWorkspace
        transport={failingTransport}
        creditsRemaining={50}
        lowCreditThreshold={0}
        initialThreads={[{ id: "t1", title: "Release Notes" }]}
      />
    );

    expect(screen.getByLabelText("Chat sidebar")).toBeTruthy();
    expect(screen.getByText("50 credits")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Toggle sidebar" }));
    expect(screen.queryByLabelText("Chat sidebar")).toBeNull();

    const input = screen.getByLabelText("Message input");
    fireEvent.change(input, { target: { value: "Hello" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain(
        "Upstream model timeout"
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Dismiss error" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("supports ChatSidebar folder CRUD, inline thread rename, move to folder, and delete confirm", () => {
    const onCreateFolder = vi.fn();
    const onRenameThread = vi.fn();
    const onMoveThread = vi.fn();
    const onDeleteThread = vi.fn();
    const onDeleteFolder = vi.fn();

    render(
      <ChatSidebar
        folders={[{ id: "f1", name: "Specs" }]}
        threads={[{ id: "t1", title: "Draft Plan", folderId: null }]}
        activeThreadId="t1"
        onSelectThread={vi.fn()}
        onCreateThread={vi.fn()}
        onCreateFolder={onCreateFolder}
        onRenameThread={onRenameThread}
        onMoveThread={onMoveThread}
        onDeleteThread={onDeleteThread}
        onDeleteFolder={onDeleteFolder}
      />
    );

    // Create folder
    fireEvent.click(screen.getByRole("button", { name: "New folder" }));
    fireEvent.change(screen.getByLabelText("Folder name"), {
      target: { value: "Design" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(onCreateFolder).toHaveBeenCalledWith("Design");

    // Inline thread rename
    fireEvent.click(screen.getByRole("button", { name: "Rename thread Draft Plan" }));
    const renameInput = screen.getByLabelText("Rename Draft Plan");
    fireEvent.change(renameInput, { target: { value: "Final Plan" } });
    fireEvent.keyDown(renameInput, { key: "Enter" });
    expect(onRenameThread).toHaveBeenCalledWith("t1", "Final Plan");

    // Move to folder
    fireEvent.click(screen.getByRole("button", { name: "Move Draft Plan to folder" }));
    fireEvent.change(screen.getByLabelText("Select folder for Draft Plan"), {
      target: { value: "f1" },
    });
    expect(onMoveThread).toHaveBeenCalledWith("t1", "f1");

    // Delete thread confirm flow
    fireEvent.click(screen.getByRole("button", { name: "Delete thread Draft Plan" }));
    expect(onDeleteThread).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm delete thread Draft Plan" })
    );
    expect(onDeleteThread).toHaveBeenCalledWith("t1");

    // Delete folder confirm flow
    fireEvent.click(screen.getByRole("button", { name: "Delete folder Specs" }));
    expect(onDeleteFolder).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm delete folder Specs" })
    );
    expect(onDeleteFolder).toHaveBeenCalledWith("f1");
  });

  it("supports ChatComposer Enter vs Cmd+Enter, model/effort pickers, and Stop button", () => {
    const onSubmit = vi.fn();
    const onStop = vi.fn();
    const onModelChange = vi.fn();
    const onEffortChange = vi.fn();

    const { rerender } = render(
      <ChatComposer
        value="Ship it"
        onChange={vi.fn()}
        onSubmit={onSubmit}
        onStop={onStop}
        submitOn="mod-enter"
        models={[
          { id: "gpt-5", name: "GPT-5", provider: "openai", supportsReasoning: true },
          { id: "gpt-4o", name: "GPT-4o", provider: "openai", supportsReasoning: false },
        ]}
        selectedModelId="gpt-5"
        onModelChange={onModelChange}
        effort="medium"
        onEffortChange={onEffortChange}
      />
    );

    const textarea = screen.getByLabelText("Message input");
    // Plain Enter should NOT submit in mod-enter mode
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();

    // Cmd+Enter submits
    fireEvent.keyDown(textarea, { key: "Enter", metaKey: true });
    expect(onSubmit).toHaveBeenCalledWith("Ship it");

    // Change model and reasoning effort
    fireEvent.change(screen.getByLabelText("Model"), {
      target: { value: "gpt-4o" },
    });
    expect(onModelChange).toHaveBeenCalledWith("gpt-4o");

    fireEvent.change(screen.getByLabelText("Reasoning effort"), {
      target: { value: "high" },
    });
    expect(onEffortChange).toHaveBeenCalledWith("high");

    // Streaming mode swaps Send for Stop
    rerender(
      <ChatComposer
        value=""
        onChange={vi.fn()}
        onSubmit={onSubmit}
        onStop={onStop}
        isStreaming
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Stop generating" }));
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("renders ChatMessageList tool approvals and StarterPromptGrid standalone", () => {
    const onToolApproval = vi.fn();
    const onSelectPrompt = vi.fn();

    render(
      <>
        <StarterPromptGrid
          prompts={[{ title: "Audit SQL", prompt: "Inspect indexes" }]}
          onSelectPrompt={onSelectPrompt}
        />
        <ChatMessageList
          messages={[
            {
              id: "a1",
              role: "assistant",
              content: "Ready to run migration.",
              reasoning: "Checked schema diff",
              parts: [
                {
                  type: "tool-input-available",
                  toolCallId: "tc1",
                  toolName: "run_migration",
                  input: { table: "threads" },
                },
                {
                  type: "tool-approval-request",
                  toolCallId: "tc1",
                  approvalId: "ap-99",
                  toolName: "run_migration",
                  status: "pending",
                },
              ],
            },
          ]}
          onToolApproval={onToolApproval}
        />
      </>
    );

    fireEvent.click(screen.getByRole("button", { name: /Audit SQL/i }));
    expect(onSelectPrompt).toHaveBeenCalledWith(
      "Inspect indexes",
      expect.objectContaining({ title: "Audit SQL" })
    );

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(onToolApproval).toHaveBeenCalledWith({
      messageId: "a1",
      approvalId: "ap-99",
      approved: true,
    });
  });

  it("renders standalone tool-approval-request parts, keeps provider picker unlocked when unconfigured, and avoids destructive retry on persistence errors", async () => {
    const onToolApproval = vi.fn();
    render(
      <ChatMessageList
        messages={[
          {
            id: "a2",
            role: "assistant",
            content: "Confirm standalone tool.",
            parts: [
              {
                type: "tool-approval-request",
                toolCallId: "tc-only",
                approvalId: "ap-only",
                toolName: "drop_index",
                input: { index: "idx_old" },
                status: "pending",
              },
            ],
          },
        ]}
        onToolApproval={onToolApproval}
      />
    );
    expect(screen.getByText("drop_index")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Deny" }));
    expect(onToolApproval).toHaveBeenCalledWith({
      messageId: "a2",
      approvalId: "ap-only",
      approved: false,
    });

    // Unconfigured provider does not lock provider selector, and rename error does not offer destructive Retry
    const transportSpy = vi.fn();
    const transport: StreamTransport = async function* (req) {
      transportSpy(req);
      yield { type: "text-delta", delta: "ok" };
      yield { type: "finish" };
    };
    const renameThread = vi.fn().mockRejectedValue(new Error("Rename failed"));

    render(
      <AiWorkspace
        transport={transport}
        adapter={{ renameThread }}
        providers={[
          { id: "openai", name: "OpenAI", configured: true },
          { id: "anthropic", name: "Anthropic", configured: false },
        ]}
        models={[
          { id: "gpt-5", name: "GPT-5", provider: "openai", defaultForProvider: true },
          { id: "claude-4", name: "Claude 4", provider: "anthropic", defaultForProvider: true },
        ]}
        initialThreads={[{ id: "t1", title: "Existing" }]}
        initialMessages={[
          { id: "u1", role: "user", content: "Hello" },
          { id: "m1", role: "assistant", content: "Existing reply" },
        ]}
      />
    );

    const providerSelect = screen.getByLabelText("Provider") as HTMLSelectElement;
    fireEvent.change(providerSelect, { target: { value: "anthropic" } });
    expect(providerSelect.value).toBe("anthropic");
    expect(providerSelect.disabled).toBe(false);

    // Switch back to configured provider
    fireEvent.change(providerSelect, { target: { value: "openai" } });
    expect(providerSelect.value).toBe("openai");

    // Trigger persistence error via inline rename -> Retry button must NOT appear
    fireEvent.click(screen.getByRole("button", { name: "Rename thread Existing" }));
    const renameInput = screen.getByLabelText("Rename Existing");
    fireEvent.change(renameInput, { target: { value: "Renamed" } });
    fireEvent.keyDown(renameInput, { key: "Enter" });

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("Rename failed");
    });
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(transportSpy).not.toHaveBeenCalled();
  });
});
