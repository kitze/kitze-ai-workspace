# @kitze/ai-workspace

Framework-agnostic, zero-dependency React 19 multi-thread AI chat workspace shell: folders, thread sidebar CRUD, auto-growing composer toolbar with provider/model/reasoning-effort pickers, starter prompt grid, streaming SSE transport, and pluggable message renderers.

## Features

- **Zero runtime dependencies:** Pure React 19 + TypeScript with native Fetch / `ReadableStream` SSE parsing and zero lock-in to Next.js, Inertia, TanStack, tRPC, Radix, or Tailwind.
- **Complete multi-thread shell (`<AiWorkspace />`):** Collapsible sidebar, header bar with thread title and optional credits badge, warning/credit and dismissible error banners, scrollable auto-following message list, starter prompts, stop and regenerate controls, and composer.
- **Folders and thread sidebar (`<ChatSidebar />`):** Folder creation, inline folder and thread rename, pinning, move-to-folder, two-step delete confirmations, and optional thread search.
- **Flexible composer (`<ChatComposer />`):** Auto-growing textarea, `Enter` or `Cmd/Ctrl+Enter` submit modes, provider picker, grouped model picker, reasoning effort picker (`low | medium | high`), and stop streaming button.
- **Pluggable message rendering (`<ChatMessageList />`):** Pass `renderMessageContent` (for `@kitze/markdown-rich` or your Markdown renderer) and `renderMessageParts` (for `@kitze/ai-kit` tool/source parts), or use the built-in reasoning, tool call, and approval cards.
- **Built-in SSE transport (`createSseStreamTransport`):** Works out of the box with Laravel Go, Rust, and PHP SSE chat endpoints, OpenAI-compatible SSE streams, and Vercel AI SDK streams, or supply any custom async generator `StreamTransport`.
- **Headless hook (`useAiWorkspace`):** Full state and streaming control for custom UIs, usable in memory or backed by any async `WorkspacePersistenceAdapter`.

## Install

```bash
pnpm add @kitze/ai-workspace
```

Peer dependencies: `react >= 19`, `react-dom >= 19`.

## Quick Start

```tsx
import {
  AiWorkspace,
  createSseStreamTransport,
  type AiModelOption,
} from "@kitze/ai-workspace";

const models: AiModelOption[] = [
  {
    id: "gpt-5",
    name: "GPT-5",
    provider: "openai",
    supportsReasoning: true,
    defaultForProvider: true,
  },
  {
    id: "claude-sonnet-4",
    name: "Claude Sonnet 4",
    provider: "anthropic",
    supportsReasoning: true,
  },
];

const transport = createSseStreamTransport("/api/chat");

export function ChatPage() {
  return (
    <div style={{ height: "100dvh" }}>
      <AiWorkspace
        transport={transport}
        models={models}
        starterPrompts={[
          { title: "Review API design", prompt: "Review this REST endpoint schema." },
          { title: "Write tests", prompt: "Generate Vitest unit tests for my parser." },
        ]}
      />
    </div>
  );
}
```

## Multi-Framework Examples

### Next.js (App Router)

```tsx
"use client";

import { AiWorkspace, createSseStreamTransport } from "@kitze/ai-workspace";
import { MarkdownRich } from "@kitze/markdown-rich";

const transport = createSseStreamTransport("/api/chat");

export function NextChatClient({ initialThreads, initialFolders }) {
  return (
    <AiWorkspace
      transport={transport}
      initialThreads={initialThreads}
      initialFolders={initialFolders}
      renderMessageContent={(message) =>
        message.role === "assistant" ? (
          <MarkdownRich content={message.content} />
        ) : (
          <p>{message.content}</p>
        )
      }
    />
  );
}
```

### TanStack Router / Start

```tsx
import { createFileRoute } from "@tanstack/react-router";
import {
  AiWorkspace,
  createSseStreamTransport,
  useAiWorkspace,
} from "@kitze/ai-workspace";

export const Route = createFileRoute("/chat")({
  component: ChatRoute,
});

function ChatRoute() {
  const workspace = useAiWorkspace({
    transport: createSseStreamTransport("/api/chat"),
    adapter: {
      loadThreadMessages: async (threadId) => {
        const res = await fetch(`/api/chat/threads/${threadId}/messages`);
        return res.json();
      },
      createFolder: async (name) => {
        const res = await fetch("/api/chat/folders", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name }),
        });
        return res.json();
      },
    },
  });

  return <AiWorkspace workspace={workspace} searchableSidebar />;
}
```

### Laravel + Inertia (Go, Rust, or PHP SSE backend)

