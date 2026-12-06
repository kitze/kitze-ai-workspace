import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  applyStreamChunkToMessage,
  deriveProvidersFromModels,
  deriveThreadTitle,
  extractChatErrorMessage,
  isAbortError,
  normalizeReasoningEffort,
  resolveModelCatalog,
} from "../core/helpers";
import type {
  AiModelOption,
  AiProviderOption,
  ChatFolder,
  ChatMessage,
  ChatThread,
  CreateThreadInput,
  ReasoningEffort,
  StreamChunk,
  StreamTransport,
  ToolApprovalDecision,
  WorkspacePersistenceAdapter,
  WorkspaceStatus,
} from "../core/types";
import { createLocalId } from "./utils";

export interface UseAiWorkspaceOptions {
  /** Streaming transport (e.g. `createSseStreamTransport("/api/chat")`) or custom async generator. */
  transport?: StreamTransport;
  /** Optional persistence callbacks for threads, folders, messages, and tool approvals. */
  adapter?: WorkspacePersistenceAdapter;
  /** Initial list of folders. */
  initialFolders?: readonly ChatFolder[];
  /** Initial list of threads. */
  initialThreads?: readonly ChatThread[];
  /** Initial active thread ID (defaults to first thread or `null`). */
  initialActiveThreadId?: string | null;
  /** Initial messages for the active thread. */
  initialMessages?: readonly ChatMessage[];
  /** Initial message map keyed by threadId (useful for in-memory multi-thread apps/tests). */
  initialMessagesByThread?: Readonly<Record<string, readonly ChatMessage[]>>;
  /** Available AI models for the model picker. */
  models?: readonly AiModelOption[];
  /** Available providers (derived from `models` if omitted). */
  providers?: readonly AiProviderOption[];
  /** Default provider ID. */
  defaultProviderId?: string;
  /** Default model ID. */
  defaultModelId?: string;
  /** Default reasoning effort (`"low" | "medium" | "high"`). */
  defaultEffort?: ReasoningEffort;
  /** Callback fired whenever a stream finishes cleanly. */
  onFinish?: (info: {
    threadId: string | null;
    message: ChatMessage;
  }) => void;
  /** Callback fired on transport or persistence errors. */
  onError?: (error: Error) => void;
  /** Callback fired when active thread selection changes. */
  onActiveThreadChange?: (threadId: string | null) => void;
}

export interface UseAiWorkspaceReturn {
  folders: ChatFolder[];
  threads: ChatThread[];
  activeThreadId: string | null;
  activeThread: ChatThread | null;
  messages: ChatMessage[];
  isLoadingMessages: boolean;

  models: AiModelOption[];
  providers: AiProviderOption[];
  selectedProviderId: string;
  selectedModelId: string;
  activeModel: AiModelOption | null;
  effort: ReasoningEffort;

  draft: string;
  setDraft: (value: string) => void;
  status: WorkspaceStatus;
  isStreaming: boolean;
  error: string | null;
  clearError: () => void;
  approvingId: string | null;

  selectThread: (threadId: string | null) => Promise<void>;
  createThread: (input?: CreateThreadInput) => Promise<ChatThread>;
  renameThread: (threadId: string, title: string) => Promise<void>;
  deleteThread: (threadId: string) => Promise<void>;
  moveThread: (threadId: string, folderId: string | null) => Promise<void>;
  togglePinThread: (threadId: string) => Promise<void>;

  createFolder: (name: string) => Promise<ChatFolder | null>;
  renameFolder: (folderId: string, name: string) => Promise<void>;
  deleteFolder: (folderId: string) => Promise<void>;

  setProvider: (providerId: string) => void;
  setModel: (modelId: string) => void;
  setEffort: (effort: ReasoningEffort) => void;

  sendMessage: (promptText?: string) => Promise<void>;
  stop: () => void;
  regenerate: () => Promise<void>;
  approveToolCall: (decision: Omit<ToolApprovalDecision, "threadId">) => Promise<void>;
}

const UNASSIGNED_THREAD_KEY = "__new_thread__";

