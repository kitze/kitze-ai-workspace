import {
  useEffect,
  useMemo,
  useRef,
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { groupModelsByProvider } from "../core/helpers";
import {
  DEFAULT_REASONING_EFFORT_OPTIONS,
  type AiModelOption,
  type AiProviderOption,
  type ReasoningEffort,
  type ReasoningEffortOption,
} from "../core/types";
import { ArrowUpIcon, SquareIcon } from "./icons";
import { cn } from "./utils";

export interface ChatComposerClassNames {
  root?: string;
  form?: string;
  surface?: string;
  textarea?: string;
  toolbar?: string;
  controls?: string;
  select?: string;
  submitButton?: string;
  stopButton?: string;
  footer?: string;
}

export interface ChatComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (value: string) => void;
  onStop?: () => void;
  isStreaming?: boolean;
  disabled?: boolean;
  /** Disable provider/model/effort selectors independently of prompt submission. Defaults to `disabled`. */
  controlsDisabled?: boolean;
  placeholder?: string;
  /** `"enter"` submits on Enter (or Cmd/Ctrl+Enter); `"mod-enter"` submits only on Cmd/Ctrl+Enter. */
  submitOn?: "enter" | "mod-enter";
  /** Maximum auto-grow height in pixels. Defaults to 200. */
  maxTextareaHeight?: number;
  providers?: readonly AiProviderOption[];
  selectedProviderId?: string;
  onProviderChange?: (providerId: string) => void;
  models?: readonly AiModelOption[];
  selectedModelId?: string;
  onModelChange?: (modelId: string) => void;
  effort?: ReasoningEffort;
  effortOptions?: readonly ReasoningEffortOption[];
  onEffortChange?: (effort: ReasoningEffort) => void;
  showEffortPicker?: boolean;
  toolbarStart?: ReactNode;
  toolbarEnd?: ReactNode;
  footer?: ReactNode;
  ariaLabel?: string;
  className?: string;
  classNames?: ChatComposerClassNames;
  style?: CSSProperties;
}

