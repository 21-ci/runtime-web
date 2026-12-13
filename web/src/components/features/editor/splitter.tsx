import { useCallback, useRef, useState } from "react";

import { cn } from "@/lib/utils";

/** A size in px kept in localStorage; reads fall back when storage is blocked or the value is out of range. */
export function usePersistedSize(key: string, fallback: number, min: number, max: number) {
  const [size, setSize] = useState(() => {
    try {
      const n = Number(localStorage.getItem(key));
      return Number.isFinite(n) && n >= min && n <= max && localStorage.getItem(key) !== null ? n : fallback;
    } catch {
      return fallback;
    }
  });
  const commit = useCallback(
    (n: number) => {
      const v = Math.round(Math.min(max, Math.max(min, n)));
      setSize(v);
      try {
        localStorage.setItem(key, String(v));
      } catch {
        // Storage blocked: the size still applies for this page view.
      }
    },
    [key, min, max],
  );
  return [size, commit, () => commit(fallback)] as const;
}

/**
 * Drag handle between two panes. `axis` is the direction the handle moves in; `sign` is +1 when moving
 * right/down grows the pane (a pane before the handle) and -1 when it shrinks it (a pane after it).
 * Arrow keys nudge by 16 px, Home/End jump to the limits, double-click resets.
 */
export function Splitter(props: {
  axis: "x" | "y";
  sign: 1 | -1;
  size: number;
  min: number;
  max: number;
  onResize: (n: number) => void;
  onReset: () => void;
  label: string;
  className?: string;
}) {
  const { axis, sign, size, min, max, onResize, onReset, label, className } = props;
  const start = useRef<{ at: number; size: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const horizontal = axis === "x";
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={horizontal ? "vertical" : "horizontal"}
      aria-valuenow={size}
      aria-valuemin={min}
      aria-valuemax={max}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { at: horizontal ? e.clientX : e.clientY, size };
        setDragging(true);
      }}
      onPointerMove={(e) => {
        if (!start.current) return;
        onResize(start.current.size + sign * ((horizontal ? e.clientX : e.clientY) - start.current.at));
      }}
      onPointerUp={() => {
        start.current = null;
        setDragging(false);
      }}
      onPointerCancel={() => {
        start.current = null;
        setDragging(false);
      }}
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        const grow = horizontal ? "ArrowRight" : "ArrowDown";
        const shrink = horizontal ? "ArrowLeft" : "ArrowUp";
        if (e.key === grow) onResize(size + sign * 16);
        else if (e.key === shrink) onResize(size - sign * 16);
        else if (e.key === "Home") onResize(min);
        else if (e.key === "End") onResize(max);
        else return;
        e.preventDefault();
      }}
      className={cn(
        "relative z-10 shrink-0 touch-none outline-none transition-colors hover:bg-primary/40 focus-visible:bg-primary/60",
        horizontal ? "w-1 cursor-col-resize" : "h-1 cursor-row-resize",
        dragging ? "bg-primary/60" : "bg-line",
        className,
      )}
    />
  );
}
