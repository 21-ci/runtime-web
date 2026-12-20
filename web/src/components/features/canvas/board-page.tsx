import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { QueryError } from "@/components/features/empty/query-error";
import { useBranches } from "@/components/features/branches/use-branches";
import { useSwitchHistory, useVersions } from "@/components/features/deployments/use-versions";
import { useGraph } from "@/components/features/insights/hooks";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { NativeSelect } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { useApps } from "@/hooks/orgs";

import { Canvas, type CanvasEdge, type CanvasNode } from "./canvas";
import { place } from "./layout";

type Mode = "projects" | "services" | "code";

// BoardPage: three boards over one pan/zoom canvas. Projects and Services are drawn from the services' call
// allow-lists (who may call whom); Code is an app's versions, deploys and branches.
export function BoardPage({ org }: { org: string }) {
  const { t } = useTranslation("insights");
  const [mode, setMode] = useState<Mode>("projects");
  return (
    <div className="flex flex-col gap-4">
      <Segmented
        label={t("board.mode")}
        value={mode}
        onChange={setMode}
        options={[{ value: "projects", label: t("board.projects") }, { value: "services", label: t("board.services") }, { value: "code", label: t("board.code") }]}
      />
      {mode === "code" ? <CodeBoard org={org} /> : <ArchBoard org={org} mode={mode} />}
    </div>
  );
}

const W = 200, H = 64;

function ArchBoard({ org, mode }: { org: string; mode: "projects" | "services" }) {
  const { t } = useTranslation("insights");
  const g = useGraph(org);
  const [project, setProject] = useState("");
  const data = g.data;
  const scope = project || data?.projects[0]?.slug || "";

  const board = useMemo(() => {
    if (!data) return { nodes: [] as CanvasNode[], edges: [] as CanvasEdge[] };
    if (mode === "projects") {
      const ids = data.projects.map((p) => p.slug);
      const pos = place(ids, data.project_edges, W, H);
      const nodes = data.projects.map((p): CanvasNode => ({
        id: p.slug, w: W, h: H, ...(pos.get(p.slug) ?? { x: 0, y: 0 }),
        content: <div className="flex h-full flex-col justify-center"><div className="truncate font-medium">{p.slug}</div><div className="text-xs text-muted">{t("board.serviceCount", { count: p.services })}</div></div>,
      }));
      const edges = data.project_edges.map((e): CanvasEdge => ({ id: `${e.from}>${e.to}`, from: e.from, to: e.to, label: String(e.count) }));
      return { nodes, edges };
    }
    const svcs = data.services.filter((s) => s.project === scope);
    const ids = svcs.map((s) => s.id);
    const links = data.service_edges.filter((e) => ids.includes(e.from) && ids.includes(e.to));
    const pos = place(ids, links, W, H);
    const nodes = svcs.map((s): CanvasNode => ({
      id: s.id, w: W, h: H, ...(pos.get(s.id) ?? { x: 0, y: 0 }), tone: s.status === "ready" || s.status === "running" ? "default" : "danger",
      content: (
        <div className="flex h-full flex-col justify-center">
          <div className="truncate font-medium">{s.name ?? s.slug}</div>
          <div className="flex items-center gap-1.5 text-xs text-muted"><span>{s.environment}</span>{s.live_version != null ? <Badge variant="outline">v{s.live_version}</Badge> : null}</div>
        </div>
      ),
    }));
    const edges = links.map((e): CanvasEdge => ({ id: `${e.from}>${e.to}`, from: e.from, to: e.to, dashed: e.via === "env" }));
    return { nodes, edges };
  }, [data, mode, scope, t]);

  if (g.isPending) return <Skeleton className="h-80 w-full" />;
  if (g.isError) return <QueryError notFoundTitle={t("loadFailed")} error={g.error} onRetry={() => void g.refetch()} />;
  if (g.data.projects.length === 0) return <EmptyState title={t("board.empty")} description={t("board.emptyHint")} />;
  return (
    <>
      {mode === "services" ? (
        <label className="flex items-center gap-2 text-sm">
          {t("board.project")}
          <NativeSelect size="sm" value={scope} onChange={(e) => setProject(e.target.value)} className="w-48">
            {g.data.projects.map((p) => <option key={p.slug} value={p.slug}>{p.slug}</option>)}
          </NativeSelect>
        </label>
      ) : null}
      {board.edges.length === 0 ? <p className="text-sm text-muted">{t("board.noEdges")}</p> : null}
      <Canvas nodes={board.nodes} edges={board.edges} label={t(mode === "projects" ? "board.projects" : "board.services")} />
      {g.data.truncated ? <p className="text-xs text-muted">{t("board.truncated")}</p> : null}
    </>
  );
}

