import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";
import * as React from "react";
import { createPortal } from "react-dom";

import { cn } from "@/lib/utils";

import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "./dropdown-menu";

export type ContextMenuEntry =
  | {
      label: string;
      icon?: React.ReactNode;
      onSelect: () => void;
      destructive?: boolean;
      disabled?: boolean;
      /** Shown on the right as a hint, e.g. "⌘C". Display only. */
      hint?: string;
    }
  | { separator: true }
  | { heading: string };

type Point = { x: number; y: number };

// Controls that keep the browser's own menu (copy / paste / spell-check) are left alone.
function keepsNativeMenu(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.closest("input, textarea, select, [contenteditable='true'], .cm-editor, [data-native-menu]") !== null;
}

type Source = ContextMenuEntry[] | (() => ContextMenuEntry[]);

/**
 * useContextMenu opens a menu where the user right-clicks, or from the keyboard with the Menu key /
 * Shift+F10. It is built on the dropdown menu, so arrows, Home/End, type-ahead, Enter/Space and
 * Escape work and focus returns to where it was. Spread `bind` on the element the menu belongs to
 * (a table row, a card) and render `menu` anywhere: it portals to the body. The nearest element
 * wins, so a row inside a card shows the row's menu. `items` is read when the menu opens; an empty
 * list leaves the browser's menu in place.
 */
export function useContextMenu(items: Source, { label, disabled = false }: { label?: string; disabled?: boolean } = {}) {
  const [point, setPoint] = React.useState<Point | null>(null);
  const [entries, setEntries] = React.useState<ContextMenuEntry[]>([]);
  const returnFocus = React.useRef<HTMLElement | null>(null);

  const onContextMenu = (event: React.MouseEvent<HTMLElement>) => {
    // Events from the portalled menu itself bubble through React; only the element's own DOM counts.
    if (disabled || event.defaultPrevented || !event.currentTarget.contains(event.target as Node) || keepsNativeMenu(event.target)) return;
    const next = typeof items === "function" ? items() : items;
    if (next.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    let { clientX: x, clientY: y } = event;
    if (x === 0 && y === 0 && event.target instanceof HTMLElement) {
      // Opened from the keyboard: anchor to the focused element.
      const box = event.target.getBoundingClientRect();
      x = box.left + Math.min(24, box.width / 2);
      y = box.bottom - Math.min(8, box.height / 2);
    }
    setEntries(next);
    setPoint({ x, y });
  };

  const menu =
    point === null
      ? null
      : createPortal(
          <DropdownMenuPrimitive.Root open onOpenChange={(open) => !open && setPoint(null)} modal>
            <DropdownMenuPrimitive.Trigger asChild>
              <span
                aria-hidden="true"
                tabIndex={-1}
                style={{ position: "fixed", left: point.x, top: point.y, width: 0, height: 0, pointerEvents: "none" }}
              />
            </DropdownMenuPrimitive.Trigger>
            <DropdownMenuContent
              align="start"
              side="bottom"
              sideOffset={2}
              collisionPadding={8}
              aria-label={label}
              className="min-w-[200px]"
              onContextMenu={(e) => e.preventDefault()}
              onCloseAutoFocus={(e) => {
                e.preventDefault();
                returnFocus.current?.focus();
              }}
            >
              {entries.map((entry, i) =>
                "separator" in entry ? (
                  <DropdownMenuSeparator key={i} />
                ) : "heading" in entry ? (
                  <DropdownMenuLabel key={i}>{entry.heading}</DropdownMenuLabel>
                ) : (
                  <DropdownMenuItem
                    key={i}
                    destructive={entry.destructive}
                    disabled={entry.disabled}
                    onSelect={() => entry.onSelect()}
                    className="justify-between gap-6"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      {entry.icon}
                      <span className="truncate">{entry.label}</span>
                    </span>
                    {entry.hint ? <kbd className="font-sans text-[11px] text-muted">{entry.hint}</kbd> : null}
                  </DropdownMenuItem>
                ),
              )}
            </DropdownMenuContent>
          </DropdownMenuPrimitive.Root>,
          document.body,
        );

  return { bind: { onContextMenu }, menu };
}

/** ContextMenu wraps arbitrary content (a card, a list block) with `useContextMenu`. */
export function ContextMenu({
  items,
  disabled,
  label,
  className,
  children,
}: {
  items: Source;
  disabled?: boolean;
  label?: string;
  className?: string;
  children: React.ReactNode;
}) {
  const { bind, menu } = useContextMenu(items, { label, disabled });
  return (
    <div className={cn("contents", className)} {...bind}>
      {children}
      {menu}
    </div>
  );
}
