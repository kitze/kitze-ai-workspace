import type { CSSProperties, ReactNode } from "react";
import type { StarterPromptItem } from "../core/types";
import { SparklesIcon } from "./icons";
import { cn } from "./utils";

export interface StarterPrompt extends StarterPromptItem {
  icon?: ReactNode;
}

export interface StarterPromptGridClassNames {
  root?: string;
  header?: string;
  title?: string;
  subtitle?: string;
  grid?: string;
  card?: string;
  cardTitle?: string;
  cardDescription?: string;
}

export interface StarterPromptGridProps {
  prompts: readonly StarterPrompt[];
  onSelectPrompt: (prompt: string, item: StarterPrompt) => void;
  heading?: ReactNode;
  subheading?: ReactNode;
  disabled?: boolean;
  className?: string;
  classNames?: StarterPromptGridClassNames;
  style?: CSSProperties;
}

export function StarterPromptGrid({
  prompts,
  onSelectPrompt,
  heading = "How can I help today?",
  subheading = "Ask anything, or pick a starter below.",
  disabled = false,
  className,
  classNames,
  style,
}: StarterPromptGridProps) {
  return (
    <section
      data-kitze-ai-starter-grid=""
      className={cn(className, classNames?.root)}
      style={{
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        width: "100%",
        maxWidth: "48rem",
        margin: "0 auto",
        padding: "2rem 1rem",
        ...style,
      }}
    >
      {(heading || subheading) && (
        <div
          data-kitze-ai-starter-header=""
          className={classNames?.header}
          style={{ marginBottom: "1.5rem" }}
        >
          {heading && (
            <h2
              data-kitze-ai-starter-heading=""
              className={classNames?.title}
              style={{ margin: 0, fontSize: "1.5rem", fontWeight: 600 }}
            >
              {heading}
            </h2>
          )}
          {subheading && (
            <p
              data-kitze-ai-starter-subheading=""
              className={classNames?.subtitle}
              style={{ margin: "0.375rem 0 0", opacity: 0.72, fontSize: "0.925rem" }}
            >
              {subheading}
            </p>
          )}
        </div>
      )}

      <div
        data-kitze-ai-starter-cards=""
        className={classNames?.grid}
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(14rem, 1fr))",
          gap: "0.75rem",
        }}
      >
        {prompts.map((item, index) => (
          <button
            key={item.id ?? `${item.title}-${index}`}
            type="button"
            disabled={disabled}
            data-kitze-ai-starter-card=""
            className={classNames?.card}
            onClick={() => onSelectPrompt(item.prompt, item)}
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "flex-start",
              gap: "0.375rem",
              padding: "0.875rem 1rem",
              border: "1px solid currentColor",
              borderRadius: "0.75rem",
              background: "transparent",
              color: "inherit",
              textAlign: "left",
              cursor: disabled ? "not-allowed" : "pointer",
              opacity: disabled ? 0.55 : 1,
            }}
          >
            <span
              data-kitze-ai-starter-card-title=""
              className={classNames?.cardTitle}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "0.5rem",
                fontWeight: 600,
                fontSize: "0.875rem",
              }}
            >
              {item.icon ?? <SparklesIcon width={14} height={14} />}
              <span>{item.title}</span>
            </span>
            <span
              data-kitze-ai-starter-card-description=""
              className={classNames?.cardDescription}
              style={{ fontSize: "0.78rem", opacity: 0.75, lineHeight: 1.45 }}
            >
              {item.description ?? item.prompt}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
