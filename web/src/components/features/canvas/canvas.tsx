import { Maximize2, Minus, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type CanvasNode = { id: string; x: number; y: number; w: number; h: number; content: ReactNode; tone?: "default" | "accent" | "danger" };
export type CanvasEdge = { id: string; from: string; to: string; label?: string; dashed?: boolean };

type View = { x: number; y: number; k: number };
const MIN_K = 0.15;
const MAX_K = 2.5;
const MAP_W = 160;
const MAP_H = 100;
const PAD = 60;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function boundsOf(nodes: readonly CanvasNode[]) {
  if (nodes.length === 0) return { x: 0, y: 0, w: 1, h: 1 };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const n of nodes) {
    x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y); x1 = Math.max(x1, n.x + n.w); y1 = Math.max(y1, n.y + n.h);
  }
  return { x: x0 - PAD, y: y0 - PAD, w: x1 - x0 + PAD * 2, h: y1 - y0 + PAD * 2 };
}

// Canvas is a pannable, zoomable board: drag the background to pan, wheel or pinch-less +/- to zoom at the cursor,
// arrow keys to pan, the minimap to jump. Nodes are HTML so they stay selectable text; edges are one SVG layer.
export function Canvas({ nodes, edges, label, className }: { nodes: readonly CanvasNode[]; edges: readonly CanvasEdge[]; label: string; className?: string }) {
  const { t } = useTranslation("insights");
  const box = useRef<HTMLDivElement>(null);
  const [user, setUser] = useState<{ nodes: readonly CanvasNode[]; view: View } | null>(null);
  const [size, setSize] = useState({ w: 800, h: 480 });
  const drag = useRef<{ px: number; py: number; vx: number; vy: number } | null>(null);
  const bounds = useMemo(() => boundsOf(nodes), [nodes]);
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  // Until the user pans or zooms (or after the content changes) the board is fitted to the box.
  const fitted = useMemo<View>(() => {
    const k = clamp(Math.min(size.w / bounds.w, size.h / bounds.h), MIN_K, 1);
    return { k, x: (size.w - bounds.w * k) / 2 - bounds.x * k, y: (size.h - bounds.h * k) / 2 - bounds.y * k };
  }, [size, bounds]);
  const view = user && user.nodes === nodes ? user.view : fitted;
  const setView = useCallback(
    (f: (v: View) => View) => setUser((p) => ({ nodes, view: f(p && p.nodes === nodes ? p.view : fitted) })),
    [nodes, fitted],
  );
  const fit = () => setUser(null);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth || 800, h: el.clientHeight || 480 });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const zoomAt = useCallback((factor: number, cx: number, cy: number) => {
    setView((v) => {
      const k = clamp(v.k * factor, MIN_K, MAX_K);
      const r = k / v.k;
      return { k, x: cx - (cx - v.x) * r, y: cy - (cy - v.y) * r };
    });
  }, [setView]);

  // React attaches wheel listeners as passive; zooming has to prevent the page scroll.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) >= Math.abs(e.deltaX)) zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
      else setView((v) => ({ ...v, x: v.x - e.deltaX }));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomAt, setView]);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("[data-canvas-node],button,a")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { px: e.clientX, py: e.clientY, vx: view.x, vy: view.y };
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (d) setView((v) => ({ ...v, x: d.vx + e.clientX - d.px, y: d.vy + e.clientY - d.py }));
  };
  const onPointerUp = () => {
    drag.current = null;
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = 60;
    const move: Record<string, [number, number]> = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    const m = move[e.key];
    if (m) {
      e.preventDefault();
      setView((v) => ({ ...v, x: v.x + m[0], y: v.y + m[1] }));
    } else if (e.key === "+" || e.key === "=") zoomAt(1.2, size.w / 2, size.h / 2);
    else if (e.key === "-") zoomAt(1 / 1.2, size.w / 2, size.h / 2);
    else if (e.key === "0") fit();
  };

  // Minimap: the whole board scaled into MAP_W x MAP_H, with the visible window outlined.
  const ms = Math.min(MAP_W / bounds.w, MAP_H / bounds.h);
  const vw = size.w / view.k, vh = size.h / view.k;
  const vx = -view.x / view.k, vy = -view.y / view.k;
  const jump = (e: PointerEvent<SVGSVGElement>) => {
    if (e.type === "pointermove" && e.buttons !== 1) return;
    const r = e.currentTarget.getBoundingClientRect();
    const wx = bounds.x + (e.clientX - r.left) / ms, wy = bounds.y + (e.clientY - r.top) / ms;
    setView((v) => ({ ...v, x: size.w / 2 - wx * v.k, y: size.h / 2 - wy * v.k }));
  };

  return (
    <div
      ref={box}
      role="application"
      aria-label={label}
      aria-describedby="canvas-help"
      tabIndex={0}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      className={cn("relative h-[60vh] min-h-80 touch-none select-none overflow-hidden rounded-lg border border-line bg-surface-2 bg-[radial-gradient(var(--line)_1px,transparent_1px)] [background-size:20px_20px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus", "cursor-grab active:cursor-grabbing", className)}
    >
      <p id="canvas-help" className="sr-only">{t("canvas.help")}</p>
      <div className="absolute left-0 top-0 origin-top-left" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}>
        <svg className="pointer-events-none absolute left-0 top-0 overflow-visible" width="1" height="1" aria-hidden="true">
          <defs>
            <marker id="canvas-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0 L10 5 L0 10 z" className="fill-muted" />
            </marker>
          </defs>
          {edges.map((e) => {
            const a = byId.get(e.from), b = byId.get(e.to);
            if (!a || !b) return null;
            const x1 = a.x + a.w, y1 = a.y + a.h / 2, x2 = b.x, y2 = b.y + b.h / 2;
            const forward = x2 >= x1;
            const sx = forward ? x1 : a.x, tx = forward ? x2 : b.x + b.w;
            const dx = Math.max(40, Math.abs(tx - sx) / 2) * (forward ? 1 : -1);
            return (
              <g key={e.id}>
                <path d={`M${sx} ${y1} C${sx + dx} ${y1} ${tx - dx} ${y2} ${tx} ${y2}`} fill="none" strokeWidth="1.5" strokeDasharray={e.dashed ? "5 4" : undefined} markerEnd="url(#canvas-arrow)" className="stroke-muted" />
                {e.label ? <text x={(sx + tx) / 2} y={(y1 + y2) / 2 - 6} textAnchor="middle" className="fill-muted text-[11px]">{e.label}</text> : null}
              </g>
            );
          })}
        </svg>
        {nodes.map((n) => (
          <div
            key={n.id}
            data-canvas-node
            className={cn("absolute overflow-hidden rounded-lg border bg-surface p-2.5 text-sm shadow-card", n.tone === "accent" ? "border-accent" : n.tone === "danger" ? "border-danger" : "border-line-strong")}
            style={{ left: n.x, top: n.y, width: n.w, height: n.h }}
          >
            {n.content}
          </div>
        ))}
      </div>

      <div className="absolute left-2 top-2 flex flex-col gap-1">
        <Button size="icon-sm" variant="secondary" aria-label={t("canvas.zoomIn")} onClick={() => zoomAt(1.2, size.w / 2, size.h / 2)}><Plus /></Button>
        <Button size="icon-sm" variant="secondary" aria-label={t("canvas.zoomOut")} onClick={() => zoomAt(1 / 1.2, size.w / 2, size.h / 2)}><Minus /></Button>
        <Button size="icon-sm" variant="secondary" aria-label={t("canvas.fit")} onClick={fit}><Maximize2 /></Button>
      </div>
      <span className="absolute bottom-2 left-2 rounded-md bg-surface px-1.5 text-xs tabular-nums text-muted">{Math.round(view.k * 100)}%</span>

      <svg
        role="img"
        aria-label={t("canvas.minimap")}
        width={Math.max(20, bounds.w * ms)}
        height={Math.max(20, bounds.h * ms)}
        viewBox={`${bounds.x} ${bounds.y} ${bounds.w} ${bounds.h}`}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); jump(e); }}
        onPointerMove={jump}
        className="absolute bottom-2 right-2 cursor-pointer rounded-md border border-line-strong bg-surface shadow-card"
      >
        {nodes.map((n) => <rect key={n.id} x={n.x} y={n.y} width={n.w} height={n.h} rx="6" className="fill-muted/40" />)}
        <rect x={vx} y={vy} width={vw} height={vh} className="fill-accent/10 stroke-accent" strokeWidth={2 / ms} />
      </svg>
    </div>
  );
}
