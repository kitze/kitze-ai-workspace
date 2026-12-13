import { useCallback, useEffect, useRef } from "react";

const DEFAULT_FOLLOW_THRESHOLD_PX = 180;

export interface UseConversationAutoScrollOptions {
  /** Distance from the bottom in pixels that counts as following the stream. */
  thresholdPx?: number;
  /** Disable auto-scroll if managed externally. */
  enabled?: boolean;
}

/**
 * Keeps a scrollable message list pinned to the bottom while the user is
 * following the stream, and automatically disengages when they scroll up.
 */
export function useConversationAutoScroll(
  options: UseConversationAutoScrollOptions = {}
) {
  const { thresholdPx = DEFAULT_FOLLOW_THRESHOLD_PX, enabled = true } = options;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const isFollowingRef = useRef(true);

  const scrollToBottom = useCallback(() => {
    const container = containerRef.current;
    if (!container || !enabled || !isFollowingRef.current) {
      return;
    }
    container.scrollTop = container.scrollHeight;
  }, [enabled]);

  const handleScroll = useCallback(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }
    const distanceFromBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight;
    isFollowingRef.current = distanceFromBottom <= Math.max(0, thresholdPx);
  }, [thresholdPx]);

  useEffect(() => {
    scrollToBottom();
  });

  useEffect(() => {
    const content = contentRef.current;
    if (!content || !enabled || typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(scrollToBottom);
    observer.observe(content);
    return () => {
      observer.disconnect();
    };
  }, [enabled, scrollToBottom]);

  return {
    containerRef,
    contentRef,
    handleScroll,
    scrollToBottom,
  };
}
