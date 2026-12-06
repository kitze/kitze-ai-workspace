import type {
  AiModelOption,
  AiProviderOption,
  ChatFolder,
  ChatMessage,
  ChatThread,
  GroupedModelOptions,
  ReasoningEffort,
  SidebarGroupedThreads,
  StreamChunk,
} from "./types";

const DEFAULT_ERROR_FALLBACK = "Chat request failed.";

/**
 * Unwraps JSON error payloads (`{"error":"..."}` or `{"message":"..."}`)
 * or plain Error instances into a concise user-facing message.
 */
export function extractChatErrorMessage(
  error: unknown,
  fallback: string = DEFAULT_ERROR_FALLBACK
): string {
  if (typeof error === "string") {
    return unwrapJsonErrorString(error, fallback);
  }

  if (error instanceof Error) {
    return unwrapJsonErrorString(error.message, fallback);
  }

  if (error && typeof error === "object") {
    const record = error as Record<string, unknown>;
    if (typeof record.message === "string" && record.message.trim()) {
      return record.message.trim();
    }
    if (typeof record.error === "string" && record.error.trim()) {
      return record.error.trim();
    }
  }

  return fallback;
}

function unwrapJsonErrorString(raw: string, fallback: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return fallback;
  }

  if (trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object") {
        const record = parsed as Record<string, unknown>;
        if (typeof record.error === "string" && record.error.trim()) {
          return record.error.trim();
        }
        if (typeof record.message === "string" && record.message.trim()) {
          return record.message.trim();
        }
      }
    } catch {
      // Not valid JSON; return trimmed raw string.
    }
  }

  return trimmed;
}

export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const name = (error as { name?: unknown }).name;
  return name === "AbortError";
}

export function normalizeReasoningEffort(
  value: unknown,
  fallback: ReasoningEffort = "medium"
): ReasoningEffort {
  if (value === "low" || value === "medium" || value === "high") {
    return value;
  }
  return fallback;
}

/**
 * Applies a single `StreamChunk` immutably onto an assistant `ChatMessage`.
 */
export function applyStreamChunkToMessage(
  message: ChatMessage,
  chunk: StreamChunk
): ChatMessage {
  switch (chunk.type) {
    case "text-delta":
      return {
        ...message,
        content: `${message.content}${chunk.delta}`,
      };

    case "reasoning-delta":
      return {
        ...message,
        reasoning: `${message.reasoning ?? ""}${chunk.delta}`,
      };

    case "tool-input-available":
      return {
        ...message,
        parts: [
          ...(message.parts ?? []),
          {
            type: "tool-input-available",
            toolCallId: chunk.toolCallId,
            toolName: chunk.toolName,
            input: chunk.input,
          },
        ],
      };

    case "tool-output-available":
      return {
        ...message,
        parts: [
          ...(message.parts ?? []),
          {
            type: "tool-output-available",
            toolCallId: chunk.toolCallId,
            toolName: chunk.toolName,
            output: chunk.output,
          },
        ],
      };

    case "tool-approval-request":
      return {
        ...message,
        parts: [
          ...(message.parts ?? []),
          {
            type: "tool-approval-request",
            toolCallId: chunk.toolCallId,
            approvalId: chunk.approvalId,
            toolName: chunk.toolName,
            input: chunk.input,
            status: chunk.status ?? "pending",
          },
        ],
      };

    case "part":
      return {
        ...message,
        parts: [...(message.parts ?? []), chunk.part],
      };

    case "finish":
      return {
        ...message,
        id: chunk.messageId ?? message.id,
        status: message.status === "error" ? "error" : "complete",
      };

    case "error":
      return {
        ...message,
        status: "error",
        error: chunk.error,
      };

    case "thread-created":
      return message;
  }
}

/**
 * Organizes threads into pinned, unfiled, and per-folder buckets for sidebar UIs.
 */
