import { Link } from "@tanstack/react-router";
import { ChevronRight, type LucideIcon } from "lucide-react";
import { useState, type ReactElement, type ReactNode } from "react";

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

import { readStoredOpen, writeStoredOpen } from "./shell-context";

// The sidebar's building blocks. Every row has one height, one padding and one radius, so the
// organization pages, the project tree and the instance pages line up with each other.

/** A row: 32 px on desktop, 40 px where it is tapped. */
export const ROW =
  "flex min-h-10 items-center gap-2 rounded-md px-2 text-[13px] text-muted outline-none transition-colors duration-[120ms] hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-focus md:min-h-8";
export const ROW_ACTIVE = "bg-surface-2 font-medium text-text hover:bg-surface-2";
/** Rows in the rail keep only their icon, centred. */
const RAIL_ROW = "w-full shrink-0 justify-center px-0";

/** useStoredOpen is the fold state of one list, remembered per device under `key`: `[open, toggle, set]`. */
export function useStoredOpen(key: string, fallback: boolean): [boolean, () => void, (open: boolean) => void] {
  const [open, setOpen] = useState(() => readStoredOpen(key, fallback));
  const set = (next: boolean) => {
    writeStoredOpen(key, next);
    setOpen(next);
  };
  return [open, () => set(!open), set];
}

type RailProps = {
  /** True in the collapsed sidebar: the row keeps only its icon and names itself in a tooltip. */
  rail: boolean;
  label: string;
};

/** RailTip names an icon-only control. Outside the rail it renders the control as it is. */
export function RailTip({ rail, label, children }: { rail: boolean; label: string; children: ReactElement }) {
  if (!rail) return children;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right" sideOffset={8}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

type LinkProps = RailProps & {
  to: string;
  params?: Record<string, string>;
  active?: boolean;
  icon?: LucideIcon;
  /** Shown after the label: a count, or actions that appear on hover. */
  children?: ReactNode;
  className?: string;
};

/** NavLink is one sidebar row. The icon is its identity in the rail and its anchor on the 16 px axis. */
export function NavLink({ to, params, active, icon: Icon, rail, label, children, className }: LinkProps) {
  return (
    <RailTip rail={rail} label={label}>
      <Link to={to} params={params} aria-current={active ? "page" : undefined} className={cn(ROW, rail && RAIL_ROW, active && ROW_ACTIVE, className)}>
        {Icon ? <Icon aria-hidden="true" className="size-4 shrink-0" /> : null}
        {rail ? (
          <span className="sr-only">{label}</span>
        ) : (
          <>
            {label}
            {children}
          </>
        )}
      </Link>
    </RailTip>
  );
}

type GroupProps = RailProps & {
  open: boolean;
  onToggle: () => void;
  /** An action that belongs to the whole group, at the end of its header. */
  action?: ReactNode;
  /** Hidden in the rail: a nested list has no room there. */
  children: ReactNode;
};

/**
 * NavGroup is a titled list the user can fold: the project tree, the app's tools, the instance
 * pages. In the rail the header goes and the rows keep their icons.
 */
export function NavGroup({ label, rail, open, onToggle, action, children }: GroupProps) {
  if (rail) {
    return (
      <nav aria-label={label} className="flex flex-col gap-1">
        {children}
      </nav>
    );
  }
  return (
    <nav aria-label={label} className="flex flex-col gap-1">
      <div className="flex h-8 items-center pe-0.5 ps-0.5">
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="group/label flex min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-md px-1 text-[12px] font-medium text-muted outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-focus"
        >
          <ChevronRight aria-hidden="true" className={cn("size-3.5 shrink-0 transition-transform duration-[140ms]", open && "rotate-90")} />
          <span className="truncate">{label}</span>
        </button>
        {action}
      </div>
      {open ? <div className="flex flex-col gap-1">{children}</div> : null}
    </nav>
  );
}

/** NavSub is a list under a row, joined to it by a line on the left. */
export function NavSub({ children }: { children: ReactNode }) {
  return <div className="ms-4 flex min-w-0 flex-col gap-0.5 border-l border-line ps-2">{children}</div>;
}

/** The tooltip context for rail labels; it renders nothing when no tooltip is open. */
export function RailProvider({ children }: { children: ReactNode }) {
  return <TooltipProvider>{children}</TooltipProvider>;
}
