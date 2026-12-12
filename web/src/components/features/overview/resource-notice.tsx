import { AlertTriangle, Clock, LockKeyhole } from "lucide-react";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api";

const DEFAULT_RETRY_S = 5;
const MAX_RETRY_S = 60;

export const isUnprovisioned = (error: unknown) => error instanceof ApiError && error.status === 401 && error.code !== "unauthenticated";
export const isRateLimited = (error: unknown) => error instanceof ApiError && error.status === 429;

/** Seconds to wait before a rate-limited read is retried. */
export function retrySeconds(error: ApiError): number {
  return Math.min(Math.max(error.retryAfter ?? DEFAULT_RETRY_S, 1), MAX_RETRY_S);
}

// ResourceNotice is one compact line for a failed read. A runtime 401 means the org has no runtime
// tenant yet, a 429 retries itself after retry_after, anything else offers Retry. Only status and
// the widget's own words are shown, never the upstream message.
export function ResourceNotice({ resource, error, onRetry }: { resource: string; error: unknown; onRetry: () => void }) {
  const { t } = useTranslation(["overview", "common"]);
  const limited = isRateLimited(error);
  const seconds = limited ? retrySeconds(error as ApiError) : 0;
  const retry = useRef(onRetry);
  useEffect(() => {
    retry.current = onRetry;
  }, [onRetry]);
  useEffect(() => {
    if (!limited) return;
    const timer = setTimeout(() => retry.current(), seconds * 1000);
    return () => clearTimeout(timer);
  }, [limited, seconds, error]);

  const unprovisioned = isUnprovisioned(error);
  const Icon = limited ? Clock : unprovisioned ? LockKeyhole : AlertTriangle;
  return (
    <div role={limited ? "status" : "alert"} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-line bg-surface px-3 py-2 text-[13px]">
      <Icon className="size-4 shrink-0 text-muted" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        {limited ? (
          <span>{t("resource.rateLimited", { resource, count: seconds })}</span>
        ) : unprovisioned ? (
          <>
            <span className="font-medium">{t("resource.unprovisioned")}</span>
            <span className="text-muted"> {t("resource.unprovisionedNext")}</span>
          </>
        ) : (
          <span>{t("resource.failed", { resource })}</span>
        )}
      </div>
      {limited ? null : (
        <Button size="sm" variant="secondary" onClick={onRetry}>
          {t("common:retry")}
        </Button>
      )}
    </div>
  );
}
