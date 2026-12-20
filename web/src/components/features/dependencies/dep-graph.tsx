import { useTranslation } from "react-i18next";

import type { Dependency, Severity } from "@/lib/vulns-api";
import { worst } from "@/lib/vulns-api";

const COL_W = 200;
const ROW_H = 30;
const NODE_W = 170;
const PAD = 12;

const SEV_FILL: Record<Severity, string> = { low: "#d97706", medium: "#ea580c", high: "#dc2626", critical: "#991b1b" };

type Node = { id: string; dep?: Dependency; col: number; row: number };

function id(d: Dependency) {
  return `${d.name}@${d.version}`;
}

export function DepGraph({
  service,
  items,
  selected,
  onSelect,
}: {
  service: string;
  items: Dependency[];
  selected: string | null;
  onSelect: (depId: string) => void;
}) {
  const { t } = useTranslation("dependencies");
  const direct = items.filter((d) => d.direct);
  const transitive = items.filter((d) => !d.direct);
  const nodes: Node[] = [
    { id: "root", col: 0, row: 0 },
    ...direct.map((d, i) => ({ id: id(d), dep: d, col: 1, row: i })),
    ...transitive.map((d, i) => ({ id: id(d), dep: d, col: 2, row: i })),
  ];
  const rows = Math.max(1, direct.length, transitive.length);
  const height = rows * ROW_H + PAD * 2;
  const pos = new Map<string, { x: number; y: number }>();
  for (const n of nodes) {
    const y = n.col === 0 ? height / 2 : PAD + n.row * ROW_H + ROW_H / 2;
    pos.set(n.id, { x: PAD + n.col * COL_W, y });
  }
  const edges: Array<[string, string]> = [];
  for (const n of nodes) {
    if (!n.dep) continue;
    if (n.dep.direct) edges.push(["root", n.id]);
    for (const p of n.dep.parents) if (pos.has(p)) edges.push([p, n.id]);
  }
  const width = PAD * 2 + 2 * COL_W + NODE_W;

  return (
    <div className="overflow-auto rounded-lg border bg-card">
      <svg role="img" aria-label={t("graph.label")} width={width} height={height} className="text-xs">
        {edges.map(([a, b], i) => {
          const pa = pos.get(a)!;
          const pb = pos.get(b)!;
          const x1 = pa.x + NODE_W;
          return (
            <path
              key={i}
              d={`M${x1},${pa.y} C${x1 + 30},${pa.y} ${pb.x - 30},${pb.y} ${pb.x},${pb.y}`}
              fill="none"
              stroke="currentColor"
              className="text-muted-foreground/40"
            />
          );
        })}
        {nodes.map((n) => {
          const p = pos.get(n.id)!;
          const sev = n.dep ? worst(n.dep) : null;
          const isSel = selected === n.id;
          const label = n.dep ? `${n.dep.name}@${n.dep.version || "?"}` : service;
          return (
            <g
              key={n.id}
              transform={`translate(${p.x},${p.y - ROW_H / 2 + 3})`}
              className={n.dep ? "cursor-pointer" : undefined}
              onClick={n.dep ? () => onSelect(n.id) : undefined}
              data-testid={n.dep ? `dep-node-${n.id}` : "dep-root"}
            >
              <title>{sev ? `${label} — ${t(`severity.${sev}`)}` : label}</title>
              <rect
                width={NODE_W}
                height={ROW_H - 6}
                rx={6}
                fill={sev ? SEV_FILL[sev] : "currentColor"}
                className={sev ? undefined : n.dep ? "text-muted" : "text-primary"}
                stroke={isSel ? "currentColor" : "none"}
                strokeWidth={2}
              />
              <text x={8} y={(ROW_H - 6) / 2 + 4} fill={sev || !n.dep ? "#fff" : "currentColor"} className="select-none">
                {label.length > 24 ? `${label.slice(0, 23)}…` : label}
              </text>
              {sev && (
                <text x={NODE_W - 6} y={(ROW_H - 6) / 2 + 4} textAnchor="end" fill="#fff" fontSize={10}>
                  {t(`severity.${sev}`)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export { id as depId };
