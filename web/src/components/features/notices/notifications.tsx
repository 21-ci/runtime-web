import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpCircle, Bell, ExternalLink, ShieldAlert, X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatRelative } from "@/lib/format";
import { dismissNotice, listNotices, NOTICES_KEY, type Notice, type NoticeSeverity } from "@/lib/notices-api";
import { cn } from "@/lib/utils";

const POLL_MS = 5 * 60_000;
const VARIANT: Record<NoticeSeverity, "outline" | "warning" | "danger"> = {
  low: "outline",
  medium: "warning",
  high: "danger",
  critical: "danger",
};

// A notice's link is followed only when it is an https URL; anything else stays plain text.
function isHttps(u: string): boolean {
  try {
    return new URL(u).protocol === "https:";
  } catch {
    return false;
  }
}

// NotificationsButton is the bell in the sidebar header. It opens the list of releases and security
// advisories for this console: each can be dismissed, all can be cleared, and the bell carries a
// dot while anything is waiting.
export function NotificationsButton({ rail = false }: { rail?: boolean }) {
  const { t } = useTranslation("notices");
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: NOTICES_KEY, queryFn: listNotices, refetchInterval: POLL_MS, staleTime: POLL_MS, retry: false });
  const items = q.data?.items ?? [];
  const dismiss = useMutation({
    mutationFn: dismissNotice,
    onSuccess: (_d, id) =>
      qc.setQueryData<{ items: Notice[] }>(NOTICES_KEY, (old) => (old ? { items: old.items.filter((n) => n.id !== id) } : old)),
  });

  const bell = (
    <button
      type="button"
      aria-label={t("show")}
      aria-haspopup="dialog"
      onClick={() => setOpen(true)}
      className={cn(
        "relative grid size-9 shrink-0 cursor-pointer place-items-center rounded-md text-muted outline-none transition-colors duration-[120ms] hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-focus",
        open && "bg-hover text-text",
      )}
    >
      <Bell aria-hidden="true" className="size-4" />
      {items.length > 0 ? <span aria-hidden="true" className="absolute end-2 top-2 size-2 rounded-full bg-tag-green-solid ring-2 ring-panel" /> : null}
    </button>
  );

  return (
    <>
      {rail ? (
        <Tooltip>
          <TooltipTrigger asChild>{bell}</TooltipTrigger>
          <TooltipContent side="right" sideOffset={8}>
            {t("show")}
          </TooltipContent>
        </Tooltip>
      ) : (
        bell
      )}
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent className="flex w-full flex-col gap-0 bg-surface p-0 sm:max-w-sm">
          <SheetHeader className="border-b border-line px-4 py-3 pe-10 text-start">
            <SheetTitle className="text-sm font-medium">{t("title")}</SheetTitle>
            <SheetDescription className="text-[13px] text-muted">{t("description")}</SheetDescription>
          </SheetHeader>
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-2">
            {q.isPending ? (
              Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-24 w-full" />)
            ) : q.isError ? (
              <p role="alert" className="px-2 py-6 text-center text-[13px] text-danger-text">
                {t("loadError")}
              </p>
            ) : items.length === 0 ? (
              <EmptyState bare icon={Bell} entity="overview" title={t("empty")} description={t("emptyHint")} className="py-10" />
            ) : (
              <ul className="flex flex-col gap-2">
                {items.map((n) => (
                  <li key={n.id}>
                    <article className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-3">
                      <div className="flex items-start gap-2">
                        {n.kind === "advisory" ? (
                          <ShieldAlert className="mt-0.5 size-4 shrink-0 text-danger-text" aria-hidden="true" />
                        ) : (
                          <ArrowUpCircle className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden="true" />
                        )}
                        <div className="flex min-w-0 flex-1 flex-col gap-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant={VARIANT[n.severity]}>{t(`severity.${n.severity}`)}</Badge>
                            <span className="text-xs text-muted">{t(`kind.${n.kind}`)}</span>
                            <time dateTime={new Date(n.created_at).toISOString()} className="text-xs text-muted">
                              {formatRelative(n.created_at)}
                            </time>
                          </div>
                          <h3 className="break-words text-sm font-semibold">{n.title}</h3>
                          {n.body ? <p className="line-clamp-4 break-words text-[13px] text-muted">{n.body}</p> : null}
                          {n.url && isHttps(n.url) ? (
                            <a href={n.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 self-start text-[13px] text-accent underline">
                              {t("open")}
                              <ExternalLink className="size-3" aria-hidden="true" />
                            </a>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          aria-label={t("dismiss")}
                          disabled={dismiss.isPending && dismiss.variables === n.id}
                          onClick={() => dismiss.mutate(n.id)}
                          className="mt-0.5 grid size-6 shrink-0 cursor-pointer place-items-center rounded-md text-muted outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50"
                        >
                          <X className="size-4" aria-hidden="true" />
                        </button>
                      </div>
                    </article>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {items.length > 0 ? (
            <div className="shrink-0 border-t border-line p-3">
              <button
                type="button"
                disabled={dismiss.isPending}
                onClick={() => items.forEach((n) => dismiss.mutate(n.id))}
                className="h-8 w-full cursor-pointer rounded-md border border-line-strong bg-surface-2 text-[13px] text-text shadow-card outline-none transition-colors duration-[120ms] hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50"
              >
                {t("clearAll")}
              </button>
            </div>
          ) : null}
        </SheetContent>
      </Sheet>
    </>
  );
}
