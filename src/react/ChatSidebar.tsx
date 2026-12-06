import {
  useMemo,
  useState,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
} from "react";
import { groupThreadsForSidebar } from "../core/helpers";
import type { ChatFolder, ChatThread } from "../core/types";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  FolderIcon,
  FolderPlusIcon,
  MessageSquareIcon,
  PencilIcon,
  PinIcon,
  PlusIcon,
  TrashIcon,
} from "./icons";
import { cn } from "./utils";

export interface ChatSidebarClassNames {
  root?: string;
  header?: string;
  newChatButton?: string;
  searchInput?: string;
  scrollArea?: string;
  section?: string;
  sectionTitle?: string;
  folderHeader?: string;
  threadRow?: string;
  activeThreadRow?: string;
  footer?: string;
}

export interface ChatSidebarProps {
  folders: readonly ChatFolder[];
  threads: readonly ChatThread[];
  activeThreadId: string | null;
  onSelectThread: (threadId: string) => void;
  onCreateThread: (folderId?: string | null) => void;
  onRenameThread?: (threadId: string, title: string) => void;
  onDeleteThread?: (threadId: string) => void;
  onMoveThread?: (threadId: string, folderId: string | null) => void;
  onTogglePinThread?: (threadId: string) => void;
  onCreateFolder?: (name: string) => void;
  onRenameFolder?: (folderId: string, name: string) => void;
  onDeleteFolder?: (folderId: string) => void;
  searchable?: boolean;
  newChatLabel?: string;
  emptyLabel?: string;
  isLoading?: boolean;
  headerSlot?: ReactNode;
  footerSlot?: ReactNode;
  className?: string;
  classNames?: ChatSidebarClassNames;
  style?: CSSProperties;
}

