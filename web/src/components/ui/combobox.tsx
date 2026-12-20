import * as PopoverPrimitive from "@radix-ui/react-popover";
import { Command } from "cmdk";
import { Check, ChevronDown, Plus } from "lucide-react";
import { useState } from "react";

import { cn } from "@/lib/utils";

import { FIELD, FIELD_SIZE } from "./input";

export type ComboboxOption = { value: string; label: string };

type Props = {
  id?: string;
  value: string;
  options: readonly ComboboxOption[];
  onValueChange: (value: string) => void;
  /** Called with the typed text when it matches no option and the person picks "Create …". */
  onCreate?: (text: string) => void;
  /** Text of the create row for the typed value. */
  createLabel?: (text: string) => string;
  /** Rejects a name before it is offered for creation (returns the reason, or null). */
  validateNew?: (text: string) => string | null;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyLabel?: string;
  disabled?: boolean;
  busy?: boolean;
  invalid?: boolean;
  "aria-label"?: string;
};

// A searchable select with an optional "Create …" row (the pattern of the components library's Combobox).
export function Combobox({
  id, value, options, onValueChange, onCreate, createLabel, validateNew, placeholder, searchPlaceholder, emptyLabel,
  disabled, busy, invalid, "aria-label": ariaLabel,
}: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const text = query.trim();
  const reason = text && onCreate && validateNew ? validateNew(text) : null;
  const canCreate = !!onCreate && text !== "" && !options.some((o) => o.value === text || o.label.toLowerCase() === text.toLowerCase());
  const selected = options.find((o) => o.value === value);

  return (
    <PopoverPrimitive.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setQuery("");
      }}
    >
      <PopoverPrimitive.Trigger
        id={id}
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-label={ariaLabel}
        aria-invalid={invalid ? true : undefined}
        aria-busy={busy ? true : undefined}
        disabled={disabled}
        className={cn(FIELD, FIELD_SIZE.md, "flex cursor-pointer items-center justify-between gap-2")}
      >
        <span className={cn("truncate", !selected && "text-faint")}>{selected?.label ?? placeholder}</span>
        <ChevronDown className="size-4 shrink-0 text-muted" aria-hidden="true" />
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="start"
          sideOffset={4}
          className="z-50 w-[var(--radix-popover-trigger-width)] min-w-[12rem] overflow-hidden rounded-lg border border-line bg-surface-2 text-text shadow-menu"
        >
          <Command loop>
            <Command.Input
              value={query}
              onValueChange={setQuery}
              placeholder={searchPlaceholder}
              className="h-9 w-full border-b border-line bg-transparent px-3 text-base outline-none placeholder:text-faint sm:text-sm"
            />
            <Command.List className="max-h-60 overflow-y-auto p-1">
              <Command.Empty className="px-2 py-2 text-sm text-muted">{emptyLabel}</Command.Empty>
              {options.map((o) => (
                <Command.Item
                  key={o.value}
                  value={o.label}
                  onSelect={() => {
                    onValueChange(o.value);
                    setOpen(false);
                  }}
                  className="relative flex min-h-9 cursor-pointer select-none items-center rounded-md py-1 pl-7 pr-2 text-sm data-[selected=true]:bg-hover"
                >
                  <Check className={cn("absolute left-2 size-4", o.value === value ? "opacity-100" : "opacity-0")} aria-hidden="true" />
                  <span className="truncate">{o.label}</span>
                </Command.Item>
              ))}
              {canCreate ? (
                <Command.Item
                  forceMount
                  value={`__create__ ${text}`}
                  disabled={!!reason}
                  onSelect={() => {
                    onCreate?.(text);
                    setOpen(false);
                  }}
                  className="flex min-h-9 cursor-pointer select-none items-center gap-2 rounded-md px-2 py-1 text-sm data-[disabled=true]:cursor-not-allowed data-[disabled=true]:opacity-60 data-[selected=true]:bg-hover"
                >
                  <Plus className="size-4 shrink-0 text-muted" aria-hidden="true" />
                  <span className="truncate">{reason ?? createLabel?.(text) ?? text}</span>
                </Command.Item>
              ) : null}
            </Command.List>
          </Command>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
