import { useState, type CSSProperties, type ReactNode } from "react";
import type { ReasoningEffortOption } from "../core/types";
import {
  ChatComposer,
  type ChatComposerClassNames,
} from "./ChatComposer";
import {
  ChatMessageList,
  type ChatMessageListClassNames,
  type ChatMessageListProps,
} from "./ChatMessageList";
import {
  ChatSidebar,
  type ChatSidebarClassNames,
} from "./ChatSidebar";
import type { StarterPrompt } from "./StarterPromptGrid";
import { AlertTriangleIcon, PanelLeftIcon, RefreshIcon, XIcon } from "./icons";
import {
  useAiWorkspace,
  type UseAiWorkspaceOptions,
  type UseAiWorkspaceReturn,
} from "./use-ai-workspace";
import { cn } from "./utils";

export interface AiWorkspaceClassNames {
  root?: string;
  sidebarContainer?: string;
  main?: string;
  header?: string;
  banner?: string;
  errorBanner?: string;
  sidebar?: ChatSidebarClassNames;
  messageList?: ChatMessageListClassNames;
  composer?: ChatComposerClassNames;
}

export interface AiWorkspaceSharedProps {
  /** Starter prompts displayed when a thread has no messages. */
  starterPrompts?: readonly StarterPrompt[];
  starterHeading?: ReactNode;
  starterSubheading?: ReactNode;
  emptyState?: ReactNode;

  /** Controlled sidebar visibility. */
  sidebarOpen?: boolean;
  /** Default sidebar visibility when uncontrolled. Defaults to `true`. */
  defaultSidebarOpen?: boolean;
  onSidebarOpenChange?: (open: boolean) => void;
  /** Hide the sidebar completely (single-thread workspace mode). */
  hideSidebar?: boolean;
  /** Enable thread search box in the sidebar. */
  searchableSidebar?: boolean;

  /** Optional remaining credits display and low-credit warning banner. */
  creditsRemaining?: number | null;
  lowCreditThreshold?: number;
  creditBannerMessage?: ReactNode;
  /** Custom warning or announcement banner rendered above the message stream. */
  banner?: ReactNode;
  /** Custom action buttons rendered on the right side of the workspace header. */
  headerActions?: ReactNode;
  sidebarHeaderSlot?: ReactNode;
  sidebarFooterSlot?: ReactNode;

  /** Composer behavior & customization. */
  composerPlaceholder?: string;
  submitOn?: "enter" | "mod-enter";
  effortOptions?: readonly ReasoningEffortOption[];
  showEffortPicker?: boolean;
  composerDisabled?: boolean;
  composerToolbarStart?: ReactNode;
  composerToolbarEnd?: ReactNode;
  composerFooter?: ReactNode;

  /** Custom message renderers (e.g. `@kitze/markdown-rich` or `@kitze/ai-kit`). */
  renderMessage?: ChatMessageListProps["renderMessage"];
  renderMessageContent?: ChatMessageListProps["renderMessageContent"];
  renderMessageParts?: ChatMessageListProps["renderMessageParts"];
  onCopyMessage?: ChatMessageListProps["onCopyMessage"];

  className?: string;
  classNames?: AiWorkspaceClassNames;
  style?: CSSProperties;
}

export interface AiWorkspaceProps
  extends AiWorkspaceSharedProps,
    UseAiWorkspaceOptions {
  /** Optional pre-created workspace controller from `useAiWorkspace()`. */
  workspace?: UseAiWorkspaceReturn;
}

interface AiWorkspaceShellProps extends AiWorkspaceSharedProps {
  workspace: UseAiWorkspaceReturn;
}