```tsx
import { router } from "@inertiajs/react";
import { AiWorkspace, createSseStreamTransport } from "@kitze/ai-workspace";

function getCsrfToken(): string {
  const match = document.cookie.match(/XSRF-TOKEN=([^;]+)/);
  return match?.[1] ? decodeURIComponent(match[1]) : "";
}

const transport = createSseStreamTransport("/api/chat", {
  headers: () => {
    const token = getCsrfToken();
    return token ? { "X-XSRF-TOKEN": token } : {};
  },
});

export default function Chat({ folders, threads, activeThread, messages, models, aiCreditsAvailable }) {
  return (
    <AiWorkspace
      transport={transport}
      models={models}
      initialFolders={folders}
      initialThreads={threads}
      initialActiveThreadId={activeThread?.id ?? null}
      initialMessages={messages}
      creditsRemaining={aiCreditsAvailable}
      onFinish={() => {
        router.reload({ only: ["threads", "aiCreditsAvailable"] });
      }}
    />
  );
}
```

### Custom Transport (Vercel AI SDK or Custom Protocol)

Pass any async generator function or `{ send }` object as `transport`:

```ts
import type { StreamTransport } from "@kitze/ai-workspace/core";

export const customTransport: StreamTransport = async function* (request) {
  const res = await fetch("/api/custom-stream", {
    method: "POST",
    body: JSON.stringify(request),
    signal: request.signal,
  });
  const text = await res.text();
  yield { type: "text-delta", delta: text };
  yield { type: "finish" };
};
```

## API Reference

### Components

| Component | Description |
| --- | --- |
| `AiWorkspace` | Full responsive multi-thread shell (collapsible sidebar, header, error/credit banners, message list, starter grid, stop/regenerate, composer). Accepts `workspace` or inline `useAiWorkspace` options. |
| `ChatSidebar` | Collapsible folder CRUD, pinned and unfiled thread sections, inline rename, move-to-folder, delete confirmation, optional search, and new chat button. |
| `ChatComposer` | Auto-growing textarea, `Enter` / `Cmd+Enter` submit, provider picker, grouped model picker, reasoning effort picker (`low \| medium \| high`), and stop button. |
| `ChatMessageList` | Auto-scrolling message stream with `StarterPromptGrid` empty state and optional `renderMessage`, `renderMessageContent`, and `renderMessageParts` render props. |
| `ChatMessageItem` | Single message row with collapsible reasoning block, tool call / approval cards, copy button, and regenerate trigger. |
| `StarterPromptGrid` | Responsive starter prompt cards rendered when a conversation is empty. |

### Hooks & Core Utilities

| Export | Entry | Description |
| --- | --- | --- |
| `useAiWorkspace` | `.` / `./react` | Headless state and streaming hook for folders, threads, messages, model/effort selection, send/stop/regenerate, and tool approvals. |
| `useConversationAutoScroll` | `.` / `./react` | ResizeObserver-backed auto-scroll hook that pauses when the user scrolls up. |
| `createSseStreamTransport` | `.` / `./core` | Fetch + `ReadableStream` SSE transport supporting Laravel Go/Rust/PHP SSE, OpenAI deltas, and Vercel AI SDK streams. |
| `parseSseEventBlock` | `.` / `./core` | Pure SSE event block parser returning typed `StreamChunk[]`. |
| `applyStreamChunkToMessage` | `.` / `./core` | Pure immutable reducer applying a `StreamChunk` onto a `ChatMessage`. |
| `groupThreadsForSidebar` | `.` / `./core` | Groups threads into `pinned`, `byFolder`, `unfiled`, and `visible` buckets with optional search filtering. |
| `groupModelsByProvider` | `.` / `./core` | Groups models by provider or custom group label. |
| `extractChatErrorMessage` | `.` / `./core` | Unwraps JSON error payloads (`{"error":"..."}` / `{"message":"..."}`) into clean text. |

## Subpath Exports

| Import Path | Contents | RSC / Node safe |
| --- | --- | --- |
| `@kitze/ai-workspace` | Everything from `./core` + `./react` | Client |
| `@kitze/ai-workspace/core` | Types, `createSseStreamTransport`, `parseSseEventBlock`, `applyStreamChunkToMessage`, `groupThreadsForSidebar`, `groupModelsByProvider`, `extractChatErrorMessage`, `deriveThreadTitle` | Yes |
| `@kitze/ai-workspace/react` | `AiWorkspace`, `ChatSidebar`, `ChatComposer`, `ChatMessageList`, `ChatMessageItem`, `StarterPromptGrid`, `useAiWorkspace`, `useConversationAutoScroll` | Client |

## Styling

Every structural element exposes `data-kitze-ai-*` attributes plus `className` and granular `classNames` slots, making it easy to style with Tailwind CSS, CSS Modules, or plain stylesheets without overriding component internals.

## License

MIT. See [LICENSE](LICENSE).
