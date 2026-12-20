import { Link } from "@tanstack/react-router";
import { Plug } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { QueryError } from "@/components/features/empty/query-error";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input, NativeSelect } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SecretInput } from "@/components/ui/secret-input";
import { SectionCard } from "@/components/ui/section-card";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import type { OrgRole } from "@/lib/types";

import { useMcpActions, useMcpConnections, type McpAuth, type McpConnection, type McpTest } from "./hooks";

const STATUS = { ready: "success", needs_auth: "warning", error: "danger" } as const;

// McpPage manages outbound MCP connections (servers the org's AI agents may use). OAuth runs on the server:
// "Authorize" returns the provider URL, the browser goes there, and the callback comes back to this page with ?connected= or ?error=.
export function McpPage({ org, role }: { org: string; role: OrgRole }) {
  const { t } = useTranslation("mcp");
  const canManage = role === "owner" || role === "admin";
  const list = useMcpConnections(org, canManage);
  const act = useMcpActions(org);
  const [adding, setAdding] = useState(false);
  const [del, setDel] = useState<McpConnection | null>(null);
  const [result, setResult] = useState<{ name: string; test: McpTest } | null>(null);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const err = q.get("error");
    if (q.has("connected")) toast.success(t("toast.connected"));
    else if (err) toast.error(t(`oauthError.${err === "issuer_mismatch" || err === "authorization_denied" || err === "token_request_failed" ? err : "other"}`));
    if (q.has("connected") || err) window.history.replaceState(null, "", window.location.pathname);
  }, [t]);

  if (!canManage) return <EmptyState icon={Plug} title={t("adminsOnly")} description={t("adminsOnlyHint")} />;
  if (list.isPending) return <Skeleton className="h-48 w-full" />;
  if (list.isError) return <QueryError notFoundTitle={t("loadFailed")} error={list.error} onRetry={() => void list.refetch()} />;

  const authorize = (c: McpConnection) =>
    act.authorize.mutate(c.id, {
      onSuccess: (r) => window.location.assign(r.location),
      onError: (e) => toast.error(e instanceof ApiError ? e.message : t("toast.authorizeFailed")),
    });
  const test = (c: McpConnection) =>
    act.test.mutate(c.id, { onSuccess: (r) => setResult({ name: c.name, test: r }), onError: () => toast.error(t("toast.testFailed")) });

  return (
    <div className="flex flex-col gap-4">
      <SectionCard title={t("clients.title")} description={t("clients.description")} actions={<Button size="sm" onClick={() => setAdding(true)}>{t("add")}</Button>} flush={list.data.length > 0}>
        {list.data.length === 0 ? (
          <EmptyState bare icon={Plug} title={t("empty")} description={t("emptyHint")} />
        ) : (
          <ul className="divide-y divide-line">
            {list.data.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
                <div className="min-w-0 flex-1 basis-56">
                  <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{c.name}</span><Badge variant={STATUS[c.status]}>{t(`status.${c.status}`)}</Badge><Badge variant="outline">{t(`auth.${c.auth}`)}</Badge></div>
                  <div className="truncate text-xs text-muted">{c.url}</div>
                  {c.last_error ? <div className="text-xs text-danger-text">{c.last_error}</div> : null}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {c.auth === "oauth" ? <Button size="sm" disabled={act.authorize.isPending} onClick={() => authorize(c)}>{c.status === "ready" ? t("reauthorize") : t("authorize")}</Button> : null}
                  <Button size="sm" disabled={act.test.isPending} onClick={() => test(c)}>{t("runTest")}</Button>
                  {c.auth !== "none" && c.status === "ready" ? <Button size="sm" variant="ghost" onClick={() => act.disconnect.mutate(c.id)}>{t("disconnect")}</Button> : null}
                  <Button size="sm" variant="danger" onClick={() => setDel(c)}>{t("delete")}</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>

      <SectionCard title={t("server.title")} description={t("server.description")}>
        <Link to="/$org/settings/tokens" params={{ org }} className="text-sm text-link underline-offset-4 hover:underline">{t("server.link")}</Link>
      </SectionCard>

      <AddDialog open={adding} onOpenChange={setAdding} org={org} />
      <ConfirmDialog open={!!del} onOpenChange={(o) => !o && setDel(null)} title={t("deleteTitle")} description={t("deleteBody", { name: del?.name ?? "" })} confirmLabel={t("delete")} pending={act.remove.isPending}
        onConfirm={() => del && act.remove.mutate(del.id, { onSuccess: () => { toast.success(t("toast.deleted")); setDel(null); } })} />
      <Dialog open={!!result} onOpenChange={(o) => !o && setResult(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>{result?.name}</DialogTitle><DialogDescription>{result?.test.ok ? t("test.ok", { server: result.test.server?.name ?? "MCP" }) : t("test.failed", { error: result?.test.error ?? "" })}</DialogDescription></DialogHeader>
          {result?.test.ok ? (
            <ul className="max-h-64 divide-y divide-line overflow-auto text-sm">
              {(result.test.tools ?? []).map((x) => <li key={x.name} className="py-1.5"><code className="font-mono">{x.name}</code>{x.description ? <p className="text-xs text-muted">{x.description}</p> : null}</li>)}
              {(result.test.tools ?? []).length === 0 ? <li className="py-1.5 text-muted">{t("test.noTools")}</li> : null}
            </ul>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function AddDialog({ open, onOpenChange, org }: { open: boolean; onOpenChange: (o: boolean) => void; org: string }) {
  const { t } = useTranslation("mcp");
  const { create } = useMcpActions(org);
  const [auth, setAuth] = useState<McpAuth>("none");
  const [err, setErr] = useState<string | null>(null);

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const s = (k: string) => String(f.get(k) ?? "").trim();
    create.mutate(
      { name: s("name"), url: s("url"), auth, ...(s("bearer") ? { bearer_token: s("bearer") } : {}), ...(s("client_id") ? { client_id: s("client_id") } : {}), ...(s("client_secret") ? { client_secret: s("client_secret") } : {}), ...(s("scope") ? { scope: s("scope") } : {}) },
      {
        onSuccess: () => { toast.success(t("toast.created")); setErr(null); onOpenChange(false); },
        onError: (x) => setErr(x instanceof ApiError ? x.message : t("toast.createFailed")),
      },
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader><DialogTitle>{t("add")}</DialogTitle><DialogDescription>{t("addHint")}</DialogDescription></DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5"><Label htmlFor="mcp-name">{t("field.name")}</Label><Input id="mcp-name" name="name" required maxLength={64} autoComplete="off" /></div>
          <div className="flex flex-col gap-1.5"><Label htmlFor="mcp-url">{t("field.url")}</Label><Input id="mcp-url" name="url" type="url" required placeholder="https://mcp.example.com/mcp" autoComplete="off" /></div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="mcp-auth">{t("field.auth")}</Label>
            <NativeSelect id="mcp-auth" value={auth} onChange={(e) => setAuth(e.target.value as McpAuth)}>
              <option value="none">{t("auth.none")}</option><option value="bearer">{t("auth.bearer")}</option><option value="oauth">{t("auth.oauth")}</option>
            </NativeSelect>
          </div>
          {auth === "bearer" ? <div className="flex flex-col gap-1.5"><Label htmlFor="mcp-bearer">{t("field.bearer")}</Label><SecretInput id="mcp-bearer" name="bearer" required autoComplete="off" /></div> : null}
          {auth === "oauth" ? (
            <>
              <p className="text-xs text-muted">{t("oauthHint")}</p>
              <div className="flex flex-col gap-1.5"><Label htmlFor="mcp-cid">{t("field.clientId")}</Label><Input id="mcp-cid" name="client_id" autoComplete="off" /></div>
              <div className="flex flex-col gap-1.5"><Label htmlFor="mcp-cs">{t("field.clientSecret")}</Label><SecretInput id="mcp-cs" name="client_secret" autoComplete="off" /></div>
              <div className="flex flex-col gap-1.5"><Label htmlFor="mcp-scope">{t("field.scope")}</Label><Input id="mcp-scope" name="scope" autoComplete="off" /></div>
            </>
          ) : null}
          {err ? <p role="alert" className="text-sm text-danger-text">{err}</p> : null}
          <DialogFooter><Button type="submit" variant="default" disabled={create.isPending}>{t("create")}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