function AiWorkspaceShell({
  workspace,
  starterPrompts = [],
  starterHeading,
  starterSubheading,
  emptyState,
  sidebarOpen: controlledSidebarOpen,
  defaultSidebarOpen = true,
  onSidebarOpenChange,
  hideSidebar = false,
  searchableSidebar = false,
  creditsRemaining,
  lowCreditThreshold = 0,
  creditBannerMessage,
  banner,
  headerActions,
  sidebarHeaderSlot,
  sidebarFooterSlot,
  composerPlaceholder,
  submitOn = "enter",
  effortOptions,
  showEffortPicker = true,
  composerDisabled = false,
  composerToolbarStart,
  composerToolbarEnd,
  composerFooter,
  renderMessage,
  renderMessageContent,
  renderMessageParts,
  onCopyMessage,
  className,
  classNames,
  style,
}: AiWorkspaceShellProps) {
  const [uncontrolledSidebarOpen, setUncontrolledSidebarOpen] =
    useState(defaultSidebarOpen);

  const isSidebarOpen =
    controlledSidebarOpen !== undefined
      ? controlledSidebarOpen
      : uncontrolledSidebarOpen;

  const setSidebarOpen = (next: boolean) => {
    if (controlledSidebarOpen === undefined) {
      setUncontrolledSidebarOpen(next);
    }
    onSidebarOpenChange?.(next);
  };

  const showCreditWarning =
    typeof creditsRemaining === "number" &&
    creditsRemaining <= lowCreditThreshold;

  const activeProvider = workspace.providers.find(
    (p) => p.id === workspace.selectedProviderId
  );
  const showProviderWarning = activeProvider?.configured === false;

  const computedPlaceholder =
    composerPlaceholder ??
    `Message ${workspace.activeModel?.name ?? "AI Assistant"}...`;

  return (
    <div
      data-kitze-ai-workspace=""
      data-sidebar-open={isSidebarOpen && !hideSidebar ? "true" : "false"}
      className={cn(className, classNames?.root)}
      style={{
        display: "flex",
        height: "100%",
        width: "100%",
        minHeight: 0,
        overflow: "hidden",
        ...style,
      }}
    >
      {/* Collapsible Sidebar */}
      {!hideSidebar && isSidebarOpen && (
        <div
          data-kitze-ai-sidebar-container=""
          className={classNames?.sidebarContainer}
          style={{
            width: "17rem",
            flexShrink: 0,
            borderRight: "1px solid currentColor",
            minHeight: 0,
          }}
        >
          <ChatSidebar
            folders={workspace.folders}
            threads={workspace.threads}
            activeThreadId={workspace.activeThreadId}
            searchable={searchableSidebar}
            headerSlot={sidebarHeaderSlot}
            footerSlot={sidebarFooterSlot}
            classNames={classNames?.sidebar}
            onSelectThread={(id) => {
              void workspace.selectThread(id);
            }}
            onCreateThread={(folderId) => {
              void workspace.createThread({ folderId: folderId ?? null });
            }}
            onRenameThread={(id, title) => {
              void workspace.renameThread(id, title);
            }}
            onDeleteThread={(id) => {
              void workspace.deleteThread(id);
            }}
            onMoveThread={(id, folderId) => {
              void workspace.moveThread(id, folderId);
            }}
            onTogglePinThread={(id) => {
              void workspace.togglePinThread(id);
            }}
            onCreateFolder={(name) => {
              void workspace.createFolder(name);
            }}
            onRenameFolder={(id, name) => {
              void workspace.renameFolder(id, name);
            }}
            onDeleteFolder={(id) => {
              void workspace.deleteFolder(id);
            }}
          />
        </div>
      )}

      {/* Main Column */}
      <main
        data-kitze-ai-main=""
        className={classNames?.main}
        style={{
          display: "flex",
          flexDirection: "column",
          flex: "1 1 0%",
          minWidth: 0,
          minHeight: 0,
          overflow: "hidden",
        }}
      >
        {/* Header Bar */}
        <header
          data-kitze-ai-header=""
          className={classNames?.header}
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "0.75rem",
            padding: "0.625rem 1rem",
            borderBottom: "1px solid currentColor",
            flexShrink: 0,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "0.625rem",
              minWidth: 0,
            }}
          >
            {!hideSidebar && (
              <button
                type="button"
                aria-label="Toggle sidebar"
                aria-expanded={isSidebarOpen}
                data-kitze-ai-sidebar-toggle=""
                onClick={() => setSidebarOpen(!isSidebarOpen)}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  padding: "0.35rem",
                  borderRadius: "0.375rem",
                  background: "transparent",
                  color: "inherit",
                  cursor: "pointer",
                }}
              >
                <PanelLeftIcon width={16} height={16} />
              </button>
            )}
            <div style={{ minWidth: 0 }}>
              <h1
                data-kitze-ai-thread-title=""
                style={{
                  margin: 0,
                  fontSize: "0.95rem",
                  fontWeight: 600,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {workspace.activeThread?.title ?? "New Conversation"}
              </h1>
              {workspace.activeModel && (
                <div
                  data-kitze-ai-model-summary=""
                  style={{ fontSize: "0.75rem", opacity: 0.7 }}
                >
                  {workspace.activeModel.name} ({workspace.activeModel.provider})
                </div>
              )}
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
            {typeof creditsRemaining === "number" && (
              <span
                data-kitze-ai-credits-badge=""
                style={{ fontSize: "0.78rem", fontWeight: 500 }}
              >
                {creditsRemaining.toLocaleString()} credits
              </span>
            )}
            {headerActions}
          </div>
        </header>

        {/* Custom / Credit / Provider Warning Banner */}
        {(banner || showCreditWarning || showProviderWarning) && (
          <div
            role="status"
            data-kitze-ai-warning-banner=""
            className={classNames?.banner}
            style={{
              display: "flex",
              alignItems: "center",
              gap: "0.5rem",
              padding: "0.5rem 1rem",
              borderBottom: "1px solid currentColor",
              fontSize: "0.82rem",
              flexShrink: 0,
            }}
          >
            <AlertTriangleIcon width={15} height={15} style={{ flexShrink: 0 }} />
            <div style={{ flex: 1 }}>
              {banner ??
                (showCreditWarning
                  ? (creditBannerMessage ??
                    "You are out of AI credits. Top up your balance to continue chatting.")
                  : `Provider "${activeProvider?.name ?? workspace.selectedProviderId}" is not configured yet.`)}
            </div>
          </div>
        )}

        {/* Error Banner */}
        {workspace.error && (
          <div
            role="alert"
            data-kitze-ai-error-banner=""
            className={classNames?.errorBanner}
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "0.75rem",
              padding: "0.5rem 1rem",
              borderBottom: "1px solid currentColor",
              fontSize: "0.82rem",
              flexShrink: 0,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
              <AlertTriangleIcon width={15} height={15} style={{ flexShrink: 0 }} />
              <span>{workspace.error}</span>
            </div>

            <div style={{ display: "inline-flex", alignItems: "center", gap: "0.375rem" }}>
              {workspace.errorSource === "stream" &&
                workspace.messages.some((m) => m.role === "user") &&
                !workspace.isStreaming && (
                  <button
                    type="button"
                    onClick={() => {
                      void workspace.regenerate();
                    }}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "0.25rem",
                      fontSize: "0.75rem",
                      cursor: "pointer",
                    }}
                  >
                    <RefreshIcon width={12} height={12} />
                    <span>Retry</span>
                  </button>
                )}
              <button
                type="button"
                aria-label="Dismiss error"
                onClick={workspace.clearError}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  background: "transparent",
                  border: 0,
                  color: "inherit",
                  cursor: "pointer",
                  padding: "0.125rem",
                }}
              >
                <XIcon width={14} height={14} />
              </button>
            </div>
          </div>
        )}

        {/* Scrollable Message Stream + Starter Prompts */}
        <ChatMessageList
          messages={workspace.messages}
          isStreaming={workspace.isStreaming}
          isLoading={workspace.isLoadingMessages}
          approvingId={workspace.approvingId}
          pendingApprovalIds={workspace.pendingApprovalIds}
          starterPrompts={starterPrompts}
          starterHeading={starterHeading}
          starterSubheading={starterSubheading}
          emptyState={emptyState}
          onSelectStarterPrompt={(prompt) => {
            void workspace.sendMessage(prompt);
          }}
          onToolApproval={(decision) => {
            void workspace.approveToolCall(decision);
          }}
          onRegenerate={() => {
            void workspace.regenerate();
          }}
          onCopyMessage={onCopyMessage}
          renderMessage={renderMessage}
          renderMessageContent={renderMessageContent}
          renderMessageParts={renderMessageParts}
          classNames={classNames?.messageList}
        />

        {/* Composer */}
        <ChatComposer
          value={workspace.draft}
          onChange={workspace.setDraft}
          onSubmit={() => {
            void workspace.sendMessage();
          }}
          onStop={workspace.stop}
          isStreaming={workspace.isStreaming}
          disabled={
            composerDisabled ||
            showCreditWarning ||
            showProviderWarning ||
            workspace.isLoadingMessages
          }
          controlsDisabled={composerDisabled}
          placeholder={computedPlaceholder}
          submitOn={submitOn}
          providers={workspace.providers}
          selectedProviderId={workspace.selectedProviderId}
          onProviderChange={workspace.setProvider}
          models={workspace.models}
          selectedModelId={workspace.selectedModelId}
          onModelChange={workspace.setModel}
          effort={workspace.effort}
          effortOptions={effortOptions}
          onEffortChange={workspace.setEffort}
          showEffortPicker={showEffortPicker}
          toolbarStart={composerToolbarStart}
          toolbarEnd={composerToolbarEnd}
          footer={composerFooter}
          classNames={classNames?.composer}
        />
      </main>
    </div>
  );
}

