import { Crown } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SectionCard } from "@/components/ui/section-card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { errorMessage } from "@/lib/error-message";

import { AddNodeDialog } from "./add-node-dialog";
import { clusterApi, useClusterAction, type NodeView } from "./use-cluster";

import type { ServicePlacement } from "./use-migrations";
const STATE_DOT: Record<string, "success" | "warning" | "danger" | "default"> = {
  up: "success",
  suspect: "warning",
  down: "danger",
};

function NodeRow({ node, placements, leaderKnown, currentNodeId, mobile = false, onPromote, onRemove }: { node: NodeView; placements: ServicePlacement[]; leaderKnown: boolean; currentNodeId: string; mobile?: boolean; onPromote: () => void; onRemove: () => void }) {
  const { t } = useTranslation("cluster");
  const [priority, setPriority] = useState(String(node.priority));
  const [error, setError] = useState<string | null>(null);
  const patch = useClusterAction((b: { priority?: number; drain?: boolean }) => clusterApi.patchNode(node.id, b), { success: t("nodes.saved") });
  const transfer = useClusterAction(() => clusterApi.transfer(node.id), { success: t("nodes.transferred") });
  const draining = node.state === "draining";

  function save() {
    if (!/^\d{1,3}$/.test(priority.trim()) || Number(priority) > 100) return setError(t("form.priorityInvalid"));
    setError(null);
    patch.mutate({ priority: Number(priority) });
  }

  // Runtime reports percentages on a 0–100 scale, not fractions.
  const pct = (v: number | null) => v === null ? "–" : v > 0 && v < 1 ? "<1%" : `${Math.round(v)}%`;
  const Row = mobile ? "li" : TableRow;
  const Cell = mobile ? "div" : TableCell;
  return (
    <Row aria-label={mobile ? node.name : undefined} className={mobile ? "grid grid-cols-2 gap-3 rounded-lg border border-line p-4 [&>div]:min-w-0 [&>div:first-child]:col-span-2 [&>div:last-child]:col-span-2" : undefined}>
      <Cell>
        <span className="inline-flex max-w-full flex-wrap items-center gap-1.5 break-all font-medium">
          {node.is_leader ? <Crown role="img" aria-label={t("nodes.leader")} className="size-4 text-accent" /> : null}
          {node.name}
          {node.id === currentNodeId ? <Badge>{t("nodes.thisNode")}</Badge> : null}
        </span>
        <span className="block break-all font-mono text-xs text-muted">{node.advertise_addr}</span>
      </Cell>
      <Cell>{mobile ? <p className="mb-1 text-xs text-muted">{t("nodes.role")}</p> : null}<Badge variant={node.role === "witness" ? "purple" : node.role === "replica" ? "blue" : "default"}>{t(`role.${node.role}`)}</Badge></Cell>
      <Cell>{mobile ? <p className="mb-1 text-xs text-muted">{t("nodes.state")}</p> : null}<Badge dot variant={STATE_DOT[node.state] ?? "default"}>{t(`state.${node.state}`, { defaultValue: node.state })}</Badge></Cell>
      <Cell>
        {mobile ? <p className="mb-1 text-xs text-muted">{t("nodes.priority")}</p> : null}
        <div className="flex flex-col gap-1">
          <Input
            aria-label={t("nodes.priority")}
            type="number"
            inputMode="numeric"
            min={0}
            max={100}
            className="h-8 w-20"
            value={priority}
            onChange={(e) => setPriority(e.target.value)}
          />
          {error ? <span role="alert" className="text-xs text-danger-text">{error}</span> : null}
        </div>
      </Cell>
      <Cell>{mobile ? <p className="mb-1 text-xs text-muted">{t("nodes.weight")}</p> : null}{node.weight}</Cell>
      <Cell className="whitespace-nowrap">{mobile ? <p className="mb-1 text-xs text-muted">{t("nodes.lag")}</p> : null}{node.repl_lag_secs === null ? "–" : `${node.repl_lag_secs.toFixed(1)}s`}</Cell>
      <Cell className="whitespace-nowrap">{mobile ? <p className="mb-1 text-xs text-muted">{t("nodes.load")}</p> : null}{pct(node.cpu_pct)} / {pct(node.mem_pct)}</Cell>
      <Cell>{mobile ? <p className="mb-1 text-xs text-muted">{t("placement.counts")}</p> : null}{placements.filter((p) => p.primary === node.id).length} / {placements.filter((p) => p.standbys.some((s) => s.node === node.id)).length}</Cell>
      <Cell>
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" disabled={patch.isPending || String(node.priority) === priority.trim()} onClick={save}>{t("nodes.save")}</Button>
          {node.role !== "witness" ? (
            <Button size="sm" variant="secondary" disabled={patch.isPending} onClick={() => patch.mutate({ drain: !draining })}>
              {draining ? t("nodes.undrain") : t("nodes.drain")}
            </Button>
          ) : null}
          {!node.is_leader && node.role === "voter" ? (
            <>
              <Button size="sm" variant="secondary" disabled={transfer.isPending || !leaderKnown} onClick={() => transfer.mutate(undefined)}>{t("nodes.makeLeader")}</Button>
              <Button size="sm" variant="danger" onClick={onPromote}>{t("nodes.forcePromote")}</Button>
            </>
          ) : null}
          {!node.is_leader ? <Button size="sm" variant="danger" onClick={onRemove}>{t("nodes.remove")}</Button> : null}
        </div>
      </Cell>
    </Row>
  );
}

