import { AlertTriangle } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { QueryError } from "@/components/features/empty/query-error";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input, Switch } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SectionCard } from "@/components/ui/section-card";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/error-message";

import { NodesTable } from "./nodes-table";
import { usePlacements } from "./use-migrations";
import { Topology } from "./topology";
import { StartForms } from "./start-forms";
import {
  clusterApi,
  useClusterAction,
  useClusterEvents,
  useClusterNodes,
  useClusterView,
  type ClusterSettings,
  type ClusterView,
  type NodeView,
} from "./use-cluster";

function Toggle({ label, hint, checked, disabled, onChange }: { label: string; hint?: string; checked: boolean; disabled: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <Switch className="mt-1" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="font-medium">{label}</span>
        {hint ? <span className="block text-muted">{hint}</span> : null}
      </span>
    </label>
  );
}

function SettingsCard({ settings }: { settings: ClusterSettings }) {
  const { t } = useTranslation("cluster");
  const save = useClusterAction(clusterApi.settings, { success: t("settings.saved") });
  const [hb, setHb] = useState(String(settings.heartbeat_ms));
  const [el, setEl] = useState(String(settings.election_timeout_ms));
  const [error, setError] = useState<string | null>(null);
  const heartbeatUrl = `${window.location.origin}/v1/cluster/heartbeat`;

  function saveTiming() {
    const h = Number(hb);
    const e = Number(el);
    if (!Number.isInteger(h) || !Number.isInteger(e) || h < 100 || h > 10000 || e < h * 4 || e > 60000) return setError(t("settings.timingInvalid"));
    setError(null);
    save.mutate({ heartbeat_ms: h, election_timeout_ms: e });
  }

  return (
    <SectionCard title={t("settings.title")} description={t("settings.description")}>
      <div className="flex flex-col gap-4">
        <Toggle label={t("settings.exposeHeartbeat")} hint={t("settings.exposeHint")} checked={settings.expose_heartbeat} disabled={save.isPending} onChange={(v) => save.mutate({ expose_heartbeat: v })} />
        {settings.expose_heartbeat ? <code className="break-all rounded-md border border-line bg-field p-2 text-xs">{heartbeatUrl}</code> : null}
        <Toggle label={t("settings.autoFailover")} hint={t("settings.autoFailoverHint")} checked={settings.auto_failover} disabled={save.isPending} onChange={(v) => save.mutate({ auto_failover: v })} />
        <Toggle label={t("settings.autoFailback")} hint={t("settings.autoFailbackHint")} checked={settings.auto_failback} disabled={save.isPending} onChange={(v) => save.mutate({ auto_failback: v })} />
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="cl-hb">{t("settings.heartbeatMs")}</Label>
            <Input id="cl-hb" type="number" inputMode="numeric" value={hb} onChange={(e) => setHb(e.target.value)} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="cl-el">{t("settings.electionMs")}</Label>
            <Input id="cl-el" type="number" inputMode="numeric" value={el} onChange={(e) => setEl(e.target.value)} />
          </div>
        </div>
        {error ? <p role="alert" className="text-[13px] text-danger-text">{error}</p> : null}
        <div><Button variant="secondary" disabled={save.isPending} onClick={saveTiming}>{t("settings.saveTiming")}</Button></div>
      </div>
    </SectionCard>
  );
}

