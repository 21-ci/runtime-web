import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Dependency, Finding } from "@/lib/vulns-api";
import { SEVERITY_RANK } from "@/lib/vulns-api";

import { depId } from "./dep-graph";

type Row = { dep: Dependency; finding: Finding };

export function FindingsList({
  items,
  selected,
  busy,
  onAck,
  onUnack,
}: {
  items: Dependency[];
  selected: string | null;
  busy: boolean;
  onAck: (id: string, until?: string) => void;
  onUnack: (id: string) => void;
}) {
  const { t } = useTranslation("dependencies");
  const [until, setUntil] = useState<Record<string, string>>({});
  const rows: Row[] = items
    .flatMap((dep) => dep.findings.map((finding) => ({ dep, finding })))
    .sort((a, b) => SEVERITY_RANK[b.finding.severity] - SEVERITY_RANK[a.finding.severity]);

  if (rows.length === 0) return <p className="text-sm text-muted-foreground">{t("findings.none")}</p>;

  return (
    <ul className="divide-y rounded-lg border bg-card">
      {rows.map(({ dep, finding: f }) => {
        const key = `${depId(dep)}:${f.id}`;
        return (
          <li key={key} className={`space-y-2 p-3 ${selected === depId(dep) ? "bg-muted/50" : ""}`} data-testid={`finding-${key}`}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded bg-destructive/10 px-1.5 py-0.5 text-xs font-medium uppercase text-destructive">
                {t(`severity.${f.severity}`)}
              </span>
              <span className="font-mono text-sm">{dep.name}@{dep.version || "?"}</span>
              {f.url ? (
                <a className="text-sm underline" href={f.url} target="_blank" rel="noreferrer">{f.id}</a>
              ) : (
                <span className="text-sm">{f.id}</span>
              )}
              {f.fixed_in && <span className="text-xs text-muted-foreground">{t("findings.fixedIn", { version: f.fixed_in })}</span>}
            </div>
            <p className="text-sm text-muted-foreground">{f.summary}</p>
            {f.acknowledged ? (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span>
                  {f.acknowledged.until
                    ? t("findings.ackedUntil", { by: f.acknowledged.by, date: new Date(f.acknowledged.until).toLocaleDateString() })
                    : t("findings.acked", { by: f.acknowledged.by })}
                </span>
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => onUnack(f.id)}>{t("findings.unack")}</Button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  type="date"
                  aria-label={t("findings.until")}
                  className="h-8 w-40"
                  value={until[key] ?? ""}
                  onChange={(e) => setUntil({ ...until, [key]: e.target.value })}
                />
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => onAck(f.id, until[key] ? new Date(`${until[key]}T23:59:59`).toISOString() : undefined)}
                >
                  {t("findings.ack")}
                </Button>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
