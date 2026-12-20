import { Loader2 } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Checkbox, Input, Switch } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SectionCard } from "@/components/ui/section-card";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/error-message";

import { useEngines, useUpdateEngine, type EngineUpdate, type EngineView } from "./engines-hooks";

const STATE_VARIANT = { active: "success", draining: "warning", disabled: "default" } as const;

// parseCores reads the limit field: a finite number of cores in [0, max] with at most two decimals
// (the node's granularity), else null.
function parseCores(text: string, max: number): number | null {
  if (text.trim() === "") return null;
  const n = Number(text);
  if (!Number.isFinite(n) || n < 0 || n > max) return null;
  return Math.round(n * 100) / 100 === n ? n : null;
}

// EnginesPanel is Instance → Runtime → Engines: per engine, a core limit and an on/off switch, set
// separately. Only instance admins reach it (the route and the API both enforce that).
export function EnginesPanel() {
  const { t } = useTranslation("admin");
  const query = useEngines();
  return (
    <SectionCard title={t("engines.title")} description={t("engines.description")}>
      {query.isPending ? (
        <Skeleton className="h-40 w-full" />
      ) : query.isError ? (
        <div role="alert" className="flex flex-col items-start gap-2 text-sm">
          <p>{errorMessage(query.error)}</p>
          <Button variant="secondary" onClick={() => void query.refetch()}>
            {t("engines.retry")}
          </Button>
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {query.data.engines.map((engine) => (
            <EngineCard key={engine.engine} engine={engine} hostCores={query.data.host_cores} />
          ))}
        </div>
      )}
    </SectionCard>
  );
}

type Pending = { body: EngineUpdate };

function EngineCard({ engine, hostCores }: { engine: EngineView; hostCores: number }) {
  const { t } = useTranslation("admin");
  const name = t(`engines.names.${engine.engine}`);
  const update = useUpdateEngine(engine.engine);
  const limitId = useId();
  const hintId = useId();
  const serverText = engine.cpu_cores === null ? "" : String(engine.cpu_cores);
  const [text, setText] = useState(serverText);
  const [unlimited, setUnlimited] = useState(engine.cpu_cores === null);
  const [confirm, setConfirm] = useState<Pending | null>(null);
  const [saved, setSaved] = useState<"limit" | "enabled" | null>(null);
  const [limitError, setLimitError] = useState<string | null>(null);

  const cores = unlimited ? null : parseCores(text, hostCores);
  const valid = unlimited || cores !== null;
  const dirty = unlimited ? engine.cpu_cores !== null : text !== serverText;
  const zero = !unlimited && cores === 0;
  const inert = !engine.available || update.isPending;
  const invalidText = !unlimited && text.trim() !== "" && cores === null;

  function send(body: EngineUpdate, kind: "limit" | "enabled", onDone?: () => void) {
    setSaved(null);
    setLimitError(null);
    update.mutate(body, {
      onSuccess: () => {
        setSaved(kind);
        onDone?.();
      },
      onError: (e) => {
        if (kind === "limit" && confirm === null) setLimitError(errorMessage(e));
      },
    });
  }
  function closeConfirm(open: boolean) {
    if (open || update.isPending) return;
    setConfirm(null);
    update.reset();
  }
  function saveLimit() {
    const body = { cpu_cores: cores };
    if (zero) {
      update.reset();
      setConfirm({ body });
    } else send(body, "limit");
  }
  function toggle(next: boolean) {
    if (!next) {
      update.reset();
      setConfirm({ body: { enabled: false } });
    } else send({ enabled: true }, "enabled");
  }

  return (
    <div role="group" aria-label={name} className="flex min-w-0 flex-col gap-4 rounded-lg border border-line p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">{name}</h3>
        <div className="flex flex-wrap gap-1.5">
          {engine.available ? (
            <Badge variant={STATE_VARIANT[engine.state]} dot>
              {t(`engines.state.${engine.state}`)}
            </Badge>
          ) : (
            <Badge variant="outline">{t("engines.unavailable")}</Badge>
          )}
        </div>
      </div>

      {engine.available ? (
        <p className="text-[13px] tabular-nums text-muted">{t("engines.inflight", { count: engine.inflight })}</p>
      ) : (
        <p className="text-[13px] text-muted">{t("engines.unavailableHint")}</p>
      )}

      <label className="flex items-start gap-2 text-sm">
        <Switch
          className="mt-0.5"
          checked={engine.enabled}
          disabled={inert}
          onChange={(e) => toggle(e.target.checked)}
          aria-label={t("engines.accept", { engine: name })}
        />
        <span>
          <span className="font-medium">{t("engines.accept", { engine: name })}</span>
          <span className="block text-muted">{t("engines.acceptHint")}</span>
        </span>
      </label>

      <div className="flex flex-col gap-2">
        <Label htmlFor={limitId}>{t("engines.limitLabel", { engine: name })}</Label>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id={limitId}
            type="number"
            inputMode="decimal"
            min={0}
            max={hostCores}
            step={0.01}
            className="w-28"
            value={unlimited ? "" : text}
            placeholder={unlimited ? "∞" : undefined}
            disabled={inert || unlimited}
            aria-describedby={hintId}
            aria-invalid={invalidText || undefined}
            onChange={(e) => {
              setText(e.target.value);
              setSaved(null);
              setLimitError(null);
            }}
          />
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={unlimited}
              disabled={inert}
              onChange={(e) => {
                setUnlimited(e.target.checked);
                setSaved(null);
                setLimitError(null);
              }}
            />
            {t("engines.noLimit")}
          </label>
          <Button variant="secondary" disabled={inert || !valid || !dirty} onClick={saveLimit}>
            {update.isPending && confirm === null ? <Loader2 aria-hidden className="size-4 animate-spin motion-reduce:animate-none" /> : null}
            {t("engines.saveLimit")}
          </Button>
        </div>
        <p id={hintId} className={invalidText ? "text-[13px] text-danger-text" : "text-[13px] text-muted"}>
          {invalidText
            ? t("engines.limitInvalid", { max: hostCores })
            : zero
              ? t("engines.zeroHint")
              : t("engines.limitHint", { max: hostCores })}
        </p>
        {limitError ? (
          <p role="alert" className="text-[13px] text-danger-text">
            {limitError}
          </p>
        ) : null}
        {saved ? (
          <p role="status" className="text-[13px] text-muted">
            {t(saved === "limit" ? "engines.limitSaved" : "engines.enabledSaved")}
          </p>
        ) : null}
      </div>

      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={closeConfirm}
        title={t("engines.confirmTitle", { engine: name })}
        description={
          <>
            <p>{t("engines.confirmBody")}</p>
            {engine.inflight > 0 ? <p className="font-medium">{t("engines.confirmInflight", { count: engine.inflight })}</p> : null}
          </>
        }
        confirmLabel={t("engines.confirmAction")}
        pending={update.isPending}
        error={update.error ? errorMessage(update.error) : undefined}
        onConfirm={() => {
          if (!confirm) return;
          send(confirm.body, "enabled" in confirm.body ? "enabled" : "limit", () => setConfirm(null));
        }}
      />
    </div>
  );
}