function StatusCard({ view, nodes }: { view: ClusterView; nodes: NodeView[] }) {
  const { t } = useTranslation("cluster");
  const [leaving, setLeaving] = useState(false);
  const leader = nodes.find((node) => node.id === view.leader_id);
  const leave = useClusterAction(() => clusterApi.leave(), { success: t("status.left"), onSuccess: () => setLeaving(false) });
  return (
    <SectionCard
      title={view.name ?? t("status.title")}
      description={t("status.description")}
      actions={<Button size="sm" variant="danger" onClick={() => setLeaving(true)}>{t("status.leave")}</Button>}
    >
      <div className="flex flex-col gap-3">
        {view.warning ? (
          <div role="status" className="flex items-start gap-2 rounded-md border border-line bg-tag-yellow-bg p-3 text-[13px] text-tag-yellow-text">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>{view.warning}</span>
          </div>
        ) : null}
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
          <div><dt className="text-muted">{t("status.leader")}</dt><dd className="break-all">{leader?.name || leader?.advertise_addr || "–"}</dd></div>
          <div><dt className="text-muted">{t("status.term")}</dt><dd>{view.term}</dd></div>
          <div><dt className="text-muted">{t("status.voters")}</dt><dd>{view.voters}</dd></div>
          <div>
            <dt className="text-muted">{t("status.quorum")}</dt>
            <dd><Badge dot variant={view.has_quorum ? "success" : "danger"}>{view.has_quorum ? t("status.quorumOk") : t("status.quorumLost")}</Badge></dd>
          </div>
        </dl>
      </div>
      <ConfirmDialog
        open={leaving}
        onOpenChange={setLeaving}
        title={t("leave.title")}
        description={<p>{t("leave.description")}</p>}
        confirmLabel={t("leave.confirm")}
        pending={leave.isPending}
        onConfirm={() => leave.mutate(undefined)}
      />
    </SectionCard>
  );
}

function Events({ enabled }: { enabled: boolean }) {
  const { t } = useTranslation("cluster");
  const q = useClusterEvents(enabled);
  return (
    <SectionCard title={t("events.title")}>
      {q.isError ? (
        <p role="alert" className="text-[13px] text-danger-text">{errorMessage(q.error)}</p>
      ) : !q.data || q.data.length === 0 ? (
        <p className="text-sm text-muted">{q.isPending ? "" : t("events.empty")}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line text-sm">
          {q.data.map((e) => (
            <li key={`${e.at_ms}:${e.kind}:${e.node_id ?? ""}`} className="flex flex-wrap items-baseline gap-x-3 py-1.5">
              <time className="text-xs text-muted" dateTime={new Date(e.at_ms).toISOString()}>{new Date(e.at_ms).toLocaleString()}</time>
              <span className="font-mono">{e.kind}</span>
              {e.node_id || e.kind === "leader.changed" ? <span className="break-all font-mono text-xs text-muted">{e.node_id ?? "–"}</span> : null}
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}

function ClusterMode({ view }: { view: ClusterView }) {
  const { t } = useTranslation("cluster");
  const nodes = useClusterNodes(true);
  const placements = usePlacements();
  return (
    <div className="flex flex-col gap-6">
      <StatusCard view={view} nodes={nodes.data ?? []} />
      {nodes.data ? <Topology nodes={nodes.data} placements={placements.data?.items ?? []} /> : null}
      {placements.isError ? <p role="alert" className="text-sm text-danger-text">{errorMessage(placements.error)}</p> : null}
      {nodes.isError ? (
        <QueryError error={nodes.error} onRetry={() => void nodes.refetch()} notFoundTitle={t("nodes.title")} />
      ) : nodes.isPending ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <NodesTable nodes={nodes.data} placements={placements.data?.items ?? []} leaderKnown={view.leader_id !== null} currentNodeId={view.node_id} />
      )}
      <SettingsCard key={JSON.stringify(view.settings)} settings={view.settings} />
      <Events enabled />
    </div>
  );
}

// ClusterSection is the multi-node cluster panel of the instance settings: create or join while the node
// runs alone, status / nodes / settings / events once it is a member.
export function ClusterSection() {
  const { t } = useTranslation("cluster");
  const q = useClusterView();
  if (q.isError) return <QueryError error={q.error} onRetry={() => void q.refetch()} notFoundTitle={t("title")} />;
  if (q.isPending) return <Skeleton className="h-48 w-full" />;
  return q.data.mode === "cluster" ? <ClusterMode view={q.data} /> : <StartForms />;
}
