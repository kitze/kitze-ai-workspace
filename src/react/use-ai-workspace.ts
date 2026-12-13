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

export type WorkspaceErrorSource = "stream" | "persistence";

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
  errorSource: WorkspaceErrorSource | null;
  clearError: () => void;
  approvingId: string | null;
  pendingApprovalIds: ReadonlySet<string>;

  selectThread: (threadId: string | null) => Promise<void>;
  createThread: (input?: CreateThreadInput) => Promise<ChatThread | null>;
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

function resolveProviderAndModelSelection(params: {
  models: readonly AiModelOption[];
  providers: readonly AiProviderOption[];
  preferredProviderId?: string | null;
  preferredModelId?: string | null;
  defaultProviderId?: string;
  defaultModelId?: string;
}): { providerId: string; modelId: string } {
  const {
    models,
    providers,
    preferredProviderId,
    preferredModelId,
    defaultProviderId,
    defaultModelId,
  } = params;

  const pickModelForProvider = (pid: string): AiModelOption | undefined =>
    models.find((m) => m.provider === pid && m.defaultForProvider) ??
    models.find((m) => m.provider === pid);

  // 1. Explicit model + optional provider
  if (preferredModelId) {
    const exact = models.find((m) => m.id === preferredModelId);
    if (exact) {
      if (!preferredProviderId || exact.provider === preferredProviderId) {
        return { providerId: exact.provider, modelId: exact.id };
      }
    } else if (!preferredProviderId) {
      return {
        providerId: defaultProviderId ?? providers[0]?.id ?? "",
        modelId: preferredModelId,
      };
    }
  }

  // 2. Explicit preferred provider (e.g. thread.providerId)
  if (preferredProviderId) {
    const picked = pickModelForProvider(preferredProviderId);
    return {
      providerId: preferredProviderId,
      modelId: picked?.id ?? preferredModelId ?? defaultModelId ?? "",
    };
  }

  // 3. Explicit defaultModelId (matching defaultProviderId if both provided)
  if (defaultModelId) {
    const exact = models.find((m) => m.id === defaultModelId);
    if (exact && (!defaultProviderId || exact.provider === defaultProviderId)) {
      return { providerId: exact.provider, modelId: exact.id };
    }
  }

  // 4. Explicit defaultProviderId
  if (defaultProviderId) {
    const picked = pickModelForProvider(defaultProviderId);
    return {
      providerId: defaultProviderId,
      modelId: picked?.id ?? defaultModelId ?? "",
    };
  }

  // 5. Fallback to defaultModelId or global catalog default
  if (defaultModelId) {
    const exact = models.find((m) => m.id === defaultModelId);
    if (exact) {
      return { providerId: exact.provider, modelId: exact.id };
    }
  }

  const fallbackModel =
    models.find((m) => m.defaultForProvider) ?? models[0] ?? null;
  return {
    providerId: fallbackModel?.provider ?? providers[0]?.id ?? "",
    modelId: fallbackModel?.id ?? defaultModelId ?? "",
  };
}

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

  const initialSelection = useMemo(
    () =>
      resolveProviderAndModelSelection({
        models,
        providers,
        preferredProviderId: activeThread?.providerId,
        preferredModelId: activeThread?.modelId,
        defaultProviderId,
        defaultModelId,
      }),
    [
      models,
      providers,
      activeThread?.providerId,
      activeThread?.modelId,
      defaultProviderId,
      defaultModelId,
    ]
  );

  const [selectedModelId, setSelectedModelId] = useState<string>(
    initialSelection.modelId
  );
  const [selectedProviderId, setSelectedProviderId] = useState<string>(
    initialSelection.providerId
  );
  const [effort, setEffortState] = useState<ReasoningEffort>(() =>
    normalizeReasoningEffort(activeThread?.effort, defaultEffort)
  );

  const [draft, setDraft] = useState("");
  const [status, setStatus] = useState<WorkspaceStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [errorSource, setErrorSource] = useState<WorkspaceErrorSource | null>(
    null
  );
  const [isLoadingMessages, setIsLoadingMessages] = useState(false);
  const [pendingApprovalIds, setPendingApprovalIds] = useState<Set<string>>(
    () => new Set()
  );

  const approvingId = useMemo(() => {
    const first = pendingApprovalIds.values().next();
    return first.done ? null : first.value;
  }, [pendingApprovalIds]);

  const abortRef = useRef<AbortController | null>(null);
  const streamingRef = useRef(false);
  const streamGenRef = useRef(0);
  const activeStreamBucketRef = useRef<string | null>(null);
  const activeStreamAssistantIdRef = useRef<string | null>(null);
  const loadSeqRef = useRef(0);
  const loadingThreadIdRef = useRef<string | null>(null);
  const hydratedThreadIdsRef = useRef<Set<string>>(
    new Set([
      ...(initialMessagesByThread ? Object.keys(initialMessagesByThread) : []),
      ...(initialMessages.length > 0 && resolvedInitialActiveId
        ? [resolvedInitialActiveId]
        : []),
    ])
  );
  const localThreadIdsRef = useRef<Set<string>>(new Set());
  const threadIdRemapRef = useRef<Map<string, string>>(new Map());
  const messageIdRemapRef = useRef<Map<string, string>>(new Map());
  const settingsQueueRef = useRef<Map<string, Promise<void>>>(new Map());
  const settingsSeqRef = useRef<Map<string, number>>(new Map());

  const threadsRef = useRef(threads);
  threadsRef.current = threads;
  const activeThreadIdRef = useRef(activeThreadId);
  activeThreadIdRef.current = activeThreadId;
  const messagesByThreadRef = useRef(messagesByThread);
  messagesByThreadRef.current = messagesByThread;
  const selectedProviderIdRef = useRef(selectedProviderId);
  selectedProviderIdRef.current = selectedProviderId;
  const selectedModelIdRef = useRef(selectedModelId);
  selectedModelIdRef.current = selectedModelId;
  const effortRef = useRef(effort);
  effortRef.current = effort;

  const resolveCurrentThreadKey = useCallback((key: string): string => {
    let curr = key;
    const seen = new Set<string>();
    while (threadIdRemapRef.current.has(curr) && !seen.has(curr)) {
      seen.add(curr);
      curr = threadIdRemapRef.current.get(curr)!;
    }
    return curr;
  }, []);

  const resolveCurrentMessageId = useCallback((id: string): string => {
    let curr = id;
    const seen = new Set<string>();
    while (messageIdRemapRef.current.has(curr) && !seen.has(curr)) {
      seen.add(curr);
      curr = messageIdRemapRef.current.get(curr)!;
    }
    return curr;
  }, []);

  const activeKey = activeThreadId ?? UNASSIGNED_THREAD_KEY;
  const messages = useMemo(
    () => messagesByThread[activeKey] ?? [],
    [messagesByThread, activeKey]
  );

  const activeModel = useMemo(
    () =>
      models.find(
        (m) => m.id === selectedModelId && m.provider === selectedProviderId
      ) ??
      models.find((m) => m.id === selectedModelId) ??
      models.find((m) => m.provider === selectedProviderId) ??
      models[0] ??
      null,
    [models, selectedModelId, selectedProviderId]
  );

  const isStreaming = status === "streaming";

  // Sync model/provider/effort cohesively whenever active thread changes.
  const prevSyncedThreadIdRef = useRef<string | null>(resolvedInitialActiveId);
  useEffect(() => {
    if (!activeThread) {
      prevSyncedThreadIdRef.current = null;
      return;
    }
    const threadChanged = prevSyncedThreadIdRef.current !== activeThread.id;
    prevSyncedThreadIdRef.current = activeThread.id;

    if (
      threadChanged ||
      activeThread.providerId !== undefined ||
      activeThread.modelId !== undefined
    ) {
      const resolved = resolveProviderAndModelSelection({
        models,
        providers,
        preferredProviderId: activeThread.providerId,
        preferredModelId: activeThread.modelId,
        defaultProviderId,
        defaultModelId,
      });
      if (resolved.providerId) {
        setSelectedProviderId(resolved.providerId);
      }
      if (resolved.modelId) {
        setSelectedModelId(resolved.modelId);
      }
    }
    if (activeThread.effort) {
      setEffortState(
        normalizeReasoningEffort(activeThread.effort, defaultEffort)
      );
    } else if (threadChanged) {
      setEffortState(defaultEffort);
    }
  }, [
    activeThread?.id,
    activeThread?.modelId,
    activeThread?.providerId,
    activeThread?.effort,
    defaultEffort,
    defaultModelId,
    defaultProviderId,
    models,
    providers,
  ]);

  // Abort in-flight stream on unmount.
  useEffect(() => {
    return () => {
      streamGenRef.current += 1;
      streamingRef.current = false;
      abortRef.current?.abort();
      abortRef.current = null;
      loadSeqRef.current += 1;
      loadingThreadIdRef.current = null;
    };
  }, []);

  const reportError = useCallback(
    (err: unknown, source: WorkspaceErrorSource = "persistence") => {
      const message = extractChatErrorMessage(err);
      setError(message);
      setErrorSource(source);
      try {
        onError?.(err instanceof Error ? err : new Error(message));
      } catch {
        // Ignore consumer error-handler failures.
      }
    },
    [onError]
  );

  const clearError = useCallback(() => {
    setError(null);
    setErrorSource(null);
    setStatus((prev) => (prev === "error" ? "idle" : prev));
  }, []);

  const cancelActiveStream = useCallback(() => {
    const hadActive = Boolean(abortRef.current) || streamingRef.current;
    streamGenRef.current += 1;
    streamingRef.current = false;
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    const bucketKey = activeStreamBucketRef.current;
    const assistantId = activeStreamAssistantIdRef.current;
    activeStreamBucketRef.current = null;
    activeStreamAssistantIdRef.current = null;

    if (bucketKey) {
      const currentBucket = resolveCurrentThreadKey(bucketKey);
      const currentAssistantId = assistantId
        ? resolveCurrentMessageId(assistantId)
        : null;
      setMessagesByThread((prev) => {
        const list = prev[currentBucket];
        if (!list) {
          return prev;
        }
        return {
          ...prev,
          [currentBucket]: list.map((msg) =>
            (currentAssistantId ? msg.id === currentAssistantId : true) &&
            msg.status === "streaming"
              ? { ...msg, status: "complete" }
              : msg
          ),
        };
      });
    }
    if (hadActive) {
      setStatus("idle");
    }
  }, [resolveCurrentMessageId, resolveCurrentThreadKey]);

  const stop = useCallback(() => {
    cancelActiveStream();
    setStatus("idle");
  }, [cancelActiveStream]);

  const invalidatePendingLoad = useCallback(() => {
    loadSeqRef.current += 1;
    loadingThreadIdRef.current = null;
    setIsLoadingMessages(false);
  }, []);

  const loadThreadHistory = useCallback(
    async (threadId: string) => {
      if (!adapter?.loadThreadMessages) {
        return;
      }
      const seq = ++loadSeqRef.current;
      loadingThreadIdRef.current = threadId;
      setIsLoadingMessages(true);
      try {
        const loaded = await adapter.loadThreadMessages(threadId);
        if (loadSeqRef.current === seq) {
          hydratedThreadIdsRef.current.add(threadId);
          setMessagesByThread((prev) => ({
            ...prev,
            [threadId]: [...loaded],
          }));
        }
      } catch (err) {
        if (loadSeqRef.current === seq) {
          reportError(err, "persistence");
        }
      } finally {
        if (loadSeqRef.current === seq) {
          loadingThreadIdRef.current = null;
          setIsLoadingMessages(false);
        }
      }
    },
    [adapter, reportError]
  );

  // Hydrate initial active thread if metadata was supplied without preloaded messages.
  const initialHydrationTriggeredRef = useRef(false);
  useEffect(() => {
    if (initialHydrationTriggeredRef.current) {
      return;
    }
    initialHydrationTriggeredRef.current = true;
    if (
      resolvedInitialActiveId &&
      adapter?.loadThreadMessages &&
      !hydratedThreadIdsRef.current.has(resolvedInitialActiveId)
    ) {
      void loadThreadHistory(resolvedInitialActiveId);
    }
  }, [adapter, loadThreadHistory, resolvedInitialActiveId]);

  const selectThread = useCallback(
    async (threadId: string | null) => {
      cancelActiveStream();
      invalidatePendingLoad();

      activeThreadIdRef.current = threadId;
      setActiveThreadId(threadId);
      setError(null);
      setErrorSource(null);
      setStatus("idle");
      try {
        onActiveThreadChange?.(threadId);
      } catch {
        // Ignore consumer navigation callback error.
      }

      if (threadId && adapter?.loadThreadMessages) {
        await loadThreadHistory(threadId);
      }
    },
    [
      adapter,
      cancelActiveStream,
      invalidatePendingLoad,
      loadThreadHistory,
      onActiveThreadChange,
    ]
  );

  const createThread = useCallback(
    async (input: CreateThreadInput = {}): Promise<ChatThread | null> => {
      const payload: CreateThreadInput = {
        title: input.title ?? "New chat",
        folderId: input.folderId ?? null,
        providerId: input.providerId ?? (selectedProviderIdRef.current || undefined),
        modelId: input.modelId ?? (selectedModelIdRef.current || undefined),
        effort: input.effort ?? effortRef.current,
      };

      try {
        const now = new Date().toISOString();
        const isLocal = !adapter?.createThread;
        const created: ChatThread = adapter?.createThread
          ? await adapter.createThread(payload)
          : {
              id: createLocalId("thread"),
              title: payload.title ?? "New chat",
              folderId: payload.folderId ?? null,
              pinned: false,
              providerId: payload.providerId ?? null,
              modelId: payload.modelId ?? null,
              effort: payload.effort ?? effortRef.current,
              createdAt: now,
              updatedAt: now,
            };

        if (isLocal) {
          localThreadIdsRef.current.add(created.id);
        }
        hydratedThreadIdsRef.current.add(created.id);

        cancelActiveStream();
        invalidatePendingLoad();

        setThreads((prev) => {
          const next = [
            created,
            ...prev.filter((item) => item.id !== created.id),
          ];
          threadsRef.current = next;
          return next;
        });
        setMessagesByThread((prev) => ({
          ...prev,
          [created.id]: prev[created.id] ?? [],
        }));
        activeThreadIdRef.current = created.id;
        setActiveThreadId(created.id);
        setError(null);
        setErrorSource(null);
        setStatus("idle");
        try {
          onActiveThreadChange?.(created.id);
        } catch {
          // Ignore consumer navigation callback error.
        }
        return created;
      } catch (err) {
        reportError(err, "persistence");
        return null;
      }
    },
    [
      adapter,
      cancelActiveStream,
      invalidatePendingLoad,
      onActiveThreadChange,
      reportError,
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
        reportError(err, "persistence");
      }
    },
    [adapter, reportError]
  );

  const deleteThread = useCallback(
    async (threadId: string) => {
      try {
        await adapter?.deleteThread?.(threadId);
        localThreadIdsRef.current.delete(threadId);
        hydratedThreadIdsRef.current.delete(threadId);

        const remainingSync = threadsRef.current.filter(
          (thread) => thread.id !== threadId
        );
        threadsRef.current = remainingSync;

        setThreads((prev) => prev.filter((thread) => thread.id !== threadId));

        setMessagesByThread((prev) => {
          const next = { ...prev };
          delete next[threadId];
          return next;
        });

        if (loadingThreadIdRef.current === threadId) {
          invalidatePendingLoad();
        }

        if (activeThreadIdRef.current === threadId) {
          const nextActiveToLoad = remainingSync[0]?.id ?? null;
          cancelActiveStream();
          invalidatePendingLoad();
          activeThreadIdRef.current = nextActiveToLoad;
          setActiveThreadId(nextActiveToLoad);
          setError(null);
          setErrorSource(null);
          setStatus("idle");
          try {
            onActiveThreadChange?.(nextActiveToLoad);
          } catch {
            // Ignore consumer navigation callback error.
          }
          if (
            nextActiveToLoad &&
            adapter?.loadThreadMessages &&
            !hydratedThreadIdsRef.current.has(nextActiveToLoad)
          ) {
            await loadThreadHistory(nextActiveToLoad);
          }
        }
      } catch (err) {
        reportError(err, "persistence");
      }
    },
    [
      adapter,
      cancelActiveStream,
      invalidatePendingLoad,
      loadThreadHistory,
      onActiveThreadChange,
      reportError,
    ]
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

  const persistThreadSettings = useCallback(
    (
      threadId: string,
      patch: { providerId?: string; modelId?: string; effort?: ReasoningEffort },
      rollback: {
        providerId?: string | null;
        modelId?: string | null;
        effort?: ReasoningEffort;
      }
    ) => {
      if (!adapter?.updateThreadSettings) {
        return;
      }
      const seq = (settingsSeqRef.current.get(threadId) ?? 0) + 1;
      settingsSeqRef.current.set(threadId, seq);

      const prevQueue = settingsQueueRef.current.get(threadId) ?? Promise.resolve();
      const nextQueue = prevQueue
        .catch(() => undefined)
        .then(async () => {
          try {
            await adapter.updateThreadSettings?.(threadId, patch);
          } catch (err) {
            reportError(err, "persistence");
            if (settingsSeqRef.current.get(threadId) === seq) {
              setThreads((prev) =>
                prev.map((t) =>
                  t.id === threadId
                    ? {
                        ...t,
                        providerId:
                          rollback.providerId !== undefined
                            ? rollback.providerId
                            : t.providerId,
                        modelId:
                          rollback.modelId !== undefined
                            ? rollback.modelId
                            : t.modelId,
                        effort:
                          rollback.effort !== undefined
                            ? rollback.effort
                            : t.effort,
                      }
                    : t
                )
              );
              if (activeThreadIdRef.current === threadId) {
                if (rollback.providerId) {
                  setSelectedProviderId(rollback.providerId);
                }
                if (rollback.modelId) {
                  setSelectedModelId(rollback.modelId);
                }
                if (rollback.effort) {
                  setEffortState(rollback.effort);
                }
              }
            }
          }
        });
      settingsQueueRef.current.set(threadId, nextQueue);
    },
    [adapter, reportError]
  );

  const setProvider = useCallback(
    (providerId: string) => {
      const prevProvider = selectedProviderIdRef.current;
      const prevModel = selectedModelIdRef.current;
      setSelectedProviderId(providerId);
      const matchingModels = models.filter((m) => m.provider === providerId);
      let nextModelId = prevModel;
      if (
        matchingModels.length > 0 &&
        !matchingModels.some((m) => m.id === prevModel)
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
        const prevThread = threadsRef.current.find((t) => t.id === currentId);
        setThreads((prev) =>
          prev.map((t) =>
            t.id === currentId
              ? { ...t, providerId, modelId: nextModelId || t.modelId }
              : t
          )
        );
        persistThreadSettings(
          currentId,
          { providerId, modelId: nextModelId || undefined },
          {
            providerId: prevThread?.providerId ?? (prevProvider || null),
            modelId: prevThread?.modelId ?? (prevModel || null),
          }
        );
      }
    },
    [models, persistThreadSettings]
  );

  const setModel = useCallback(
    (modelId: string) => {
      const prevProvider = selectedProviderIdRef.current;
      const prevModel = selectedModelIdRef.current;
      setSelectedModelId(modelId);
      const picked = models.find((m) => m.id === modelId);
      const nextProvider = picked?.provider ?? prevProvider;
      if (picked?.provider && picked.provider !== prevProvider) {
        setSelectedProviderId(picked.provider);
      }
      const currentId = activeThreadIdRef.current;
      if (currentId) {
        const prevThread = threadsRef.current.find((t) => t.id === currentId);
        setThreads((prev) =>
          prev.map((t) =>
            t.id === currentId
              ? { ...t, modelId, providerId: nextProvider || t.providerId }
              : t
          )
        );
        persistThreadSettings(
          currentId,
          { providerId: nextProvider || undefined, modelId },
          {
            providerId: prevThread?.providerId ?? (prevProvider || null),
            modelId: prevThread?.modelId ?? (prevModel || null),
          }
        );
      }
    },
    [models, persistThreadSettings]
  );

  const setEffort = useCallback(
    (nextEffort: ReasoningEffort) => {
      const prevEffort = effortRef.current;
      setEffortState(nextEffort);
      const currentId = activeThreadIdRef.current;
      if (currentId) {
        const prevThread = threadsRef.current.find((t) => t.id === currentId);
        setThreads((prev) =>
          prev.map((t) =>
            t.id === currentId ? { ...t, effort: nextEffort } : t
          )
        );
        persistThreadSettings(
          currentId,
          { effort: nextEffort },
          { effort: prevThread?.effort ?? prevEffort }
        );
      }
    },
    [persistThreadSettings]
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
        reportError(err, "stream");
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

      const gen = ++streamGenRef.current;
      const controller = new AbortController();
      abortRef.current = controller;
      streamingRef.current = true;
      activeStreamBucketRef.current = initialStorageKey;
      activeStreamAssistantIdRef.current = assistantMsgId;
      setError(null);
      setErrorSource(null);
      setStatus("streaming");

      const isCurrentStream = () =>
        !controller.signal.aborted &&
        streamGenRef.current === gen &&
        abortRef.current === controller;

      const promoteUnassignedThread = (newThreadId: string, title?: string) => {
        if (resolvedThreadId === newThreadId) {
          return;
        }
        const previousKey = storageKey;
        const canPromote =
          previousKey === UNASSIGNED_THREAD_KEY ||
          localThreadIdsRef.current.has(previousKey);
        if (!canPromote) {
          return;
        }

        storageKey = newThreadId;
        resolvedThreadId = newThreadId;
        activeStreamBucketRef.current = newThreadId;
        threadIdRemapRef.current.set(previousKey, newThreadId);
        localThreadIdsRef.current.delete(previousKey);
        hydratedThreadIdsRef.current.add(newThreadId);

        setMessagesByThread((prev) => {
          const sourceList = prev[previousKey] ?? [];
          const existingTarget = prev[newThreadId];
          const next = { ...prev };
          delete next[previousKey];
          if (existingTarget && existingTarget.length > 0) {
            const seenIds = new Set(existingTarget.map((m) => m.id));
            next[newThreadId] = [
              ...existingTarget,
              ...sourceList.filter((m) => !seenIds.has(m.id)),
            ];
          } else {
            next[newThreadId] = sourceList;
          }
          return next;
        });

        setThreads((prev) => {
          const hasTarget = prev.some((t) => t.id === newThreadId);
          const sourceThread = prev.find((t) => t.id === previousKey);
          const withoutSource = prev.filter((t) => t.id !== previousKey);
          if (hasTarget) {
            threadsRef.current = withoutSource;
            return withoutSource;
          }
          const promoted: ChatThread = sourceThread
            ? {
                ...sourceThread,
                id: newThreadId,
                title: title ?? sourceThread.title,
                updatedAt: nowIso,
              }
            : {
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
          const next = [promoted, ...withoutSource];
          threadsRef.current = next;
          return next;
        });

        activeThreadIdRef.current = newThreadId;
        setActiveThreadId(newThreadId);
        try {
          onActiveThreadChange?.(newThreadId);
        } catch {
          // Do not fail an in-flight stream because of a consumer callback error.
        }
      };

      let finishedCleanly = false;
      let finalizedMessage: ChatMessage = latestAssistantMessage;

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

        if (!isCurrentStream()) {
          return;
        }

        for await (const chunk of stream) {
          if (!isCurrentStream()) {
            break;
          }

          if (chunk.type === "error") {
            throw new Error(chunk.error);
          }

          if (chunk.type === "thread-created") {
            promoteUnassignedThread(chunk.threadId, chunk.title);
            continue;
          }

          if (chunk.type === "finish" && chunk.threadId) {
            promoteUnassignedThread(chunk.threadId);
          }

          const previousId = currentAssistantId;
          latestAssistantMessage = applyStreamChunkToMessage(
            latestAssistantMessage,
            chunk
          );
          currentAssistantId = latestAssistantMessage.id;
          if (currentAssistantId !== previousId) {
            messageIdRemapRef.current.set(previousId, currentAssistantId);
            activeStreamAssistantIdRef.current = currentAssistantId;
          }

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

        if (!isCurrentStream()) {
          return;
        }

        // Finalize message status & ensure an untitled/new local thread gets created if backend didn't emit a threadId.
        if (resolvedThreadId === null) {
          const localId = createLocalId("thread");
          localThreadIdsRef.current.add(localId);
          promoteUnassignedThread(localId);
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
        finalizedMessage = {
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
        finishedCleanly = true;
      } catch (err) {
        const activeBucketKey = resolveCurrentThreadKey(storageKey);
        const finalAssistantId = resolveCurrentMessageId(currentAssistantId);

        if (isAbortError(err) || controller.signal.aborted || streamGenRef.current !== gen) {
          setMessagesByThread((prev) => {
            const list = prev[activeBucketKey];
            if (!list) {
              return prev;
            }
            return {
              ...prev,
              [activeBucketKey]: list.map((msg) =>
                msg.id === finalAssistantId && msg.status === "streaming"
                  ? { ...msg, status: "complete" }
                  : msg
              ),
            };
          });
          if (streamGenRef.current === gen) {
            setStatus("idle");
          }
        } else {
          const errMessage = extractChatErrorMessage(err);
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
          if (streamGenRef.current === gen) {
            setStatus("error");
            reportError(err, "stream");
          }
        }
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          streamingRef.current = false;
          activeStreamBucketRef.current = null;
          activeStreamAssistantIdRef.current = null;
        }
      }

      if (finishedCleanly) {
        try {
          onFinish?.({
            threadId: resolvedThreadId,
            message: finalizedMessage,
          });
        } catch {
          // Do not rewrite completed message status when consumer onFinish throws.
        }
      }
    },
    [
      activeModel?.id,
      effort,
      onActiveThreadChange,
      onFinish,
      reportError,
      resolveCurrentMessageId,
      resolveCurrentThreadKey,
      selectedModelId,
      selectedProviderId,
      transport,
    ]
  );

  const sendMessage = useCallback(
    async (promptText?: string) => {
      const raw = promptText !== undefined ? promptText : draft;
      const trimmed = raw.trim();
      const currentThreadId = activeThreadIdRef.current;

      if (
        !trimmed ||
        streamingRef.current ||
        status === "streaming" ||
        (loadingThreadIdRef.current !== null &&
          loadingThreadIdRef.current === currentThreadId)
      ) {
        return;
      }

      if (!transport) {
        const err = new Error(
          "No StreamTransport configured. Pass a transport such as createSseStreamTransport('/api/chat')."
        );
        reportError(err, "stream");
        setStatus("error");
        return;
      }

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
    [draft, reportError, runStream, status, transport]
  );

  const regenerate = useCallback(async () => {
    const currentThreadId = activeThreadIdRef.current;
    if (
      streamingRef.current ||
      status === "streaming" ||
      (loadingThreadIdRef.current !== null &&
        loadingThreadIdRef.current === currentThreadId)
    ) {
      return;
    }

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
      const capturedThreadId = activeThreadIdRef.current;
      const capturedKey = capturedThreadId ?? UNASSIGNED_THREAD_KEY;
      const approvalKey = decision.approvalId;

      setPendingApprovalIds((prev) => {
        const next = new Set(prev);
        next.add(approvalKey);
        return next;
      });

      try {
        const updatedMessage = await adapter?.approveToolCall?.({
          threadId: capturedThreadId,
          ...decision,
        });

        const resolvedKey = resolveCurrentThreadKey(capturedKey);
        const resolvedMsgId = resolveCurrentMessageId(decision.messageId);

        setMessagesByThread((prev) => {
          const targetBucket =
            prev[resolvedKey] !== undefined ? resolvedKey : capturedKey;
          const list = prev[targetBucket] ?? [];
          return {
            ...prev,
            [targetBucket]: list.map((msg) => {
              if (msg.id !== resolvedMsgId && msg.id !== decision.messageId) {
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
        reportError(err, "persistence");
      } finally {
        setPendingApprovalIds((prev) => {
          if (!prev.has(approvalKey)) {
            return prev;
          }
          const next = new Set(prev);
          next.delete(approvalKey);
          return next;
        });
      }
    },
    [adapter, reportError, resolveCurrentMessageId, resolveCurrentThreadKey]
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
    errorSource,
    clearError,
    approvingId,
    pendingApprovalIds,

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
