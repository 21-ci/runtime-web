import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { QueryError } from "@/components/features/empty/query-error";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SectionCard } from "@/components/ui/section-card";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import { errorMessage } from "@/lib/error-message";

export type GithubAppConfig = { app_id: string; slug: string; has_private_key: boolean; has_webhook_secret: boolean; client_id: string; has_client_secret: boolean };
type Input_ = { app_id: string; slug: string; private_key?: string; webhook_secret?: string; client_id?: string; client_secret?: string };

const KEY = ["admin", "github-app"];

// GithubAppSettings configures the instance's GitHub App. The private key and webhook secret are write-only:
// the server only says whether each is set, and a blank field keeps the stored value.
export function GithubAppSettings() {
  const { t } = useTranslation("git");
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<GithubAppConfig>("/admin/github-app") });
  const save = useMutation({
    mutationFn: (b: Input_) => api.put<GithubAppConfig>("/admin/github-app", b),
    onSuccess: (data) => {
      qc.setQueryData(KEY, data);
      toast.success(t("githubApp.saved"));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (q.isError) return <QueryError error={q.error} onRetry={() => void q.refetch()} notFoundTitle={t("githubApp.title")} />;
  if (q.isPending) return <Skeleton className="h-48 w-full" />;
  return <Form key={JSON.stringify(q.data)} cfg={q.data} pending={save.isPending} onSave={(b) => save.mutate(b)} />;
}

function Form({ cfg, pending, onSave }: { cfg: GithubAppConfig; pending: boolean; onSave: (b: Input_) => void }) {
  const { t } = useTranslation("git");
  const [appId, setAppId] = useState(cfg.app_id);
  const [slug, setSlug] = useState(cfg.slug);
  const [key, setKey] = useState("");
  const [secret, setSecret] = useState("");
  const [clientId, setClientId] = useState(cfg.client_id);
  const [clientSecret, setClientSecret] = useState("");

  function submit(e: FormEvent) {
    e.preventDefault();
    onSave({
      app_id: appId.trim(),
      slug: slug.trim(),
      ...(clientId.trim() !== cfg.client_id ? { client_id: clientId.trim() } : {}),
      ...(key ? { private_key: key } : {}),
      ...(secret ? { webhook_secret: secret } : {}),
      ...(clientSecret ? { client_secret: clientSecret } : {}),
    });
  }

  return (
    <SectionCard title={t("githubApp.title")} description={t("githubApp.description")}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="gha-app-id">{t("githubApp.appId")}</Label>
            <Input id="gha-app-id" value={appId} onChange={(e) => setAppId(e.target.value)} inputMode="numeric" required />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="gha-slug">{t("githubApp.slug")}</Label>
            <Input id="gha-slug" value={slug} onChange={(e) => setSlug(e.target.value)} required />
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-2">
            <Label htmlFor="gha-key">{t("githubApp.privateKey")}</Label>
            {cfg.has_private_key && <Badge variant="success">{t("githubApp.set")}</Badge>}
          </div>
          <textarea
            id="gha-key"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            rows={4}
            autoComplete="off"
            spellCheck={false}
            placeholder={cfg.has_private_key ? t("githubApp.keepHint") : "-----BEGIN PRIVATE KEY-----"}
            className="w-full rounded-md border border-border bg-surface px-3 py-2 font-mono text-xs"
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-2">
            <Label htmlFor="gha-secret">{t("githubApp.webhookSecret")}</Label>
            {cfg.has_webhook_secret && <Badge variant="success">{t("githubApp.set")}</Badge>}
          </div>
          <Input id="gha-secret" type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={cfg.has_webhook_secret ? t("githubApp.keepHint") : ""} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="gha-client-id">{t("githubApp.clientId")}</Label>
            <Input id="gha-client-id" value={clientId} onChange={(e) => setClientId(e.target.value)} autoComplete="off" />
          </div>
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2">
              <Label htmlFor="gha-client-secret">{t("githubApp.clientSecret")}</Label>
              {cfg.has_client_secret && <Badge variant="success">{t("githubApp.set")}</Badge>}
            </div>
            <Input id="gha-client-secret" type="password" autoComplete="off" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} placeholder={cfg.has_client_secret ? t("githubApp.keepHint") : ""} />
          </div>
        </div>
        <div>
          <Button type="submit" disabled={pending}>{t("githubApp.save")}</Button>
        </div>
      </form>
    </SectionCard>
  );
}
