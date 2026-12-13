import { useState, type CSSProperties, type ReactNode } from "react";
import type {
  ChatMessage,
  ChatMessagePart,
  ToolApprovalDecision,
  ToolApprovalStatus,
} from "../core/types";
import {
  StarterPromptGrid,
  type StarterPrompt,
  type StarterPromptGridClassNames,
} from "./StarterPromptGrid";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  RefreshIcon,
} from "./icons";
import { useConversationAutoScroll } from "./use-auto-scroll";
import { cn, formatJsonPreview } from "./utils";

export interface MessageContentRenderContext {
  isStreaming: boolean;
}

export interface MessagePartsRenderContext {
  isStreaming: boolean;
  approvingId: string | null;
  pendingApprovalIds?: ReadonlySet<string>;
  onToolApproval?: (decision: Omit<ToolApprovalDecision, "threadId">) => void;
}

export interface ChatMessageItemClassNames {
  row?: string;
  bubble?: string;
  reasoning?: string;
  parts?: string;
  actions?: string;
}

export interface ChatMessageItemProps {
  message: ChatMessage;
  isStreaming?: boolean;
  isLastAssistantMessage?: boolean;
  approvingId?: string | null;
  pendingApprovalIds?: ReadonlySet<string>;
  onToolApproval?: (decision: Omit<ToolApprovalDecision, "threadId">) => void;
  onRegenerate?: () => void;
  onCopy?: (content: string, message: ChatMessage) => void;
  renderMessageContent?: (
    message: ChatMessage,
    context: MessageContentRenderContext
  ) => ReactNode;
  renderMessageParts?: (
    parts: readonly ChatMessagePart[],
    message: ChatMessage,
    context: MessagePartsRenderContext
  ) => ReactNode;
  className?: string;
  classNames?: ChatMessageItemClassNames;
}

function resolveApprovalStatus(
  message: ChatMessage,
  part: ChatMessagePart
): ToolApprovalStatus {
  if (part.approvalId && message.approvals?.length) {
    const match = message.approvals.find(
      (item) => item.approvalId === part.approvalId
    );
    if (match) {
      return match.status;
    }
  }
  return part.status ?? "pending";
}

