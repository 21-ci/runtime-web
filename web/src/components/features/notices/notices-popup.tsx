import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, ShieldAlert, ArrowUpCircle, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Badge } from "@/components/ui/badge";
import { dismissNotice, listNotices, NOTICES_KEY, type Notice, type NoticeSeverity } from "@/lib/notices-api";

const POLL_MS = 5 * 60_000;
const VARIANT: Record<NoticeSeverity, "outline" | "warning" | "danger"> = {
  low: "outline",
  medium: "warning",
  high: "danger",
  critical: "danger",
};

// NoticesPopup stacks undismissed instance notices (releases, advisories) top-right. Closing one dismisses it for this user.
function isHttps(u: string): boolean {
  try {
    return new URL(u).protocol === "https:";
  } catch {
    return false;
  }
}

export function NoticesPopup() {
  const { t } = useTranslation("notices");
  const qc = useQueryClient();
  const q = useQuery({ queryKey: NOTICES_KEY, queryFn: listNotices, refetchInterval: POLL_MS, staleTime: POLL_MS, retry: false });
  const dismiss = useMutation({
    mutationFn: dismissNotice,
    onSuccess: (_d, id) =>
      qc.setQueryData<{ items: Notice[] }>(NOTICES_KEY, (old) => (old ? { items: old.items.filter((n) => n.id !== id) } : old)),
  });
  const items = q.data?.items ?? [];
  if (items.length === 0) return null;

  return (
    <div role="region" aria-label={t("region")} className="pointer-events-none fixed bottom-4 right-4 z-50 flex max-h-[calc(100dvh-6rem)] w-80 max-w-[calc(100vw-2rem)] flex-col gap-2 overflow-y-auto">
      {items.map((n) => (
        <article key={n.id} className="pointer-events-auto flex flex-col gap-2 rounded-lg border border-line bg-surface p-3 shadow-lg">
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
              </div>
              <h3 className="break-words text-sm font-semibold">{n.title}</h3>
              {n.body ? <p className="line-clamp-4 break-words text-[13px] text-muted">{n.body}</p> : null}
              {n.url && isHttps(n.url) ? (
                <a href={n.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[13px] underline">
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
              className="cursor-pointer rounded-sm p-1 text-muted outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus"
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          </div>
        </article>
      ))}
    </div>
  );
}
