import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { useAck, useDependencies, useRescan, useSavePolicy, isBlocking } from "@/lib/vulns-api";

import { DepGraph } from "./dep-graph";
import { FindingsList } from "./findings-list";
import { LockPolicy } from "./lock-policy";

export function DependenciesPage({ org, app }: { org: string; app: string }) {
  const { t } = useTranslation("dependencies");
  const q = useDependencies(org, app);
  const rescan = useRescan(org, app);
  const ack = useAck(org, app);
  const save = useSavePolicy(org, app);
  const [selected, setSelected] = useState<string | null>(null);

  if (q.isLoading) return <p className="text-sm text-muted-foreground">{t("loading")}</p>;
  if (q.isError || !q.data) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-destructive">
        <span>{t("error")}</span>
        <Button variant="secondary" onClick={() => void q.refetch()}>
          {t("retry")}
        </Button>
      </div>
    );
  }
  const { items, policy, scanned_at } = q.data;
  if (!scanned_at && items.length === 0) {
    return (
      <div className="flex flex-col items-start gap-3">
        <h1 className="text-lg font-semibold">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">{t("neverScanned")}</p>
        <Button disabled={rescan.isPending} onClick={() => rescan.mutate()}>
          {rescan.isPending ? t("rescanning") : t("scanNow")}
        </Button>
      </div>
    );
  }
  const blocked = isBlocking(items, policy);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold">{t("title")}</h1>
          <p className="text-xs text-muted-foreground">
            {scanned_at ? t("scannedAt", { date: new Date(scanned_at).toLocaleString() }) : t("neverScanned")}
          </p>
        </div>
        <Button variant="secondary" disabled={rescan.isPending} onClick={() => rescan.mutate()}>
          {rescan.isPending ? t("rescanning") : t("rescan")}
        </Button>
      </div>
      {blocked && (
        <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
          {t("blocked", { level: t(`severity.${policy.level}`) })}
        </div>
      )}
      <LockPolicy policy={policy} busy={save.isPending} onChange={(p) => save.mutate(p)} />
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
      ) : (
        <DepGraph service={app} items={items} selected={selected} onSelect={setSelected} />
      )}
      <FindingsList
        items={items}
        selected={selected}
        busy={ack.isPending}
        onAck={(id, until) => ack.mutate({ id, until })}
        onUnack={(id) => ack.mutate({ id, unack: true })}
      />
    </div>
  );
}