export function ChatMessageItem({
  message,
  isStreaming = false,
  isLastAssistantMessage = false,
  approvingId = null,
  pendingApprovalIds,
  onToolApproval,
  onRegenerate,
  onCopy,
  renderMessageContent,
  renderMessageParts,
  className,
  classNames,
}: ChatMessageItemProps) {
  const isUser = message.role === "user";
  const [reasoningOpen, setReasoningOpen] = useState(isStreaming);
  const [copied, setCopied] = useState(false);

  const parts = message.parts ?? [];

  interface NormalizedToolCard {
    key: string;
    toolCallId?: string;
    toolName: string;
    input?: unknown;
    outputPart?: ChatMessagePart;
    approvalPart?: ChatMessagePart;
  }

  const toolCards: NormalizedToolCard[] = [];
  const cardByCallId = new Map<string, NormalizedToolCard>();

  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (!part) {
      continue;
    }
    if (
      part.type !== "tool-input-available" &&
      part.type !== "tool-output-available" &&
      part.type !== "tool-approval-request"
    ) {
      continue;
    }

    let card: NormalizedToolCard | undefined = part.toolCallId
      ? cardByCallId.get(part.toolCallId)
      : undefined;

    if (!card) {
      card = {
        key: part.toolCallId ?? part.approvalId ?? `tool-${i}`,
        toolCallId: part.toolCallId,
        toolName: part.toolName ?? "tool",
      };
      toolCards.push(card);
      if (part.toolCallId) {
        cardByCallId.set(part.toolCallId, card);
      }
    }

    if (part.toolName && card.toolName === "tool") {
      card.toolName = part.toolName;
    }

    if (part.type === "tool-input-available") {
      if (part.input !== undefined) {
        card.input = part.input;
      }
    } else if (part.type === "tool-output-available") {
      card.outputPart = part;
    } else if (part.type === "tool-approval-request") {
      card.approvalPart = part;
      if (card.input === undefined && part.input !== undefined) {
        card.input = part.input;
      }
    }
  }

  const handleCopy = async () => {
    if (onCopy) {
      onCopy(message.content, message);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
      return;
    }

    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(message.content);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      } catch {
        // Ignore clipboard denial in restricted contexts.
      }
    }
  };

  return (
    <article
      data-kitze-ai-message=""
      data-role={message.role}
      data-status={message.status ?? (isStreaming ? "streaming" : "complete")}
      className={cn(className, classNames?.row)}
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: isUser ? "flex-end" : "flex-start",
        gap: "0.375rem",
        width: "100%",
      }}
    >
      {/* Reasoning trace */}
      {!isUser && message.reasoning && (
        <div
          data-kitze-ai-reasoning=""
          className={classNames?.reasoning}
          style={{
            width: "100%",
            maxWidth: "85%",
            border: "1px solid currentColor",
            borderRadius: "0.625rem",
            overflow: "hidden",
            fontSize: "0.8rem",
          }}
        >
          <button
            type="button"
            aria-expanded={reasoningOpen}
            onClick={() => setReasoningOpen((prev) => !prev)}
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              width: "100%",
              padding: "0.5rem 0.75rem",
              background: "transparent",
              border: 0,
              color: "inherit",
              cursor: "pointer",
              fontWeight: 500,
              textAlign: "left",
            }}
          >
            <span>{isStreaming ? "Thinking..." : "Reasoning"}</span>
            {reasoningOpen ? (
              <ChevronDownIcon width={14} height={14} />
            ) : (
              <ChevronRightIcon width={14} height={14} />
            )}
          </button>
          {reasoningOpen && (
            <div
              data-kitze-ai-reasoning-body=""
              style={{
                padding: "0.5rem 0.75rem",
                borderTop: "1px solid currentColor",
                whiteSpace: "pre-wrap",
                fontFamily: "monospace",
                opacity: 0.85,
              }}
            >
              {message.reasoning}
            </div>
          )}
        </div>
      )}

      {/* Structured parts (custom renderer OR built-in tool / approval cards) */}
      {!isUser && parts.length > 0 && (
        <div
          data-kitze-ai-parts=""
          className={classNames?.parts}
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "0.5rem",
            width: "100%",
            maxWidth: "85%",
          }}
        >
          {renderMessageParts
            ? renderMessageParts(parts, message, {
                isStreaming,
                approvingId,
                pendingApprovalIds,
                onToolApproval,
              })
            : toolCards.map((card) => {
                const { outputPart, approvalPart } = card;
                const approvalStatus = approvalPart
                  ? resolveApprovalStatus(message, approvalPart)
                  : null;
                const isDeciding = Boolean(
                  approvalPart?.approvalId &&
                    (approvingId === approvalPart.approvalId ||
                      pendingApprovalIds?.has(approvalPart.approvalId))
                );

                return (
                  <div
                    key={card.key}
                    data-kitze-ai-tool-card=""
                    data-tool-name={card.toolName}
                    style={{
                      border: "1px solid currentColor",
                      borderRadius: "0.625rem",
                      padding: "0.625rem 0.75rem",
                      fontSize: "0.8rem",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "0.5rem",
                        marginBottom: "0.375rem",
                        fontWeight: 600,
                      }}
                    >
                      <code>{card.toolName}</code>
                      {approvalStatus && (
                        <span data-kitze-ai-approval-status={approvalStatus}>
                          {approvalStatus === "pending"
                            ? "Approval Required"
                            : approvalStatus === "approved"
                              ? "Approved"
                              : "Denied"}
                        </span>
                      )}
                      {!approvalStatus && outputPart && <span>Completed</span>}
                    </div>

                    {card.input !== undefined && (
                      <pre
                        style={{
                          margin: "0 0 0.5rem",
                          padding: "0.5rem",
                          overflowX: "auto",
                          fontSize: "0.75rem",
                        }}
                      >
                        {formatJsonPreview(card.input)}
                      </pre>
                    )}

                    {approvalPart?.approvalId &&
                      approvalStatus === "pending" &&
                      onToolApproval && (
                        <div
                          style={{
                            display: "flex",
                            gap: "0.5rem",
                            marginBottom: outputPart ? "0.5rem" : 0,
                          }}
                        >
                          <button
                            type="button"
                            disabled={isDeciding}
                            onClick={() =>
                              onToolApproval({
                                messageId: message.id,
                                approvalId: approvalPart.approvalId!,
                                approved: true,
                              })
                            }
                          >
                            {isDeciding ? "Applying..." : "Approve"}
                          </button>
                          <button
                            type="button"
                            disabled={isDeciding}
                            onClick={() =>
                              onToolApproval({
                                messageId: message.id,
                                approvalId: approvalPart.approvalId!,
                                approved: false,
                              })
                            }
                          >
                            Deny
                          </button>
                        </div>
                      )}

                    {outputPart && (
                      <pre
                        style={{
                          margin: 0,
                          padding: "0.5rem",
                          overflowX: "auto",
                          fontSize: "0.75rem",
                        }}
                      >
                        {formatJsonPreview(outputPart.output)}
                      </pre>
                    )}
                  </div>
                );
              })}
        </div>
      )}

      {/* Main message bubble */}
      <div
        data-kitze-ai-message-bubble=""
        className={classNames?.bubble}
        style={{
          maxWidth: "85%",
          padding: "0.75rem 1rem",
          borderRadius: "1rem",
          border: "1px solid currentColor",
        }}
      >
        {renderMessageContent ? (
          renderMessageContent(message, { isStreaming })
        ) : message.content ? (
          <div style={{ whiteSpace: "pre-wrap", lineHeight: 1.55 }}>
            {message.content}
          </div>
        ) : isStreaming ? (
          <span data-kitze-ai-streaming-indicator="" aria-live="polite">
            Generating response...
          </span>
        ) : message.error ? (
          <span data-kitze-ai-message-error="">{message.error}</span>
        ) : null}
      </div>

      {/* Assistant actions: copy + regenerate */}
      {!isUser && !isStreaming && (message.content || isLastAssistantMessage) && (
        <div
          data-kitze-ai-message-actions=""
          className={classNames?.actions}
          style={{
            display: "flex",
            alignItems: "center",
            gap: "0.5rem",
            fontSize: "0.75rem",
          }}
        >
          {message.content && (
            <button
              type="button"
              aria-label="Copy message"
              onClick={() => {
                void handleCopy();
              }}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "0.25rem",
                background: "transparent",
                border: 0,
                color: "inherit",
                cursor: "pointer",
                opacity: 0.75,
                padding: "0.125rem 0.25rem",
              }}
            >
              {copied ? (
                <CheckIcon width={12} height={12} />
              ) : (
                <CopyIcon width={12} height={12} />
              )}
              <span>{copied ? "Copied" : "Copy"}</span>
            </button>
          )}

          {isLastAssistantMessage && onRegenerate && (
            <button
              type="button"
              aria-label="Regenerate response"
              onClick={onRegenerate}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "0.25rem",
                background: "transparent",
                border: 0,
                color: "inherit",
                cursor: "pointer",
                opacity: 0.75,
                padding: "0.125rem 0.25rem",
              }}
            >
              <RefreshIcon width={12} height={12} />
              <span>Regenerate</span>
            </button>
          )}
        </div>
      )}
    </article>
  );
}