function PromoteDialog({ node, onClose }: { node: NodeView | null; onClose: () => void }) {
  const { t } = useTranslation("cluster");
  const [typed, setTyped] = useState("");
  const expected = node ? `PROMOTE ${node.id}` : "";
  const promote = useClusterAction((id: string) => clusterApi.promote(id, expected), { success: t("promote.done"), onSuccess: close });
  function close() {
    setTyped("");
    onClose();
  }
  return (
    <Dialog open={node !== null} onOpenChange={(o) => !o && close()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("promote.title")}</DialogTitle>
          <DialogDescription>{t("promote.description", { name: node?.name ?? "" })}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="cl-promote-confirm">{t("promote.type", { value: expected })}</Label>
          <Input id="cl-promote-confirm" value={typed} autoComplete="off" spellCheck={false} onChange={(e) => setTyped(e.target.value)} />
        </div>
        <DialogFooter>
          <Button variant="secondary" onClick={close}>{t("cancel")}</Button>
          <Button variant="danger-solid" disabled={!node || typed !== expected || promote.isPending} onClick={() => node && promote.mutate(node.id)}>
            {t("promote.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function NodesTable({ nodes, placements = [], leaderKnown, currentNodeId }: { nodes: NodeView[]; placements?: ServicePlacement[]; leaderKnown: boolean; currentNodeId: string }) {
  const { t } = useTranslation("cluster");
  const [promoting, setPromoting] = useState<NodeView | null>(null);
  const [removing, setRemoving] = useState<NodeView | null>(null);
  const remove = useClusterAction((id: string) => clusterApi.removeNode(id), { success: t("nodes.removed"), onSuccess: () => setRemoving(null) });

  return (
    <SectionCard title={t("nodes.title")} actions={<AddNodeDialog />} flush>
      <ul aria-label={t("nodes.title")} className="grid gap-3 p-4 lg:hidden">
        {nodes.map((n) => (
          <NodeRow key={`${n.id}:${n.priority}`} mobile node={n} placements={placements} currentNodeId={currentNodeId} leaderKnown={leaderKnown} onPromote={() => setPromoting(n)} onRemove={() => setRemoving(n)} />
        ))}
      </ul>
      <div className="hidden lg:block">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t("nodes.node")}</TableHead>
            <TableHead>{t("nodes.role")}</TableHead>
            <TableHead>{t("nodes.state")}</TableHead>
            <TableHead>{t("nodes.priority")}</TableHead>
            <TableHead>{t("nodes.weight")}</TableHead>
            <TableHead>{t("nodes.lag")}</TableHead>
            <TableHead>{t("nodes.load")}</TableHead>
            <TableHead>{t("placement.counts")}</TableHead>
            <TableHead>{t("nodes.actions")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {nodes.map((n) => (
            <NodeRow key={`${n.id}:${n.priority}`} node={n} placements={placements} currentNodeId={currentNodeId} leaderKnown={leaderKnown} onPromote={() => setPromoting(n)} onRemove={() => setRemoving(n)} />
          ))}
        </TableBody>
      </Table>
      </div>
      <PromoteDialog node={promoting} onClose={() => setPromoting(null)} />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={t("remove.title")}
        description={<p>{t("remove.description", { name: removing?.name ?? "" })}</p>}
        confirmLabel={t("remove.confirm")}
        pending={remove.isPending}
        error={remove.error ? errorMessage(remove.error) : undefined}
        onConfirm={() => removing && remove.mutate(removing.id)}
      />
    </SectionCard>
  );
}