function CodeBoard({ org }: { org: string }) {
  const { t } = useTranslation("insights");
  const apps = useApps(org);
  const [pick, setPick] = useState("");
  const slug = pick || apps.data?.[0]?.slug || "";
  const versions = useVersions(org, slug);
  const switches = useSwitchHistory(org, slug);
  const branches = useBranches(org, slug);

  const board = useMemo(() => {
    const vs = [...(versions.data ?? [])].sort((a, b) => a.version - b.version);
    const nodes: CanvasNode[] = [];
    const edges: CanvasEdge[] = [];
    const X = 170;
    vs.forEach((v, i) => {
      const git = (v.meta as { git?: { sha?: string; ref?: string } } | undefined)?.git;
      nodes.push({
        id: `v${v.version}`, x: i * X, y: 0, w: 140, h: 64, tone: v.live ? "accent" : v.build_state === "failed" ? "danger" : "default",
        content: (
          <div className="flex h-full flex-col justify-center">
            <div className="flex items-center gap-1.5 font-medium">v{v.version}{v.live ? <Badge variant="success">{t("code.live")}</Badge> : null}</div>
            <div className="truncate text-xs text-muted">{git?.sha ? git.sha.slice(0, 7) : v.build_state}{v.author ? ` · ${v.author.name}` : ""}</div>
          </div>
        ),
      });
      if (i > 0) edges.push({ id: `e${v.version}`, from: `v${(vs[i - 1] as { version: number }).version}`, to: `v${v.version}` });
    });
    const stack = new Map<number, number>();
    (switches.data ?? []).forEach((s, i) => {
      if (s.to_version == null || !vs.some((v) => v.version === s.to_version)) return;
      const n = (stack.get(s.to_version) ?? 0) + 1;
      stack.set(s.to_version, n);
      const x = vs.findIndex((v) => v.version === s.to_version) * X;
      nodes.push({
        id: `s${i}`, x, y: 40 + n * 90, w: 140, h: 56, tone: s.state === "failed" ? "danger" : "default",
        content: <div className="flex h-full flex-col justify-center"><div className="font-medium">{t(`code.${s.kind}`)}</div><div className="truncate text-xs text-muted">{s.from_version != null ? `v${s.from_version} → ` : ""}v{s.to_version} · {s.state}</div></div>,
      });
      edges.push({ id: `se${i}`, from: n === 1 ? `v${s.to_version}` : `s${i - 1}`, to: `s${i}`, dashed: true });
    });
    const bx = vs.length * X + 40;
    (branches.data ?? []).forEach((b, i) => {
      nodes.push({
        id: `b${b.slug}`, x: bx, y: i * 80 - 8, w: 180, h: 64,
        content: <div className="flex h-full flex-col justify-center"><div className="truncate font-medium">{b.name}</div><div className="truncate text-xs text-muted">{b.slug}{b.live_version != null ? ` · v${b.live_version}` : ""}</div></div>,
      });
    });
    return { nodes, edges };
  }, [versions.data, switches.data, branches.data, t]);

  if (apps.isPending) return <Skeleton className="h-80 w-full" />;
  if (apps.isError) return <QueryError notFoundTitle={t("loadFailed")} error={apps.error} onRetry={() => void apps.refetch()} />;
  if (apps.data.length === 0) return <EmptyState title={t("board.empty")} description={t("board.emptyHint")} />;
  return (
    <>
      <label className="flex items-center gap-2 text-sm">
        {t("code.app")}
        <NativeSelect size="sm" value={slug} onChange={(e) => setPick(e.target.value)} className="w-56">
          {apps.data.map((a) => <option key={a.slug} value={a.slug}>{a.slug}</option>)}
        </NativeSelect>
      </label>
      {versions.isPending ? <Skeleton className="h-80 w-full" /> : versions.isError ? <QueryError notFoundTitle={t("loadFailed")} error={versions.error} onRetry={() => void versions.refetch()} /> : board.nodes.length === 0 ? (
        <EmptyState title={t("code.empty")} />
      ) : (
        <Canvas nodes={board.nodes} edges={board.edges} label={t("board.code")} />
      )}
      <p className="text-xs text-muted">{t("code.note")}</p>
    </>
  );
}