export function ChatComposer({
  value,
  onChange,
  onSubmit,
  onStop,
  isStreaming = false,
  disabled = false,
  controlsDisabled,
  placeholder = "Message AI assistant...",
  submitOn = "enter",
  maxTextareaHeight = 200,
  providers = [],
  selectedProviderId,
  onProviderChange,
  models = [],
  selectedModelId,
  onModelChange,
  effort = "medium",
  effortOptions = DEFAULT_REASONING_EFFORT_OPTIONS,
  onEffortChange,
  showEffortPicker = true,
  toolbarStart,
  toolbarEnd,
  footer,
  ariaLabel = "Message input",
  className,
  classNames,
  style,
}: ChatComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Auto-grow textarea height as content changes.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) {
      return;
    }
    el.style.height = "auto";
    const nextHeight = Math.min(el.scrollHeight, maxTextareaHeight);
    if (nextHeight > 0) {
      el.style.height = `${nextHeight}px`;
    }
  }, [value, maxTextareaHeight]);

  const filteredModels = useMemo(() => {
    if (providers.length > 1 && selectedProviderId) {
      const subset = models.filter(
        (model) => model.provider === selectedProviderId
      );
      if (subset.length > 0) {
        return subset;
      }
    }
    return models;
  }, [models, providers.length, selectedProviderId]);

  const modelGroups = useMemo(
    () => groupModelsByProvider(filteredModels, providers),
    [filteredModels, providers]
  );

  const activeModel = useMemo(
    () => models.find((m) => m.id === selectedModelId) ?? null,
    [models, selectedModelId]
  );

  const canShowEffort =
    showEffortPicker &&
    Boolean(onEffortChange) &&
    effortOptions.length > 0 &&
    activeModel?.supportsReasoning !== false;

  const selectorsDisabled = (controlsDisabled ?? disabled) || isStreaming;
  const canSubmit = !disabled && !isStreaming && value.trim().length > 0;

  const triggerSubmit = () => {
    if (!canSubmit) {
      return;
    }
    onSubmit(value);
  };

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    triggerSubmit();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) {
      return;
    }

    const isModEnter =
      event.key === "Enter" && (event.metaKey || event.ctrlKey);
    const isPlainEnter =
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.altKey &&
      !event.metaKey &&
      !event.ctrlKey;

    if (isModEnter || (submitOn === "enter" && isPlainEnter)) {
      event.preventDefault();
      triggerSubmit();
    }
  };

  return (
    <div
      data-kitze-ai-composer=""
      className={cn(className, classNames?.root)}
      style={{
        flexShrink: 0,
        padding: "0.75rem 1rem 1rem",
        borderTop: "1px solid currentColor",
        ...style,
      }}
    >
      <form
        onSubmit={handleFormSubmit}
        className={classNames?.form}
        style={{ maxWidth: "48rem", margin: "0 auto" }}
      >
        <div
          data-kitze-ai-composer-surface=""
          className={classNames?.surface}
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "0.5rem",
            padding: "0.625rem 0.75rem",
            border: "1px solid currentColor",
            borderRadius: "1rem",
          }}
        >
          <textarea
            ref={textareaRef}
            rows={1}
            name="prompt"
            aria-label={ariaLabel}
            value={value}
            disabled={disabled}
            placeholder={placeholder}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={handleKeyDown}
            data-kitze-ai-composer-input=""
            className={classNames?.textarea}
            style={{
              width: "100%",
              resize: "none",
              overflowY: "auto",
              maxHeight: `${maxTextareaHeight}px`,
              border: 0,
              outline: "none",
              background: "transparent",
              color: "inherit",
              font: "inherit",
              lineHeight: 1.5,
            }}
          />

          <div
            data-kitze-ai-composer-toolbar=""
            className={classNames?.toolbar}
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "0.5rem",
            }}
          >
            <div
              data-kitze-ai-composer-controls=""
              className={classNames?.controls}
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                gap: "0.5rem",
              }}
            >
              {toolbarStart}

              {providers.length > 1 && onProviderChange && (
                <select
                  aria-label="Provider"
                  data-kitze-ai-provider-select=""
                  className={classNames?.select}
                  value={selectedProviderId ?? providers[0]?.id ?? ""}
                  disabled={selectorsDisabled}
                  onChange={(event) => onProviderChange(event.target.value)}
                  style={{ fontSize: "0.8rem", padding: "0.25rem 0.5rem" }}
                >
                  {providers.map((provider) => (
                    <option key={provider.id} value={provider.id}>
                      {provider.name}
                    </option>
                  ))}
                </select>
              )}

              {filteredModels.length > 0 && onModelChange && (
                <select
                  aria-label="Model"
                  data-kitze-ai-model-select=""
                  className={classNames?.select}
                  value={selectedModelId ?? filteredModels[0]?.id ?? ""}
                  disabled={selectorsDisabled}
                  onChange={(event) => onModelChange(event.target.value)}
                  style={{ fontSize: "0.8rem", padding: "0.25rem 0.5rem" }}
                >
                  {modelGroups.length > 1
                    ? modelGroups.map((group) => (
                        <optgroup key={group.label} label={group.label}>
                          {group.models.map((model) => (
                            <option key={model.id} value={model.id}>
                              {model.name}
                            </option>
                          ))}
                        </optgroup>
                      ))
                    : filteredModels.map((model) => (
                        <option key={model.id} value={model.id}>
                          {model.name}
                        </option>
                      ))}
                </select>
              )}

              {canShowEffort && onEffortChange && (
                <select
                  aria-label="Reasoning effort"
                  data-kitze-ai-effort-select=""
                  className={classNames?.select}
                  value={effort}
                  disabled={selectorsDisabled}
                  onChange={(event) =>
                    onEffortChange(event.target.value as ReasoningEffort)
                  }
                  style={{ fontSize: "0.8rem", padding: "0.25rem 0.5rem" }}
                >
                  {effortOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "0.5rem",
                marginLeft: "auto",
              }}
            >
              {toolbarEnd}

              {isStreaming && onStop ? (
                <button
                  type="button"
                  aria-label="Stop generating"
                  data-kitze-ai-stop-button=""
                  className={classNames?.stopButton}
                  onClick={onStop}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: "0.375rem",
                    padding: "0.375rem 0.625rem",
                    borderRadius: "0.5rem",
                    cursor: "pointer",
                  }}
                >
                  <SquareIcon width={14} height={14} />
                  <span>Stop</span>
                </button>
              ) : (
                <button
                  type="submit"
                  aria-label="Send message"
                  data-kitze-ai-send-button=""
                  className={classNames?.submitButton}
                  disabled={!canSubmit}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: "0.375rem",
                    padding: "0.375rem 0.625rem",
                    borderRadius: "0.5rem",
                    cursor: canSubmit ? "pointer" : "not-allowed",
                    opacity: canSubmit ? 1 : 0.5,
                  }}
                >
                  <ArrowUpIcon width={14} height={14} />
                  <span>Send</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {footer && (
          <div
            data-kitze-ai-composer-footer=""
            className={classNames?.footer}
            style={{ marginTop: "0.375rem", fontSize: "0.75rem", opacity: 0.72 }}
          >
            {footer}
          </div>
        )}
      </form>
    </div>
  );
}
