import { ChevronDown, Search, X } from "lucide-react";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";

// One look for every text control: Input, Textarea, CodeArea, SearchInput, NativeSelect and the
// Select trigger all share FIELD, so a form never mixes shapes, heights or focus rings.
export const FIELD =
  "w-full min-w-0 rounded-lg border border-line-strong bg-field text-sm text-text shadow-[inset_0_1px_2px_rgb(0_0_0/0.04)] outline-none transition-[background-color,border-color,box-shadow] duration-[140ms] ease-ui placeholder:text-faint hover:border-muted focus-visible:border-accent focus-visible:ring-[3px] focus-visible:ring-focus aria-invalid:border-danger aria-invalid:focus-visible:ring-danger/30 disabled:cursor-not-allowed disabled:bg-panel disabled:opacity-60 read-only:bg-panel";

/** The single-line height: `md` (36px) is the default, `sm` (32px) fits toolbars and table filters. */
export const FIELD_SIZE = { sm: "h-8 px-2.5 text-[13px]", md: "h-9 px-3" } as const;
export type FieldSize = keyof typeof FIELD_SIZE;

// Kept for call sites that style a native control by hand.
export const INPUT = FIELD;

type InputProps = Omit<React.ComponentProps<"input">, "size"> & { size?: FieldSize };

const Input = React.forwardRef<HTMLInputElement, InputProps>(({ className, type = "text", size = "md", ...props }, ref) => (
  <input ref={ref} type={type} className={cn(FIELD, FIELD_SIZE[size], "file:me-3 file:border-0 file:bg-transparent file:text-sm file:font-medium", className)} {...props} />
));
Input.displayName = "Input";

const Textarea = React.forwardRef<HTMLTextAreaElement, React.ComponentProps<"textarea">>(({ className, ...props }, ref) => (
  <textarea ref={ref} className={cn(FIELD, "min-h-20 px-3 py-2 leading-relaxed", className)} {...props} />
));
Textarea.displayName = "Textarea";

/**
 * CodeArea is the multi-line field for code and queries: monospace, a line-number gutter, Tab
 * indents instead of leaving the field, and Cmd/Ctrl+Enter runs `onRun`.
 */
const CodeArea = React.forwardRef<HTMLTextAreaElement, React.ComponentProps<"textarea"> & { onRun?: () => void; rows?: number }>(
  ({ className, onRun, onKeyDown, onScroll, value, rows = 6, ...props }, ref) => {
    const gutter = React.useRef<HTMLDivElement>(null);
    const lines = Math.max(rows, String(value ?? "").split("\n").length);
    return (
      <div
        className={cn(
          FIELD,
          "relative flex overflow-hidden p-0 font-mono text-[13px] leading-6 focus-within:border-accent focus-within:ring-[3px] focus-within:ring-focus/35",
          className,
        )}
      >
        <div
          ref={gutter}
          aria-hidden="true"
          className="select-none overflow-hidden border-e border-line bg-panel py-2 ps-3 pe-2.5 text-end text-faint tabular-nums"
        >
          {Array.from({ length: lines }, (_, i) => (
            <div key={i}>{i + 1}</div>
          ))}
        </div>
        <textarea
          ref={ref}
          value={value}
          rows={rows}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          wrap="off"
          onScroll={(e) => {
            if (gutter.current) gutter.current.scrollTop = e.currentTarget.scrollTop;
            onScroll?.(e);
          }}
          onKeyDown={(e) => {
            onKeyDown?.(e);
            if (e.defaultPrevented) return;
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && onRun) {
              e.preventDefault();
              onRun();
            } else if (e.key === "Tab" && !e.shiftKey && !e.altKey) {
              // Indent where the caret is; Esc then Tab still leaves the field for keyboard users.
              e.preventDefault();
              document.execCommand("insertText", false, "  ");
            }
          }}
          className="min-w-0 flex-1 resize-y bg-transparent px-3 py-2 text-text outline-none placeholder:text-faint"
          {...props}
        />
      </div>
    );
  },
);
CodeArea.displayName = "CodeArea";