function UncontrolledAiWorkspace({
  transport,
  adapter,
  initialFolders,
  initialThreads,
  initialActiveThreadId,
  initialMessages,
  initialMessagesByThread,
  models,
  providers,
  defaultProviderId,
  defaultModelId,
  defaultEffort,
  onFinish,
  onError,
  onActiveThreadChange,
  ...shellProps
}: Omit<AiWorkspaceProps, "workspace">) {
  const workspace = useAiWorkspace({
    transport,
    adapter,
    initialFolders,
    initialThreads,
    initialActiveThreadId,
    initialMessages,
    initialMessagesByThread,
    models,
    providers,
    defaultProviderId,
    defaultModelId,
    defaultEffort,
    onFinish,
    onError,
    onActiveThreadChange,
  });

  return <AiWorkspaceShell {...shellProps} workspace={workspace} />;
}

/**
 * Full responsive multi-thread AI chat workspace shell combining collapsible
 * folder/thread sidebar, header, error/credit banners, scrollable message list,
 * starter prompt grid, stop/regenerate controls, and composer toolbar.
 */
export function AiWorkspace({ workspace, ...rest }: AiWorkspaceProps) {
  if (workspace) {
    return <AiWorkspaceShell {...rest} workspace={workspace} />;
  }
  return <UncontrolledAiWorkspace {...rest} />;
}