export function ChatSidebar({
  folders,
  threads,
  activeThreadId,
  onSelectThread,
  onCreateThread,
  onRenameThread,
  onDeleteThread,
  onMoveThread,
  onTogglePinThread,
  onCreateFolder,
  onRenameFolder,
  onDeleteFolder,
  searchable = false,
  newChatLabel = "New Chat",
  emptyLabel = "No chats yet. Start a new conversation.",
  isLoading = false,
  headerSlot,
  footerSlot,
  className,
  classNames,
  style,
}: ChatSidebarProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [collapsedFolders, setCollapsedFolders] = useState<
    Record<string, boolean>
  >({});

  // Create folder inline form
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");

  // Inline folder rename
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [folderRenameValue, setFolderRenameValue] = useState("");

  // Confirm folder delete
  const [confirmDeleteFolderId, setConfirmDeleteFolderId] = useState<
    string | null
  >(null);

  // Inline thread rename
  const [renamingThreadId, setRenamingThreadId] = useState<string | null>(null);
  const [threadRenameValue, setThreadRenameValue] = useState("");

  // Move thread selector
  const [movingThreadId, setMovingThreadId] = useState<string | null>(null);

  // Confirm thread delete
  const [confirmDeleteThreadId, setConfirmDeleteThreadId] = useState<
    string | null
  >(null);

  const grouped = useMemo(
    () => groupThreadsForSidebar(threads, folders, { searchQuery }),
    [threads, folders, searchQuery]
  );

  const toggleFolderCollapsed = (folderId: string) => {
    setCollapsedFolders((prev) => ({
      ...prev,
      [folderId]: !prev[folderId],
    }));
  };

  const handleCreateFolderSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = newFolderName.trim();
    if (!trimmed || !onCreateFolder) {
      return;
    }
    onCreateFolder(trimmed);
    setNewFolderName("");
    setCreatingFolder(false);
  };

  const startFolderRename = (folder: ChatFolder) => {
    if (!onRenameFolder) {
      return;
    }
    setRenamingFolderId(folder.id);
    setFolderRenameValue(folder.name);
    setConfirmDeleteFolderId(null);
  };

  const commitFolderRename = () => {
    if (!renamingFolderId) {
      return;
    }
    const trimmed = folderRenameValue.trim();
    if (trimmed) {
      onRenameFolder?.(renamingFolderId, trimmed);
    }
    setRenamingFolderId(null);
  };

  const startThreadRename = (thread: ChatThread) => {
    if (!onRenameThread) {
      return;
    }
    setRenamingThreadId(thread.id);
    setThreadRenameValue(thread.title);
    setConfirmDeleteThreadId(null);
    setMovingThreadId(null);
  };

  const commitThreadRename = () => {
    if (!renamingThreadId) {
      return;
    }
    const trimmed = threadRenameValue.trim();
    if (trimmed) {
      onRenameThread?.(renamingThreadId, trimmed);
    }
    setRenamingThreadId(null);
  };

  const renderThreadRow = (thread: ChatThread) => {
    const isActive = thread.id === activeThreadId;
    const isRenaming = renamingThreadId === thread.id;
    const isConfirmingDelete = confirmDeleteThreadId === thread.id;
    const isMoving = movingThreadId === thread.id;

    return (
      <div
        key={thread.id}
        data-kitze-ai-thread-row=""
        data-thread-id={thread.id}
        data-active={isActive ? "true" : "false"}
        className={cn(
          classNames?.threadRow,
          isActive && classNames?.activeThreadRow
        )}
        style={{
          display: "flex",
          flexDirection: "column",
          gap: "0.25rem",
          padding: "0.375rem 0.5rem",
          borderRadius: "0.5rem",
          fontWeight: isActive ? 600 : 400,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "0.375rem",
          }}
        >
          {isRenaming ? (
            <input
              type="text"
              autoFocus
              aria-label={`Rename ${thread.title}`}
              data-kitze-ai-thread-rename-input=""
              value={threadRenameValue}
              onChange={(event) => setThreadRenameValue(event.target.value)}
              onBlur={commitThreadRename}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitThreadRename();
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  setRenamingThreadId(null);
                }
              }}
              style={{ flex: 1, minWidth: 0, fontSize: "0.85rem" }}
            />
          ) : (
            <button
              type="button"
              aria-current={isActive ? "page" : undefined}
              onClick={() => onSelectThread(thread.id)}
              onDoubleClick={() => startThreadRename(thread)}
              style={{
                display: "flex",
                alignItems: "center",
                gap: "0.5rem",
                flex: 1,
                minWidth: 0,
                border: 0,
                background: "transparent",
                color: "inherit",
                textAlign: "left",
                cursor: "pointer",
                padding: 0,
                font: "inherit",
              }}
            >
              <MessageSquareIcon width={14} height={14} style={{ flexShrink: 0 }} />
              <span
                style={{
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {thread.title}
              </span>
            </button>
          )}

          {!isRenaming && (
            <div
              data-kitze-ai-thread-actions=""
              style={{ display: "inline-flex", alignItems: "center", gap: "0.25rem" }}
            >
              {onTogglePinThread && (
                <button
                  type="button"
                  aria-label={
                    thread.pinned
                      ? `Unpin ${thread.title}`
                      : `Pin ${thread.title}`
                  }
                  onClick={() => onTogglePinThread(thread.id)}
                  style={{
                    border: 0,
                    background: "transparent",
                    color: "inherit",
                    cursor: "pointer",
                    padding: "0.125rem",
                    opacity: thread.pinned ? 1 : 0.65,
                  }}
                >
                  <PinIcon width={13} height={13} />
                </button>
              )}

              {onRenameThread && (
                <button
                  type="button"
                  aria-label={`Rename thread ${thread.title}`}
                  onClick={() => startThreadRename(thread)}
                  style={{
                    border: 0,
                    background: "transparent",
                    color: "inherit",
                    cursor: "pointer",
                    padding: "0.125rem",
                    opacity: 0.65,
                  }}
                >
                  <PencilIcon width={13} height={13} />
                </button>
              )}

              {onMoveThread && folders.length > 0 && (
                <button
                  type="button"
                  aria-label={`Move ${thread.title} to folder`}
                  onClick={() => {
                    setMovingThreadId((prev) =>
                      prev === thread.id ? null : thread.id
                    );
                    setConfirmDeleteThreadId(null);
                  }}
                  style={{
                    border: 0,
                    background: "transparent",
                    color: "inherit",
                    cursor: "pointer",
                    padding: "0.125rem",
                    opacity: 0.65,
                  }}
                >
                  <FolderIcon width={13} height={13} />
                </button>
              )}

              {onDeleteThread && (
                <button
                  type="button"
                  aria-label={`Delete thread ${thread.title}`}
                  onClick={() => {
                    setConfirmDeleteThreadId(thread.id);
                    setMovingThreadId(null);
                  }}
                  style={{
                    border: 0,
                    background: "transparent",
                    color: "inherit",
                    cursor: "pointer",
                    padding: "0.125rem",
                    opacity: 0.65,
                  }}
                >
                  <TrashIcon width={13} height={13} />
                </button>
              )}
            </div>
          )}
        </div>

        {isMoving && onMoveThread && (
          <div
            data-kitze-ai-move-thread=""
            style={{
              display: "flex",
              alignItems: "center",
              gap: "0.375rem",
              fontSize: "0.75rem",
              paddingTop: "0.25rem",
            }}
          >
            <select
              aria-label={`Select folder for ${thread.title}`}
              value={thread.folderId ?? ""}
              onChange={(event) => {
                const nextFolderId = event.target.value || null;
                onMoveThread(thread.id, nextFolderId);
                setMovingThreadId(null);
              }}
              style={{ flex: 1, fontSize: "0.75rem" }}
            >
              <option value="">Unfiled (no folder)</option>
              {folders.map((folder) => (
                <option key={folder.id} value={folder.id}>
                  {folder.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setMovingThreadId(null)}
              style={{ fontSize: "0.75rem" }}
            >
              Close
            </button>
          </div>
        )}

        {isConfirmingDelete && onDeleteThread && (
          <div
            role="alert"
            data-kitze-ai-delete-confirm=""
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "0.5rem",
              fontSize: "0.75rem",
              paddingTop: "0.25rem",
            }}
          >
            <span>Delete chat?</span>
            <div style={{ display: "inline-flex", gap: "0.25rem" }}>
              <button
                type="button"
                aria-label={`Confirm delete thread ${thread.title}`}
                onClick={() => {
                  onDeleteThread(thread.id);
                  setConfirmDeleteThreadId(null);
                }}
              >
                Confirm
              </button>
              <button
                type="button"
                onClick={() => setConfirmDeleteThreadId(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <aside
      aria-label="Chat sidebar"
      data-kitze-ai-sidebar=""
      className={cn(className, classNames?.root)}
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        width: "100%",
        overflow: "hidden",
        ...style,
      }}
    >
      {/* Top actions: New Chat + New Folder */}
      <div
        data-kitze-ai-sidebar-header=""
        className={classNames?.header}
        style={{
          display: "flex",
          flexDirection: "column",
          gap: "0.5rem",
          padding: "0.75rem",
          borderBottom: "1px solid currentColor",
        }}
      >
        {headerSlot}
        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
          <button
            type="button"
            data-kitze-ai-new-chat=""
            className={classNames?.newChatButton}
            onClick={() => onCreateThread(null)}
            style={{
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              gap: "0.375rem",
              flex: 1,
              padding: "0.45rem 0.75rem",
              borderRadius: "0.5rem",
              cursor: "pointer",
            }}
          >
            <PlusIcon width={14} height={14} />
            <span>{newChatLabel}</span>
          </button>

          {onCreateFolder && (
            <button
              type="button"
              aria-label="New folder"
              data-kitze-ai-new-folder=""
              onClick={() => setCreatingFolder((prev) => !prev)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                padding: "0.45rem",
                borderRadius: "0.5rem",
                cursor: "pointer",
              }}
            >
              <FolderPlusIcon width={15} height={15} />
            </button>
          )}
        </div>

        {creatingFolder && onCreateFolder && (
          <form
            onSubmit={handleCreateFolderSubmit}
            data-kitze-ai-create-folder-form=""
            style={{ display: "flex", gap: "0.375rem" }}
          >
            <input
              type="text"
              autoFocus
              aria-label="Folder name"
              placeholder="Folder name..."
              value={newFolderName}
              onChange={(event) => setNewFolderName(event.target.value)}
              style={{ flex: 1, minWidth: 0, fontSize: "0.8rem" }}
            />
            <button type="submit" disabled={!newFolderName.trim()}>
              Add
            </button>
            <button
              type="button"
              onClick={() => {
                setCreatingFolder(false);
                setNewFolderName("");
              }}
            >
              Cancel
            </button>
          </form>
        )}

        {searchable && (
          <input
            type="search"
            aria-label="Search threads"
            placeholder="Search chats..."
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            className={classNames?.searchInput}
            style={{ width: "100%", fontSize: "0.8rem", padding: "0.35rem 0.5rem" }}
          />
        )}
      </div>

      {/* Scrollable sidebar body */}
      <div
        data-kitze-ai-sidebar-body=""
        className={classNames?.scrollArea}
        style={{
          flex: 1,
          overflowY: "auto",
          padding: "0.75rem",
          display: "flex",
          flexDirection: "column",
          gap: "1rem",
        }}
      >
        {isLoading ? (
          <div style={{ fontSize: "0.8rem", opacity: 0.7 }}>
            Loading threads...
          </div>
        ) : (
          <>
            {/* Pinned threads */}
            {grouped.pinned.length > 0 && (
              <section
                data-kitze-ai-section="pinned"
                className={classNames?.section}
              >
                <div
                  className={classNames?.sectionTitle}
                  style={{
                    fontSize: "0.7rem",
                    fontWeight: 600,
                    textTransform: "uppercase",
                    letterSpacing: "0.06em",
                    opacity: 0.7,
                    marginBottom: "0.375rem",
                  }}
                >
                  Pinned
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: "0.125rem" }}>
                  {grouped.pinned.map(renderThreadRow)}
                </div>
              </section>
            )}

            {/* Folders */}
            {folders.length > 0 && (
              <section
                data-kitze-ai-section="folders"
                className={classNames?.section}
                style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}
              >
                <div
                  className={classNames?.sectionTitle}
                  style={{
                    fontSize: "0.7rem",
                    fontWeight: 600,
                    textTransform: "uppercase",
                    letterSpacing: "0.06em",
                    opacity: 0.7,
                  }}
                >
                  Folders
                </div>

                {folders.map((folder) => {
                  const folderThreads = grouped.byFolder[folder.id] ?? [];
                  const isCollapsed = Boolean(collapsedFolders[folder.id]);
                  const isRenaming = renamingFolderId === folder.id;
                  const isConfirmingDelete =
                    confirmDeleteFolderId === folder.id;

                  return (
                    <div
                      key={folder.id}
                      data-kitze-ai-folder=""
                      data-folder-id={folder.id}
                      style={{ display: "flex", flexDirection: "column", gap: "0.25rem" }}
                    >
                      <div
                        className={classNames?.folderHeader}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: "0.375rem",
                          padding: "0.25rem 0.375rem",
                          fontSize: "0.8rem",
                          fontWeight: 600,
                        }}
                      >
                        {isRenaming ? (
                          <input
                            type="text"
                            autoFocus
                            aria-label={`Rename folder ${folder.name}`}
                            value={folderRenameValue}
                            onChange={(event) =>
                              setFolderRenameValue(event.target.value)
                            }
                            onBlur={commitFolderRename}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                event.preventDefault();
                                commitFolderRename();
                              } else if (event.key === "Escape") {
                                event.preventDefault();
                                setRenamingFolderId(null);
                              }
                            }}
                            style={{ flex: 1, minWidth: 0, fontSize: "0.8rem" }}
                          />
                        ) : (
                          <button
                            type="button"
                            aria-expanded={!isCollapsed}
                            onClick={() => toggleFolderCollapsed(folder.id)}
                            onDoubleClick={() => startFolderRename(folder)}
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: "0.375rem",
                              flex: 1,
                              minWidth: 0,
                              border: 0,
                              background: "transparent",
                              color: "inherit",
                              cursor: "pointer",
                              padding: 0,
                              textAlign: "left",
                              font: "inherit",
                            }}
                          >
                            {isCollapsed ? (
                              <ChevronRightIcon width={13} height={13} />
                            ) : (
                              <ChevronDownIcon width={13} height={13} />
                            )}
                            <FolderIcon width={13} height={13} />
                            <span
                              style={{
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {folder.name}
                            </span>
                            <span style={{ opacity: 0.6, fontSize: "0.72rem" }}>
                              ({folderThreads.length})
                            </span>
                          </button>
                        )}

                        {!isRenaming && (
                          <div style={{ display: "inline-flex", gap: "0.2rem" }}>
                            {onRenameFolder && (
                              <button
                                type="button"
                                aria-label={`Rename folder ${folder.name}`}
                                onClick={() => startFolderRename(folder)}
                                style={{
                                  border: 0,
                                  background: "transparent",
                                  color: "inherit",
                                  cursor: "pointer",
                                  padding: "0.125rem",
                                  opacity: 0.65,
                                }}
                              >
                                <PencilIcon width={12} height={12} />
                              </button>
                            )}
                            {onDeleteFolder && (
                              <button
                                type="button"
                                aria-label={`Delete folder ${folder.name}`}
                                onClick={() => setConfirmDeleteFolderId(folder.id)}
                                style={{
                                  border: 0,
                                  background: "transparent",
                                  color: "inherit",
                                  cursor: "pointer",
                                  padding: "0.125rem",
                                  opacity: 0.65,
                                }}
                              >
                                <TrashIcon width={12} height={12} />
                              </button>
                            )}
                          </div>
                        )}
                      </div>

                      {isConfirmingDelete && onDeleteFolder && (
                        <div
                          role="alert"
                          data-kitze-ai-folder-delete-confirm=""
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: "0.5rem",
                            fontSize: "0.75rem",
                            padding: "0.25rem 0.5rem",
                          }}
                        >
                          <span>Delete folder?</span>
                          <div style={{ display: "inline-flex", gap: "0.25rem" }}>
                            <button
                              type="button"
                              aria-label={`Confirm delete folder ${folder.name}`}
                              onClick={() => {
                                onDeleteFolder(folder.id);
                                setConfirmDeleteFolderId(null);
                              }}
                            >
                              Confirm
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteFolderId(null)}
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      )}

                      {!isCollapsed && (
                        <div
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            gap: "0.125rem",
                            paddingLeft: "0.75rem",
                          }}
                        >
                          {folderThreads.length === 0 ? (
                            <span style={{ fontSize: "0.75rem", opacity: 0.6, padding: "0.25rem 0.5rem" }}>
                              Empty
                            </span>
                          ) : (
                            folderThreads.map(renderThreadRow)
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </section>
            )}

            {/* Unfiled / Recent Threads */}
            <section
              data-kitze-ai-section="unfiled"
              className={classNames?.section}
            >
              <div
                className={classNames?.sectionTitle}
                style={{
                  fontSize: "0.7rem",
                  fontWeight: 600,
                  textTransform: "uppercase",
                  letterSpacing: "0.06em",
                  opacity: 0.7,
                  marginBottom: "0.375rem",
                }}
              >
                {folders.length > 0 ? "Unfiled" : "Chats"}
              </div>
              {grouped.unfiled.length === 0 && grouped.visible.length === 0 ? (
                <p style={{ margin: 0, fontSize: "0.8rem", opacity: 0.65 }}>
                  {emptyLabel}
                </p>
              ) : grouped.unfiled.length === 0 ? (
                <p style={{ margin: 0, fontSize: "0.78rem", opacity: 0.6 }}>
                  No unfiled chats.
                </p>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: "0.125rem" }}>
                  {grouped.unfiled.map(renderThreadRow)}
                </div>
              )}
            </section>
          </>
        )}
      </div>

      {footerSlot && (
        <div
          data-kitze-ai-sidebar-footer=""
          className={classNames?.footer}
          style={{
            padding: "0.75rem",
            borderTop: "1px solid currentColor",
          }}
        >
          {footerSlot}
        </div>
      )}
    </aside>
  );
}