export interface ChatMessageListClassNames {
  root?: string;
  content?: string;
  item?: ChatMessageItemClassNames;
  starterGrid?: StarterPromptGridClassNames;
}

export interface ChatMessageListProps {
  messages: readonly ChatMessage[];
  isStreaming?: boolean;
  isLoading?: boolean;
  autoScroll?: boolean;
  approvingId?: string | null;
  pendingApprovalIds?: ReadonlySet<string>;
  starterPrompts?: readonly StarterPrompt[];
  starterHeading?: ReactNode;
  starterSubheading?: ReactNode;
  emptyState?: ReactNode;
  onSelectStarterPrompt?: (prompt: string, item: StarterPrompt) => void;
  onToolApproval?: (decision: Omit<ToolApprovalDecision, "threadId">) => void;
  onRegenerate?: () => void;
  onCopyMessage?: (content: string, message: ChatMessage) => void;
  renderMessage?: (
    message: ChatMessage,
    context: { isStreaming: boolean; isLastAssistantMessage: boolean; index: number }
  ) => ReactNode;
  renderMessageContent?: (
    message: ChatMessage,
    context: MessageContentRenderContext
  ) => ReactNode;
  renderMessageParts?: (
    parts: readonly ChatMessagePart[],
    message: ChatMessage,
    context: MessagePartsRenderContext
  ) => ReactNode;
  className?: string;
  classNames?: ChatMessageListClassNames;
  style?: CSSProperties;
}