function invokeTransport(
  transport: StreamTransport,
  request: Parameters<Extract<StreamTransport, (...args: never[]) => unknown>>[0]
): AsyncIterable<StreamChunk> | Promise<AsyncIterable<StreamChunk>> {
  return typeof transport === "function"
    ? transport(request)
    : transport.send(request);
}

/**
 * Headless state and streaming hook powering multi-thread AI chat workspaces.
 * Supports both zero-backend local state and async persistence adapters.
 */
export function useAiWorkspace(
  options: UseAiWorkspaceOptions = {}
): UseAiWorkspaceReturn {
  const {
    transport,
    adapter,
    initialFolders = [],
    initialThreads = [],
    initialActiveThreadId,
    initialMessages = [],
    initialMessagesByThread,
    models: rawModels = [],
    providers: rawProviders,
    defaultProviderId,
    defaultModelId,
    defaultEffort = "medium",
    onFinish,
    onError,
    onActiveThreadChange,
  } = options;

  const resolvedInitialActiveId =
    initialActiveThreadId !== undefined
      ? initialActiveThreadId
      : (initialThreads[0]?.id ?? null);

  const [folders, setFolders] = useState<ChatFolder[]>(() => [...initialFolders]);
  const [threads, setThreads] = useState<ChatThread[]>(() => [...initialThreads]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(
    resolvedInitialActiveId
  );

  const [messagesByThread, setMessagesByThread] = useState<
    Record<string, ChatMessage[]>
  >(() => {
    const map: Record<string, ChatMessage[]> = {};
    if (initialMessagesByThread) {
      for (const [id, list] of Object.entries(initialMessagesByThread)) {
        map[id] = [...list];
      }
    }
    const activeKey = resolvedInitialActiveId ?? UNASSIGNED_THREAD_KEY;
    if (initialMessages.length > 0 || !(activeKey in map)) {
      map[activeKey] = [...initialMessages];
    }
    return map;
  });

  const activeThread = useMemo(
    () => threads.find((thread) => thread.id === activeThreadId) ?? null,
    [threads, activeThreadId]
  );

  const models = useMemo(
    () => resolveModelCatalog(rawModels, activeThread),
    [rawModels, activeThread]
  );

  const providers = useMemo(
    () => deriveProvidersFromModels(models, rawProviders),
    [models, rawProviders]
  );

  const initialModel = useMemo(() => {
    if (activeThread?.modelId) {
      const threadMatch = models.find((m) => m.id === activeThread.modelId);
      if (threadMatch) {
        return threadMatch;
      }
    }
    if (defaultModelId) {
      const explicit = models.find((m) => m.id === defaultModelId);
      if (explicit) {
        return explicit;
      }
    }
    return models.find((m) => m.defaultForProvider) ?? models[0] ?? null;
  }, [activeThread?.modelId, defaultModelId, models]);

  const [selectedModelId, setSelectedModelId] = useState<string>(
    initialModel?.id ?? defaultModelId ?? ""
  );
  const [selectedProviderId, setSelectedProviderId] = useState<string>(
    activeThread?.providerId ??
      initialModel?.provider ??
      defaultProviderId ??
      providers[0]?.id ??
      ""
  );
  const [effort, setEffortState] = useState<ReasoningEffort>(() =>
    normalizeReasoningEffort(activeThread?.effort, defaultEffort)
  );

  const [draft, setDraft] = useState("");
  const [status, setStatus] = useState<WorkspaceStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [isLoadingMessages, setIsLoadingMessages] = useState(false);
  const [approvingId, setApprovingId] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const streamingRef = useRef(false);
  const loadSeqRef = useRef(0);
  const threadsRef = useRef(threads);
  threadsRef.current = threads;
  const activeThreadIdRef = useRef(activeThreadId);
  activeThreadIdRef.current = activeThreadId;
  const messagesByThreadRef = useRef(messagesByThread);
  messagesByThreadRef.current = messagesByThread;

  const activeKey = activeThreadId ?? UNASSIGNED_THREAD_KEY;
  const messages = useMemo(
    () => messagesByThread[activeKey] ?? [],
    [messagesByThread, activeKey]
  );

  const activeModel = useMemo(
    () => models.find((m) => m.id === selectedModelId) ?? models[0] ?? null,
    [models, selectedModelId]
  );

  const isStreaming = status === "streaming";

  // Sync model/provider/effort when active thread switches to one with saved settings.
  useEffect(() => {
    if (!activeThread) {
      return;
    }
    if (activeThread.modelId) {
      setSelectedModelId(activeThread.modelId);
    }
    if (activeThread.providerId) {
      setSelectedProviderId(activeThread.providerId);
    }
    if (activeThread.effort) {
      setEffortState(normalizeReasoningEffort(activeThread.effort, defaultEffort));
    }
  }, [
    activeThread?.id,
    activeThread?.modelId,
    activeThread?.providerId,
    activeThread?.effort,
    defaultEffort,
  ]);

  // Abort in-flight stream on unmount.
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  const reportError = useCallback(
    (err: unknown) => {
      const message = extractChatErrorMessage(err);
      setError(message);
      onError?.(err instanceof Error ? err : new Error(message));
    },
    [onError]
  );

  const clearError = useCallback(() => {
    setError(null);
    setStatus((prev) => (prev === "error" ? "idle" : prev));
  }, []);

  const stop = useCallback(() => {
    streamingRef.current = false;
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    const key = activeThreadIdRef.current ?? UNASSIGNED_THREAD_KEY;
    setMessagesByThread((prev) => {
      const list = prev[key];
      if (!list) {
        return prev;
      }
      return {
        ...prev,
        [key]: list.map((msg) =>
          msg.status === "streaming" ? { ...msg, status: "complete" } : msg
        ),
      };
    });
    setStatus("idle");
  }, []);

  const selectThread = useCallback(
    async (threadId: string | null) => {
      if (abortRef.current) {
        abortRef.current.abort();
        abortRef.current = null;
        setStatus("idle");
      }

      setActiveThreadId(threadId);
      setError(null);
      onActiveThreadChange?.(threadId);

      if (threadId && adapter?.loadThreadMessages) {
        const seq = ++loadSeqRef.current;
        setIsLoadingMessages(true);
        try {
          const loaded = await adapter.loadThreadMessages(threadId);
          if (loadSeqRef.current === seq) {
            setMessagesByThread((prev) => ({
              ...prev,
              [threadId]: [...loaded],
            }));
          }
        } catch (err) {
          if (loadSeqRef.current === seq) {
            reportError(err);
          }
        } finally {
          if (loadSeqRef.current === seq) {
            setIsLoadingMessages(false);
          }
        }
      }
    },
    [adapter, onActiveThreadChange, reportError]
  );

  const createThread = useCallback(
    async (input: CreateThreadInput = {}): Promise<ChatThread> => {
      if (abortRef.current) {
        abortRef.current.abort();
        abortRef.current = null;
        setStatus("idle");
      }

      const payload: CreateThreadInput = {
        title: input.title ?? "New chat",
        folderId: input.folderId ?? null,
        providerId: input.providerId ?? (selectedProviderId || undefined),
        modelId: input.modelId ?? (selectedModelId || undefined),
        effort: input.effort ?? effort,
      };

      const now = new Date().toISOString();
      const created: ChatThread = adapter?.createThread
        ? await adapter.createThread(payload)
        : {
            id: createLocalId("thread"),
            title: payload.title ?? "New chat",
            folderId: payload.folderId ?? null,
            pinned: false,
            providerId: payload.providerId ?? null,
            modelId: payload.modelId ?? null,
            effort: payload.effort ?? effort,
            createdAt: now,
            updatedAt: now,
          };

      setThreads((prev) => [
        created,
        ...prev.filter((item) => item.id !== created.id),
      ]);
      setMessagesByThread((prev) => ({
        ...prev,
        [created.id]: prev[created.id] ?? [],
      }));
      setActiveThreadId(created.id);
      setError(null);
      onActiveThreadChange?.(created.id);
      return created;
    },
    [
      adapter,
      effort,
      onActiveThreadChange,
      selectedModelId,
      selectedProviderId,
    ]
  );

  const renameThread = useCallback(
    async (threadId: string, title: string) => {
      const trimmed = title.trim();
      if (!trimmed) {
        return;
      }
      try {
        await adapter?.renameThread?.(threadId, trimmed);
        setThreads((prev) =>
          prev.map((thread) =>
            thread.id === threadId
              ? { ...thread, title: trimmed, updatedAt: new Date().toISOString() }
              : thread
          )
        );
      } catch (err) {
        reportError(err);
      }
    },
    [adapter, reportError]
  );

  const deleteThread = useCallback(
    async (threadId: string) => {
      try {
        await adapter?.deleteThread?.(threadId);
        const remaining = threadsRef.current.filter(
          (thread) => thread.id !== threadId
        );
        setThreads(remaining);
        setMessagesByThread((prev) => {
          const next = { ...prev };
          delete next[threadId];
          return next;
        });
        if (activeThreadIdRef.current === threadId) {
          if (abortRef.current) {
            abortRef.current.abort();
            abortRef.current = null;
            setStatus("idle");
          }
          const nextActive = remaining[0]?.id ?? null;
          setActiveThreadId(nextActive);
          onActiveThreadChange?.(nextActive);
        }
      } catch (err) {
        reportError(err);
      }
    },
    [adapter, onActiveThreadChange, reportError]
  );

  const moveThread = useCallback(
    async (threadId: string, folderId: string | null) => {
      try {
        await adapter?.moveThread?.(threadId, folderId);
        setThreads((prev) =>
          prev.map((thread) =>
            thread.id === threadId
              ? { ...thread, folderId, updatedAt: new Date().toISOString() }
              : thread
          )
        );
      } catch (err) {
        reportError(err);
      }
    },
    [adapter, reportError]
  );

  const togglePinThread = useCallback(
    async (threadId: string) => {
      const target = threadsRef.current.find((t) => t.id === threadId);
      if (!target) {
        return;
      }
      const nextPinned = !target.pinned;
      try {
        await adapter?.pinThread?.(threadId, nextPinned);
        setThreads((prev) =>
          prev.map((thread) =>
            thread.id === threadId ? { ...thread, pinned: nextPinned } : thread
          )
        );
      } catch (err) {
        reportError(err);
      }
    },
    [adapter, reportError]
  );

  const createFolder = useCallback(
    async (name: string): Promise<ChatFolder | null> => {
      const trimmed = name.trim();
      if (!trimmed) {
        return null;
      }
      try {
        const now = new Date().toISOString();
        const created: ChatFolder = adapter?.createFolder
          ? await adapter.createFolder(trimmed)
          : {
              id: createLocalId("folder"),
              name: trimmed,
              createdAt: now,
              updatedAt: now,
            };
        setFolders((prev) => [...prev, created]);
        return created;
      } catch (err) {
        reportError(err);
        return null;
      }
    },
    [adapter, reportError]
  );

  const renameFolder = useCallback(
    async (folderId: string, name: string) => {
      const trimmed = name.trim();
      if (!trimmed) {
        return;
      }
      try {
        await adapter?.renameFolder?.(folderId, trimmed);
        setFolders((prev) =>
          prev.map((folder) =>
            folder.id === folderId
              ? { ...folder, name: trimmed, updatedAt: new Date().toISOString() }
              : folder
          )
        );
      } catch (err) {
        reportError(err);
      }
    },
    [adapter, reportError]
  );

  const deleteFolder = useCallback(
    async (folderId: string) => {
      try {
        await adapter?.deleteFolder?.(folderId);
        setFolders((prev) => prev.filter((folder) => folder.id !== folderId));
        setThreads((prev) =>
          prev.map((thread) =>
            thread.folderId === folderId ? { ...thread, folderId: null } : thread
          )
        );
      } catch (err) {
        reportError(err);
      }
    },
    [adapter, reportError]
  );

  const setProvider = useCallback(
    (providerId: string) => {
      setSelectedProviderId(providerId);
      const matchingModels = models.filter((m) => m.provider === providerId);
      let nextModelId = selectedModelId;
      if (
        matchingModels.length > 0 &&
        !matchingModels.some((m) => m.id === selectedModelId)
      ) {
        const picked =
          matchingModels.find((m) => m.defaultForProvider) ?? matchingModels[0];
        if (picked) {
          nextModelId = picked.id;
          setSelectedModelId(picked.id);
        }
      }
      const currentId = activeThreadIdRef.current;
      if (currentId) {
        setThreads((prev) =>
          prev.map((t) =>
            t.id === currentId
              ? { ...t, providerId, modelId: nextModelId || t.modelId }
              : t
          )
        );
        void adapter?.updateThreadSettings?.(currentId, {
          providerId,
          modelId: nextModelId || undefined,
        });
      }
    },
    [adapter, models, selectedModelId]
  );

  const setModel = useCallback(
    (modelId: string) => {
      setSelectedModelId(modelId);
      const picked = models.find((m) => m.id === modelId);
      const nextProvider = picked?.provider ?? selectedProviderId;
      if (picked?.provider && picked.provider !== selectedProviderId) {
        setSelectedProviderId(picked.provider);
      }
      const currentId = activeThreadIdRef.current;
      if (currentId) {
        setThreads((prev) =>
          prev.map((t) =>
            t.id === currentId
              ? { ...t, modelId, providerId: nextProvider || t.providerId }
              : t
          )
        );
        void adapter?.updateThreadSettings?.(currentId, {
          providerId: nextProvider || undefined,
          modelId,
        });
      }
    },
    [adapter, models, selectedProviderId]
  );

  const setEffort = useCallback(
    (nextEffort: ReasoningEffort) => {
      setEffortState(nextEffort);
      const currentId = activeThreadIdRef.current;
      if (currentId) {
        setThreads((prev) =>
          prev.map((t) =>
            t.id === currentId ? { ...t, effort: nextEffort } : t
          )
        );
        void adapter?.updateThreadSettings?.(currentId, { effort: nextEffort });
      }
    },
    [adapter]
  );

  const runStream = useCallback(
    async (opts: {
      prompt: string;
      baseMessages: ChatMessage[];
      targetThreadId: string | null;
      regenerate: boolean;
    }) => {
      if (!transport) {
        const err = new Error(
          "No StreamTransport configured. Pass a transport such as createSseStreamTransport('/api/chat')."
        );
        reportError(err);
        setStatus("error");
        return;
      }

      const assistantMsgId = createLocalId("asst");
      const nowIso = new Date().toISOString();
      const assistantPlaceholder: ChatMessage = {
        id: assistantMsgId,
        role: "assistant",
        content: "",
        reasoning: null,
        parts: [],
        approvals: [],
        createdAt: nowIso,
        status: "streaming",
      };

      const initialStorageKey = opts.targetThreadId ?? UNASSIGNED_THREAD_KEY;
      let storageKey = initialStorageKey;
      let resolvedThreadId = opts.targetThreadId;
      let currentAssistantId = assistantMsgId;
      let latestAssistantMessage: ChatMessage = assistantPlaceholder;

      setMessagesByThread((prev) => ({
        ...prev,
        [initialStorageKey]: [...opts.baseMessages, assistantPlaceholder],
      }));

      setError(null);
      streamingRef.current = true;
      setStatus("streaming");

      const controller = new AbortController();
      abortRef.current = controller;

      const promoteUnassignedThread = (newThreadId: string, title?: string) => {
        if (resolvedThreadId === newThreadId) {
          return;
        }
        const previousKey = storageKey;
        storageKey = newThreadId;
        resolvedThreadId = newThreadId;

        setMessagesByThread((prev) => {
          const list = prev[previousKey] ?? [];
          const next = { ...prev, [newThreadId]: list };
          if (previousKey === UNASSIGNED_THREAD_KEY) {
            delete next[UNASSIGNED_THREAD_KEY];
          }
          return next;
        });

        setThreads((prev) => {
          if (prev.some((t) => t.id === newThreadId)) {
            return prev;
          }
          const created: ChatThread = {
            id: newThreadId,
            title: title ?? deriveThreadTitle(opts.prompt),
            folderId: null,
            pinned: false,
            providerId: selectedProviderId || null,
            modelId: selectedModelId || null,
            effort,
            createdAt: nowIso,
            updatedAt: nowIso,
          };
          return [created, ...prev];
        });

        setActiveThreadId(newThreadId);
        onActiveThreadChange?.(newThreadId);
      };

      try {
        const stream = await invokeTransport(transport, {
          threadId: resolvedThreadId,
          message: opts.prompt,
          messages: opts.baseMessages,
          provider: selectedProviderId || undefined,
          model: activeModel?.id ?? (selectedModelId || undefined),
          effort,
          regenerate: opts.regenerate,
          signal: controller.signal,
        });

        for await (const chunk of stream) {
          if (controller.signal.aborted) {
            break;
          }

          if (chunk.type === "thread-created") {
            promoteUnassignedThread(chunk.threadId, chunk.title);
            continue;
          }

          if (chunk.type === "finish" && chunk.threadId) {
            promoteUnassignedThread(chunk.threadId);
          }

          if (chunk.type === "error") {
            setError(chunk.error);
            setStatus("error");
            onError?.(new Error(chunk.error));
          }

          const previousId = currentAssistantId;
          latestAssistantMessage = applyStreamChunkToMessage(
            latestAssistantMessage,
            chunk
          );
          currentAssistantId = latestAssistantMessage.id;

          const activeBucketKey = storageKey;
          setMessagesByThread((prev) => {
            const list = prev[activeBucketKey] ?? [];
            const updated = list.map((msg) =>
              msg.id === previousId
                ? applyStreamChunkToMessage(msg, chunk)
                : msg
            );
            return {
              ...prev,
              [activeBucketKey]: updated,
            };
          });
        }

        // Finalize message status & ensure an untitled/new local thread gets created if backend didn't emit a threadId.
        if (resolvedThreadId === null) {
          promoteUnassignedThread(createLocalId("thread"));
        } else {
          const finalThreadId = resolvedThreadId;
          // Auto-title brand-new "New chat" threads from first prompt.
          setThreads((prev) =>
            prev.map((thread) =>
              thread.id === finalThreadId &&
              (thread.title === "New chat" || !thread.title.trim()) &&
              opts.baseMessages.length === 1
                ? {
                    ...thread,
                    title: deriveThreadTitle(opts.prompt),
                    updatedAt: new Date().toISOString(),
                  }
                : thread
            )
          );
        }

        const finalBucketKey = storageKey;
        const finalAssistantId = currentAssistantId;
        const finalizedMessage: ChatMessage = {
          ...latestAssistantMessage,
          status:
            latestAssistantMessage.status === "error" ? "error" : "complete",
        };
        latestAssistantMessage = finalizedMessage;

        setMessagesByThread((prev) => {
          const list = prev[finalBucketKey] ?? [];
          return {
            ...prev,
            [finalBucketKey]: list.map((msg) =>
              msg.id === finalAssistantId
                ? {
                    ...msg,
                    status: msg.status === "error" ? "error" : "complete",
                  }
                : msg
            ),
          };
        });

        setStatus((prev) => (prev === "error" ? "error" : "idle"));
        onFinish?.({
          threadId: resolvedThreadId,
          message: finalizedMessage,
        });
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) {
          const activeBucketKey = storageKey;
          const finalAssistantId = currentAssistantId;
          setMessagesByThread((prev) => {
            const list = prev[activeBucketKey] ?? [];
            return {
              ...prev,
              [activeBucketKey]: list.map((msg) =>
                msg.id === finalAssistantId
                  ? { ...msg, status: "complete" }
                  : msg
              ),
            };
          });
          setStatus("idle");
        } else {
          const errMessage = extractChatErrorMessage(err);
          const activeBucketKey = storageKey;
          const finalAssistantId = currentAssistantId;
          setMessagesByThread((prev) => {
            const list = prev[activeBucketKey] ?? [];
            return {
              ...prev,
              [activeBucketKey]: list.map((msg) =>
                msg.id === finalAssistantId
                  ? { ...msg, status: "error", error: errMessage }
                  : msg
              ),
            };
          });
          setStatus("error");
          reportError(err);
        }
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          streamingRef.current = false;
        }
      }
    },
    [
      activeModel?.id,
      effort,
      onActiveThreadChange,
      onError,
      onFinish,
      reportError,
      selectedModelId,
      selectedProviderId,
      transport,
    ]
  );

  const sendMessage = useCallback(
    async (promptText?: string) => {
      const raw = promptText !== undefined ? promptText : draft;
      const trimmed = raw.trim();
      if (!trimmed || streamingRef.current || status === "streaming") {
        return;
      }

      const currentThreadId = activeThreadIdRef.current;
      const currentKey = currentThreadId ?? UNASSIGNED_THREAD_KEY;
      const existing = messagesByThreadRef.current[currentKey] ?? [];

      const userMessage: ChatMessage = {
        id: createLocalId("user"),
        role: "user",
        content: trimmed,
        createdAt: new Date().toISOString(),
        status: "complete",
      };

      if (promptText === undefined) {
        setDraft("");
      }

      await runStream({
        prompt: trimmed,
        baseMessages: [...existing, userMessage],
        targetThreadId: currentThreadId,
        regenerate: false,
      });
    },
    [draft, runStream, status]
  );

  const regenerate = useCallback(async () => {
    if (streamingRef.current || status === "streaming") {
      return;
    }

    const currentThreadId = activeThreadIdRef.current;
    const currentKey = currentThreadId ?? UNASSIGNED_THREAD_KEY;
    const currentList = messagesByThreadRef.current[currentKey] ?? [];

    let lastUserIndex = -1;
    for (let i = currentList.length - 1; i >= 0; i -= 1) {
      if (currentList[i]?.role === "user") {
        lastUserIndex = i;
        break;
      }
    }

    if (lastUserIndex < 0) {
      return;
    }

    const lastUserMessage = currentList[lastUserIndex];
    if (!lastUserMessage) {
      return;
    }

    const baseMessages = currentList.slice(0, lastUserIndex + 1);

    await runStream({
      prompt: lastUserMessage.content,
      baseMessages,
      targetThreadId: currentThreadId,
      regenerate: true,
    });
  }, [runStream, status]);

  const approveToolCall = useCallback(
    async (decision: Omit<ToolApprovalDecision, "threadId">) => {
      const currentThreadId = activeThreadIdRef.current;
      const currentKey = currentThreadId ?? UNASSIGNED_THREAD_KEY;
      setApprovingId(decision.approvalId);

      try {
        const updatedMessage = await adapter?.approveToolCall?.({
          threadId: currentThreadId,
          ...decision,
        });

        setMessagesByThread((prev) => {
          const list = prev[currentKey] ?? [];
          return {
            ...prev,
            [currentKey]: list.map((msg) => {
              if (msg.id !== decision.messageId) {
                return msg;
              }
              if (updatedMessage) {
                return updatedMessage;
              }
              const nextStatus = decision.approved ? "approved" : "denied";
              const existingApprovals = msg.approvals ?? [];
              const hasExisting = existingApprovals.some(
                (item) => item.approvalId === decision.approvalId
              );
              const nextApprovals = hasExisting
                ? existingApprovals.map((item) =>
                    item.approvalId === decision.approvalId
                      ? { ...item, status: nextStatus as "approved" | "denied" }
                      : item
                  )
                : [
                    ...existingApprovals,
                    {
                      approvalId: decision.approvalId,
                      status: nextStatus as "approved" | "denied",
                    },
                  ];
              return {
                ...msg,
                approvals: nextApprovals,
              };
            }),
          };
        });
      } catch (err) {
        reportError(err);
      } finally {
        setApprovingId(null);
      }
    },
    [adapter, reportError]
  );

  return {
    folders,
    threads,
    activeThreadId,
    activeThread,
    messages,
    isLoadingMessages,

    models,
    providers,
    selectedProviderId,
    selectedModelId,
    activeModel,
    effort,

    draft,
    setDraft,
    status,
    isStreaming,
    error,
    clearError,
    approvingId,

    selectThread,
    createThread,
    renameThread,
    deleteThread,
    moveThread,
    togglePinThread,

    createFolder,
    renameFolder,
    deleteFolder,

    setProvider,
    setModel,
    setEffort,

    sendMessage,
    stop,
    regenerate,
    approveToolCall,
  };
}
