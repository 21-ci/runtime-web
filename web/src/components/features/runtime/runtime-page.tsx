import { Plug, RefreshCw, Unplug } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { QueryError } from "@/components/features/empty/query-error";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { SecretInput } from "@/components/ui/secret-input";
import { Label } from "@/components/ui/label";
import { PageHeader } from "@/components/ui/page-header";
import { SectionCard } from "@/components/ui/section-card";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import { errorMessage } from "@/lib/error-message";
import { formatRelative } from "@/lib/format";

import { EnginesPanel } from "./engines-panel";
import { useConnectRuntime, useDisconnectRuntime, useRuntime, type RuntimeView } from "./hooks";

const STATUS_VARIANT = { ok: "success", unreachable: "danger", unauthorized: "danger", unconfigured: "default" } as const;

// formError turns a failed connect/disconnect into one line; a stale sign-in gets its own wording.
function formError(err: unknown, reauth: string): string {
  if (err instanceof ApiError && err.code === "reauth_required") return reauth;
  return errorMessage(err);
}

// RuntimePage is the Instance → Runtime screen: which rt node the console drives, its health and
// version, and (standalone consoles only) the form that attaches or detaches one.
export function RuntimePage() {
  const { t } = useTranslation("admin");
  const runtime = useRuntime();

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <PageHeader
        icon={Plug}
        entity="admin"
        title={t("runtimeConn.title")}
        description={t("runtimeConn.description")}
        actions={
          <Button onClick={() => void runtime.refetch()} disabled={runtime.isFetching}>
            <RefreshCw aria-hidden="true" className={runtime.isFetching ? "animate-spin" : undefined} />
            {t("runtimeConn.check")}
          </Button>
        }
      />
      {runtime.isError ? (
        <QueryError error={runtime.error} onRetry={() => void runtime.refetch()} notFoundTitle={t("runtimeConn.title")} />
      ) : !runtime.data ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <>
          <StatusCard view={runtime.data} />
          {runtime.data.connected ? <EnginesPanel /> : null}
          {runtime.data.mode === "standalone" ? <ConnectCard view={runtime.data} /> : null}
        </>
      )}
    </div>
  );
}

function StatusCard({ view }: { view: RuntimeView }) {
  const { t } = useTranslation("admin");
  const checked = view.checkedAt ? Date.parse(view.checkedAt) : NaN;
  return (
    <SectionCard
      title={t("runtimeConn.statusTitle")}
      actions={
        <Badge variant={STATUS_VARIANT[view.status]} dot>
          {t(`runtimeConn.status.${view.status}`)}
        </Badge>
      }
    >
      <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm">
        {[
          [t("runtimeConn.mode"), t(`runtimeConn.modes.${view.mode}`)],
          [t("runtimeConn.url"), view.url ? <span className="font-mono text-[13px]">{view.url}</span> : "—"],
          [t("runtimeConn.version"), view.version ? <span className="font-mono text-[13px]">{view.version}</span> : "—"],
          [t("runtimeConn.checked"), Number.isNaN(checked) ? "—" : formatRelative(checked)],
        ].map(([k, v], i) => (
          <div key={i} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd className="min-w-0 break-all">{v}</dd>
          </div>
        ))}
      </dl>
      {view.status !== "ok" ? <p className="mt-3 text-sm text-muted">{t(`runtimeConn.hint.${view.status}`)}</p> : null}
    </SectionCard>
  );
}

function ConnectCard({ view }: { view: RuntimeView }) {
  const { t } = useTranslation("admin");
  const connect = useConnectRuntime();
  const disconnect = useDisconnectRuntime();
  const [url, setUrl] = useState(view.url ?? "");
  const [token, setToken] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const reauth = t("runtimeConn.reauth");

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    connect.mutate(
      { url: url.trim(), token },
      {
        onSuccess: (v) => {
          setToken("");
          toast.success(v.status === "ok" ? t("runtimeConn.connected") : t(`runtimeConn.status.${v.status}`));
        },
      },
    );
  }

  return (
    <SectionCard
      title={view.connected ? t("runtimeConn.changeTitle") : t("runtimeConn.connectTitle")}
      description={t("runtimeConn.connectDescription")}
    >
      <form onSubmit={onSubmit} className="flex max-w-xl flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="runtime-url">{t("runtimeConn.url")}</Label>
          <Input
            id="runtime-url"
            type="url"
            required
            placeholder="https://rt.example.com"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="runtime-token">{t("runtimeConn.token")}</Label>
          <SecretInput
            id="runtime-token"
            required
            value={token}
            onChange={(e) => setToken(e.target.value)}
            autoComplete="off"
            aria-describedby="runtime-token-hint"
          />
          <p id="runtime-token-hint" className="text-[13px] text-muted">
            {t("runtimeConn.tokenHint")}
          </p>
        </div>
        {connect.isError ? (
          <p role="alert" className="text-sm text-danger-text">
            {formError(connect.error, reauth)}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" variant="default" disabled={connect.isPending || !url.trim() || !token}>
            <Plug aria-hidden="true" />
            {view.connected ? t("runtimeConn.reconnect") : t("runtimeConn.connect")}
          </Button>
          {view.connected ? (
            <Button type="button" variant="danger" onClick={() => setConfirmOpen(true)}>
              <Unplug aria-hidden="true" />
              {t("runtimeConn.disconnect")}
            </Button>
          ) : null}
        </div>
      </form>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={(open) => {
          setConfirmOpen(open);
          if (!open) disconnect.reset();
        }}
        title={t("runtimeConn.disconnectTitle")}
        description={t("runtimeConn.disconnectDescription")}
        confirmLabel={t("runtimeConn.disconnect")}
        pending={disconnect.isPending}
        error={disconnect.isError ? formError(disconnect.error, reauth) : undefined}
        onConfirm={() =>
          disconnect.mutate(undefined, {
            onSuccess: () => {
              setConfirmOpen(false);
              toast.success(t("runtimeConn.disconnected"));
            },
          })
        }
      />
    </SectionCard>
  );
}
