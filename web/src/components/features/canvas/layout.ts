// Layered left-to-right layout: a node sits one column right of the furthest node that points at it. Cycles are cut by
// bounding the relaxation, so a call loop between services still draws.
export type Link = { from: string; to: string };

export function layers(ids: readonly string[], links: readonly Link[]): Map<string, number> {
  const depth = new Map(ids.map((id) => [id, 0]));
  for (let pass = 0; pass < ids.length; pass++) {
    let changed = false;
    for (const l of links) {
      const a = depth.get(l.from), b = depth.get(l.to);
      if (a === undefined || b === undefined || l.from === l.to) continue;
      if (b < a + 1 && a + 1 < ids.length) {
        depth.set(l.to, a + 1);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return depth;
}

export function place(ids: readonly string[], links: readonly Link[], w: number, h: number, gapX = 90, gapY = 28): Map<string, { x: number; y: number }> {
  const depth = layers(ids, links);
  const rows = new Map<number, number>();
  const out = new Map<string, { x: number; y: number }>();
  for (const id of [...ids].sort()) {
    const d = depth.get(id) ?? 0;
    const row = rows.get(d) ?? 0;
    rows.set(d, row + 1);
    out.set(id, { x: d * (w + gapX), y: row * (h + gapY) });
  }
  return out;
}