export function groupThreadsForSidebar(
  threads: readonly ChatThread[],
  folders: readonly ChatFolder[],
  options: {
    activeFolderId?: string | null;
    searchQuery?: string;
  } = {}
): SidebarGroupedThreads {
  const query = options.searchQuery?.trim().toLowerCase() ?? "";
  const activeFolderId = options.activeFolderId ?? null;
  const folderIds = new Set(folders.map((folder) => folder.id));

  const matchesSearch = (thread: ChatThread): boolean => {
    if (!query) {
      return true;
    }
    return thread.title.toLowerCase().includes(query);
  };

  const searched = threads.filter(matchesSearch);
  const visible =
    activeFolderId === null
      ? searched
      : searched.filter((thread) => thread.folderId === activeFolderId);

  const pinned: ChatThread[] = [];
  const unfiled: ChatThread[] = [];
  const byFolder: Record<string, ChatThread[]> = {};

  for (const folder of folders) {
    byFolder[folder.id] = [];
  }

  for (const thread of visible) {
    if (thread.pinned) {
      pinned.push(thread);
      continue;
    }

    if (thread.folderId && folderIds.has(thread.folderId)) {
      const bucket = byFolder[thread.folderId];
      if (bucket) {
        bucket.push(thread);
        continue;
      }
    }

    unfiled.push(thread);
  }

  return {
    pinned,
    unfiled,
    byFolder,
    visible,
  };
}

/**
 * Groups AI models by provider (or custom group) preserving insertion order.
 */
export function groupModelsByProvider(
  models: readonly AiModelOption[],
  providers?: readonly AiProviderOption[]
): GroupedModelOptions[] {
  const providerNames = new Map<string, string>();
  if (providers) {
    for (const provider of providers) {
      providerNames.set(provider.id, provider.name);
    }
  }

  const map = new Map<string, GroupedModelOptions>();
  for (const model of models) {
    const key = model.group ?? model.provider;
    const existing = map.get(key);
    if (existing) {
      existing.models.push(model);
    } else {
      map.set(key, {
        provider: model.provider,
        label: model.group ?? providerNames.get(model.provider) ?? model.provider,
        models: [model],
      });
    }
  }

  return Array.from(map.values());
}

/**
 * Builds an auto-generated title from the first user prompt.
 */
export function deriveThreadTitle(prompt: string, maxLength = 48): string {
  const normalized = prompt.replace(/\s+/g, " ").trim();
  if (!normalized) {
    return "New chat";
  }
  if (normalized.length <= maxLength) {
    return normalized;
  }
  return `${normalized.slice(0, Math.max(1, maxLength - 3)).trimEnd()}...`;
}

/**
 * Preserves a thread's saved model in the picker list even if the model
 * is no longer present in the current catalog.
 */
export function resolveModelCatalog(
  models: readonly AiModelOption[],
  activeThread?: ChatThread | null
): AiModelOption[] {
  if (
    activeThread?.modelId &&
    !models.some((model) => model.id === activeThread.modelId)
  ) {
    const synthetic: AiModelOption = {
      id: activeThread.modelId,
      provider: activeThread.providerId ?? "custom",
      name: activeThread.modelId,
      description: "Saved thread model",
      supportsReasoning: true,
      defaultForProvider: false,
    };
    return [synthetic, ...models];
  }
  return [...models];
}

export function deriveProvidersFromModels(
  models: readonly AiModelOption[],
  explicitProviders?: readonly AiProviderOption[]
): AiProviderOption[] {
  if (explicitProviders && explicitProviders.length > 0) {
    return [...explicitProviders];
  }

  const seen = new Set<string>();
  const derived: AiProviderOption[] = [];
  for (const model of models) {
    if (!seen.has(model.provider)) {
      seen.add(model.provider);
      derived.push({
        id: model.provider,
        name: model.provider,
        configured: true,
      });
    }
  }
  return derived;
}