export function ChatMessageList({
  messages,
  isStreaming = false,
  isLoading = false,
  autoScroll = true,
  approvingId = null,
  pendingApprovalIds,
  starterPrompts = [],
  starterHeading,
  starterSubheading,
  emptyState,
  onSelectStarterPrompt,
  onToolApproval,
  onRegenerate,
  onCopyMessage,
  renderMessage,
  renderMessageContent,
  renderMessageParts,
  className,
  classNames,
  style,
}: ChatMessageListProps) {
  const { containerRef, contentRef, handleScroll } = useConversationAutoScroll({
    enabled: autoScroll,
  });

  let lastAssistantIndex = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === "assistant") {
      lastAssistantIndex = i;
      break;
    }
  }

  return (
    <div
      ref={containerRef}
      onScroll={handleScroll}
      role="log"
      aria-live="polite"
      aria-busy={isStreaming || isLoading}
      data-kitze-ai-message-list=""
      className={cn(className, classNames?.root)}
      style={{
        flex: "1 1 0%",
        minHeight: 0,
        overflowY: "auto",
        padding: "1rem",
        ...style,
      }}
    >
      <div
        ref={contentRef}
        data-kitze-ai-message-list-content=""
        className={classNames?.content}
        style={{
          display: "flex",
          flexDirection: "column",
          gap: "1rem",
          maxWidth: "48rem",
          margin: "0 auto",
        }}
      >
        {isLoading && messages.length === 0 ? (
          <div
            data-kitze-ai-loading=""
            style={{ padding: "2rem", textAlign: "center", opacity: 0.7 }}
          >
            Loading conversation...
          </div>
        ) : messages.length === 0 ? (
          emptyState ??
          (starterPrompts.length > 0 && onSelectStarterPrompt ? (
            <StarterPromptGrid
              prompts={starterPrompts}
              heading={starterHeading}
              subheading={starterSubheading}
              onSelectPrompt={onSelectStarterPrompt}
              disabled={isStreaming}
              classNames={classNames?.starterGrid}
            />
          ) : (
            <div
              data-kitze-ai-empty=""
              style={{ padding: "2rem", textAlign: "center", opacity: 0.7 }}
            >
              Start a conversation by typing a message below.
            </div>
          ))
        ) : (
          messages.map((message, index) => {
            const msgStreaming =
              isStreaming &&
              index === messages.length - 1 &&
              message.role === "assistant";
            const isLastAssistantMessage = index === lastAssistantIndex;

            if (renderMessage) {
              return (
                <div key={message.id}>
                  {renderMessage(message, {
                    isStreaming: msgStreaming,
                    isLastAssistantMessage,
                    index,
                  })}
                </div>
              );
            }

            return (
              <ChatMessageItem
                key={message.id}
                message={message}
                isStreaming={msgStreaming}
                isLastAssistantMessage={isLastAssistantMessage}
                approvingId={approvingId}
                pendingApprovalIds={pendingApprovalIds}
                onToolApproval={onToolApproval}
                onRegenerate={onRegenerate}
                onCopy={onCopyMessage}
                renderMessageContent={renderMessageContent}
                renderMessageParts={renderMessageParts}
                classNames={classNames?.item}
              />
            );
          })
        )}
      </div>
    </div>
  );
}