/** SearchInput is a filter field: a magnifier at the start, a clear button once there is text. */
const SearchInput = React.forwardRef<HTMLInputElement, Omit<InputProps, "type" | "value" | "onChange"> & { value: string; onValueChange: (v: string) => void }>(
  ({ className, value, onValueChange, size = "md", ...props }, ref) => {
    const { t } = useTranslation("common");
    return (
      <div className={cn("relative min-w-0", className)}>
        <Search aria-hidden="true" className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted" />
        <Input ref={ref} type="search" size={size} value={value} onChange={(e) => onValueChange(e.target.value)} className="ps-8 pe-8 [&::-webkit-search-cancel-button]:hidden" {...props} />
        {value ? (
          <button
            type="button"
            aria-label={t("clear")}
            onClick={() => onValueChange("")}
            className="absolute end-1.5 top-1/2 grid size-6 -translate-y-1/2 cursor-pointer place-items-center rounded-md text-muted outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-focus"
          >
            <X aria-hidden="true" className="size-3.5" />
          </button>
        ) : null}
      </div>
    );
  },
);
SearchInput.displayName = "SearchInput";

/** NativeSelect is the platform <select> in the field's shape, for short lists and forms that post natively. */
const NativeSelect = React.forwardRef<HTMLSelectElement, Omit<React.ComponentProps<"select">, "size"> & { size?: FieldSize }>(
  ({ className, size = "md", children, ...props }, ref) => (
    <div className="relative w-full min-w-0">
      <select ref={ref} className={cn(FIELD, FIELD_SIZE[size], "cursor-pointer appearance-none pe-8", className)} {...props}>
        {children}
      </select>
      <ChevronDown aria-hidden="true" className="pointer-events-none absolute end-2.5 top-1/2 size-4 -translate-y-1/2 text-muted" />
    </div>
  ),
);
NativeSelect.displayName = "NativeSelect";

const CHECK_BASE =
  "shrink-0 cursor-pointer appearance-none border border-line-strong bg-field outline-none transition-[background-color,border-color,box-shadow] duration-[140ms] hover:border-muted focus-visible:ring-[3px] focus-visible:ring-focus disabled:cursor-not-allowed disabled:opacity-50";

/** Checkbox is a drop-in for <input type="checkbox">. */
const Checkbox = React.forwardRef<HTMLInputElement, Omit<React.ComponentProps<"input">, "type">>(({ className, ...props }, ref) => (
  <input
    ref={ref}
    type="checkbox"
    className={cn(
      CHECK_BASE,
      "size-4 rounded-[5px] checked:border-accent checked:bg-accent checked:bg-[url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='white' stroke-width='2.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m3.5 8.5 3 3 6-7'/%3E%3C/svg%3E\")] checked:bg-center checked:bg-no-repeat",
      className,
    )}
    {...props}
  />
));
Checkbox.displayName = "Checkbox";

/** Switch is a drop-in for <input type="checkbox" role="switch">: an on/off setting that applies at once. */
const Switch = React.forwardRef<HTMLInputElement, Omit<React.ComponentProps<"input">, "type" | "role">>(({ className, ...props }, ref) => (
  <input
    ref={ref}
    type="checkbox"
    role="switch"
    className={cn(
      CHECK_BASE,
      "relative h-5 w-9 rounded-full before:absolute before:start-0.5 before:top-0.5 before:size-3.5 before:rounded-full before:bg-muted before:transition-transform before:duration-[140ms] checked:border-accent checked:bg-accent checked:before:translate-x-4 checked:before:bg-white rtl:checked:before:-translate-x-4",
      className,
    )}
    {...props}
  />
));
Switch.displayName = "Switch";

export { Input, Textarea, CodeArea, SearchInput, NativeSelect, Checkbox, Switch };
