export type ReasoningEffort = "low" | "medium" | "high";

export interface ReasoningEffortOption {
  value: ReasoningEffort;
  label: string;
  description?: string;
}

export const DEFAULT_REASONING_EFFORT_OPTIONS: readonly ReasoningEffortOption[] =
  [
    { value: "low", label: "Low" },
    { value: "medium", label: "Medium" },
    { value: "high", label: "High" },
  ] as const;

export interface AiProviderOption {
  id: string;
  name: string;
  configured?: boolean;
}

export interface AiModelOption {
  id: string;
  name: string;
  provider: string;
  description?: string;
  group?: string;
  supportsReasoning?: boolean;
  defaultForProvider?: boolean;
}

export interface ChatFolder {
  id: string;
  name: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface ChatThread {
  id: string;
  title: string;
  folderId?: string | null;
  pinned?: boolean;
  providerId?: string | null;
  modelId?: string | null;
  effort?: ReasoningEffort | null;
  createdAt?: string;
  updatedAt?: string;
}

export type ToolApprovalStatus = "pending" | "approved" | "denied";

export interface ChatMessageApproval {
  approvalId: string;
  status: ToolApprovalStatus;
  reason?: string;
}

/**
 * Structural message part compatible with Laravel Go/Rust/PHP SSE events,
 * Vercel AI SDK UIMessagePart, and `@kitze/ai-kit` MessagePart objects.
 */
export interface ChatMessagePart {
  type: string;
  text?: string;
  toolCallId?: string;
  approvalId?: string;
  toolName?: string;
  input?: unknown;
  output?: unknown;
  status?: ToolApprovalStatus;
  state?: string;
  url?: string;
  title?: string;
  errorText?: string;
  [key: string]: unknown;
}

export type ChatMessageRole = "system" | "user" | "assistant";

export type ChatMessageStatus = "streaming" | "complete" | "error";

export interface ChatMessage {
  id: string;
  role: ChatMessageRole;
  content: string;
  reasoning?: string | null;
  parts?: ChatMessagePart[];
  approvals?: ChatMessageApproval[];
  createdAt?: string;
  status?: ChatMessageStatus;
  error?: string | null;
  metadata?: Record<string, unknown>;
}

export interface StarterPromptItem {
  id?: string;
  title: string;
  prompt: string;
  description?: string;
}

export type WorkspaceStatus = "idle" | "streaming" | "error";

export type StreamChunk =
  | { type: "text-delta"; delta: string }
  | { type: "reasoning-delta"; delta: string }
  | {
      type: "tool-input-available";
      toolCallId?: string;
      toolName?: string;
      input?: unknown;
    }
  | {
      type: "tool-output-available";
      toolCallId?: string;
      toolName?: string;
      output?: unknown;
    }
  | {
      type: "tool-approval-request";
      toolCallId?: string;
      approvalId?: string;
      toolName?: string;
      input?: unknown;
      status?: ToolApprovalStatus;
    }
  | { type: "part"; part: ChatMessagePart }
  | { type: "thread-created"; threadId: string; title?: string }
  | {
      type: "finish";
      threadId?: string;
      messageId?: string;
      usage?: Record<string, unknown>;
    }
  | { type: "error"; error: string };

export interface StreamRequest {
  threadId: string | null;
  message: string;
  messages: readonly ChatMessage[];
  provider?: string;
  model?: string;
  effort?: ReasoningEffort;
  regenerate?: boolean;
  signal: AbortSignal;
}

export type StreamTransportFn = (
  request: StreamRequest
) => AsyncIterable<StreamChunk> | Promise<AsyncIterable<StreamChunk>>;

export interface StreamTransportObject {
  send: StreamTransportFn;
}

export type StreamTransport = StreamTransportObject | StreamTransportFn;

export interface ToolApprovalDecision {
  threadId: string | null;
  messageId: string;
  approvalId: string;
  approved: boolean;
}

export interface CreateThreadInput {
  title?: string;
  folderId?: string | null;
  providerId?: string;
  modelId?: string;
  effort?: ReasoningEffort;
}

export interface UpdateThreadSettingsInput {
  providerId?: string;
  modelId?: string;
  effort?: ReasoningEffort;
}

export interface WorkspacePersistenceAdapter {
  createThread?: (input: CreateThreadInput) => Promise<ChatThread> | ChatThread;
  renameThread?: (threadId: string, title: string) => Promise<void> | void;
  deleteThread?: (threadId: string) => Promise<void> | void;
  moveThread?: (
    threadId: string,
    folderId: string | null
  ) => Promise<void> | void;
  pinThread?: (threadId: string, pinned: boolean) => Promise<void> | void;
  createFolder?: (name: string) => Promise<ChatFolder> | ChatFolder;
  renameFolder?: (folderId: string, name: string) => Promise<void> | void;
  deleteFolder?: (folderId: string) => Promise<void> | void;
  loadThreadMessages?: (
    threadId: string
  ) => Promise<ChatMessage[]> | ChatMessage[];
  updateThreadSettings?: (
    threadId: string,
    settings: UpdateThreadSettingsInput
  ) => Promise<void> | void;
  approveToolCall?: (
    decision: ToolApprovalDecision
  ) => Promise<ChatMessage | void> | ChatMessage | void;
}

export interface SidebarGroupedThreads {
  pinned: ChatThread[];
  unfiled: ChatThread[];
  byFolder: Record<string, ChatThread[]>;
  visible: ChatThread[];
}

export interface GroupedModelOptions {
  provider: string;
  label: string;
  models: AiModelOption[];
}
