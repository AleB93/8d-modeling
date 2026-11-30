import type { Scene, SNode } from './types';
import { layerPages, pageLayers, pagesOf } from './pages';

// Auto-layout ("Tidy up"): one function arranges both views, since 2D and 3D share the same x/y.
//
//  1. Rank boxes by request depth: longest path from the entry points, ignoring the arrows that close a
//     cycle (responses, retries), so a loop doesn't flatten everything into one row. Entry points that
//     only call deep boxes sit just above them instead of at the very top.
//  2. Each floor becomes a block of rows (top floor first), so floors never overlap in 2D and stack in 3D.
//  3. Rows are ordered by repeated barycenter sweeps (each box moves toward the average position of its
//     neighbours, top-down then bottom-up), which removes most arrow crossings.
//  4. Boxes keep their zones: every zone gets its own column, so zones never overlap, and is then
//     resized around its boxes. Text inside a zone moves with it; free text and empty zones stay put.

export interface LayoutOptions {
  /** Only this page (id). Default: every page. */
  page?: string;
  /** Only these floors (ids). Other floors keep their boxes where they are. */
  layers?: Set<string>;
}

const GAP_X = 70; // between boxes in a row
const COL_GAP = 90; // between zone columns
const ROW_GAP = 80; // between rows (on top of the tallest box)
const ROW_H = 170; // minimum row pitch, so rows line up across pages
const FLOOR_GAP = 140; // between floors
const PAD = 30; // zone padding
const PAD_TOP = 46; // zone padding above its boxes (room for the title)
const SWEEPS = 6;

const isBox = (n: SNode) => n.kind !== 'zone' && n.kind !== 'text';
const cx = (n: SNode) => n.x + n.w / 2;
const cy = (n: SNode) => n.y + n.h / 2;
const inside = (z: SNode, n: SNode) => cx(n) >= z.x && cx(n) <= z.x + z.w && cy(n) >= z.y && cy(n) <= z.y + z.h;

export function autoLayout(s: Scene, opts: LayoutOptions = {}) {
  const lp = layerPages(s);
  for (const page of pagesOf(s)) {
    if (opts.page && page.id !== opts.page) continue;
    const all = Object.values(s.nodes).filter((n) => lp.get(n.layer) === page.id);
    layoutPage(s, all, pageLayers(s, page.id).map((l) => l.id), opts.layers);
  }
}

function layoutPage(s: Scene, all: SNode[], layers: string[], only?: Set<string>) {
  const boxes = all.filter(isBox).sort((a, b) => a.y - b.y || a.x - b.x);
  if (!boxes.length) return;
  const zones = all.filter((n) => n.kind === 'zone');
  const ids = new Set(boxes.map((n) => n.id));

  // ---- zones each box sits in (same floor), outermost first
  const chain = new Map<string, SNode[]>();
  for (const n of boxes) {
    chain.set(n.id, zones.filter((z) => z.layer === n.layer && inside(z, n)).sort((a, b) => b.w * b.h - a.w * a.h));
  }
  const zoneOf = new Map<string, SNode | undefined>(); // text → innermost zone holding it
  for (const t of all.filter((n) => n.kind === 'text')) {
    zoneOf.set(t.id, zones.filter((z) => z.layer === t.layer && inside(z, t)).sort((a, b) => a.w * a.h - b.w * b.h)[0]);
  }
  const zoneBefore = new Map(zones.map((z) => [z.id, { x: z.x, y: z.y }]));

  // ---- graph
  const outs = new Map<string, string[]>(boxes.map((n) => [n.id, []]));
  const nbrs = new Map<string, Set<string>>(boxes.map((n) => [n.id, new Set()]));
  for (const e of Object.values(s.edges)) {
    if (!ids.has(e.from) || !ids.has(e.to) || e.from === e.to) continue;
    outs.get(e.from)!.push(e.to);
    nbrs.get(e.from)!.add(e.to);
    nbrs.get(e.to)!.add(e.from);
  }

  // ---- 1. ranks
  const rank = rankNodes(boxes, outs);

  // ---- 2. rows: per floor, top floor first
  type Row = { layer: string; nodes: SNode[] };
  const rows: Row[] = [];
  const floorRows = new Map<string, Row[]>();
  for (const layer of [...layers].reverse()) {
    const ln = boxes.filter((n) => n.layer === layer);
    if (!ln.length) continue;
    const ranks = [...new Set(ln.map((n) => rank.get(n.id)!))].sort((a, b) => a - b);
    const fr = ranks.map((r) => ({ layer, nodes: ln.filter((n) => rank.get(n.id) === r).sort((a, b) => a.x - b.x) }));
    floorRows.set(layer, fr);
    rows.push(...fr);
  }

  // ---- 3. crossing reduction
  const rowOf = new Map<string, number>();
  rows.forEach((r, i) => r.nodes.forEach((n) => rowOf.set(n.id, i)));
  const pos = new Map<string, number>();
  const setPos = (r: Row) => r.nodes.forEach((n, i) => pos.set(n.id, i - (r.nodes.length - 1) / 2));
  rows.forEach(setPos);
  const sweep = (i: number, above: boolean) => {
    const r = rows[i];
    const bary = new Map<string, number>();
    for (const n of r.nodes) {
      const ps = [...nbrs.get(n.id)!].filter((m) => (above ? rowOf.get(m)! < i : rowOf.get(m)! > i)).map((m) => pos.get(m)!);
      bary.set(n.id, ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : pos.get(n.id)!);
    }
    r.nodes.sort((a, b) => bary.get(a.id)! - bary.get(b.id)! || pos.get(a.id)! - pos.get(b.id)!);
    setPos(r);
  };
  for (let k = 0; k < SWEEPS; k++) {
    for (let i = 1; i < rows.length; i++) sweep(i, true);
    for (let i = rows.length - 2; i >= 0; i--) sweep(i, false);
  }

  // ---- 4. place each floor: zone columns side by side, rows stacked
  let y = 0;
  for (const layer of [...layers].reverse()) {
    const fr = floorRows.get(layer);
    if (!fr) continue;
    const rowH = fr.map((r) => Math.max(ROW_H, Math.max(...r.nodes.map((n) => n.h)) + ROW_GAP));
    const floorH = rowH.reduce((a, b) => a + b, 0) - ROW_GAP;
    if (only && !only.has(layer)) { y += floorH + FLOOR_GAP; continue; }

    // groups: boxes sharing the same chain of zones; ordered by their zones' average position, outer first
    const key = (z: string, members: SNode[]) => members.reduce((a, n) => a + pos.get(n.id)!, 0) / members.length + (z ? 0 : 1e-6);
    const floorBoxes = fr.flatMap((r) => r.nodes);
    const zoneKey = new Map<string, number>();
    for (const z of zones) {
      const m = floorBoxes.filter((n) => chain.get(n.id)!.includes(z));
      if (m.length) zoneKey.set(z.id, key(z.id, m));
    }
    const gid = (n: SNode) => chain.get(n.id)!.map((z) => z.id).join('/');
    const groups = new Map<string, { path: SNode[]; members: SNode[] }>();
    for (const n of floorBoxes) {
      const g = groups.get(gid(n)) ?? groups.set(gid(n), { path: chain.get(n.id)!, members: [] }).get(gid(n))!;
      g.members.push(n);
    }
    const sortKey = (g: { path: SNode[]; members: SNode[] }) => [...g.path.map((z) => zoneKey.get(z.id)!), key('', g.members)];
    const ordered = [...groups.values()].sort((a, b) => {
      const ka = sortKey(a), kb = sortKey(b);
      for (let i = 0; i < Math.min(ka.length, kb.length); i++) if (ka[i] !== kb[i]) return ka[i] - kb[i];
      return ka.length - kb.length;
    });

    // column widths and x, with room for zone padding wherever a zone starts or ends
    const rowWidth = (ns: SNode[]) => ns.reduce((a, n) => a + n.w, 0) + GAP_X * Math.max(0, ns.length - 1);
    let x = 0;
    let prev: SNode[] = [];
    const cols = ordered.map((g, i) => {
      const shared = commonPrefix(prev, g.path);
      const closing = prev.length - shared, opening = g.path.length - shared;
      x += (i ? COL_GAP : 0) + PAD * (closing + opening);
      const w = Math.max(...fr.map((r) => rowWidth(r.nodes.filter((n) => gid(n) === gid(g.members[0])))));
      const c = { g, x0: x, w };
      x += w;
      prev = g.path;
      return c;
    });
    x += PAD * prev.length;
    const shift = -Math.round(x / 2);

    let ry = y;
    fr.forEach((r, ri) => {
      for (const c of cols) {
        const ns = r.nodes.filter((n) => gid(n) === gid(c.g.members[0]));
        let nx = c.x0 + (c.w - rowWidth(ns)) / 2;
        for (const n of ns) {
          n.x = Math.round(nx + shift);
          n.y = Math.round(ry + (rowH[ri] - ROW_GAP - n.h) / 2);
          nx += n.w + GAP_X;
        }
      }
      ry += rowH[ri];
    });
    y += floorH + FLOOR_GAP;
  }

  // ---- zones wrap their boxes (inner zones first), text inside a zone moves with it
  for (const z of [...zones].sort((a, b) => a.w * a.h - b.w * b.h)) {
    if (only && !only.has(z.layer)) continue;
    const members = boxes.filter((n) => chain.get(n.id)!.includes(z));
    if (!members.length) continue;
    const inner = zones.filter((o) => o !== z && members.some((n) => chain.get(n.id)!.includes(o)) && o.w * o.h < z.w * z.h);
    const parts = [...members, ...inner];
    const x0 = Math.min(...parts.map((n) => n.x)), y0 = Math.min(...parts.map((n) => n.y));
    const x1 = Math.max(...parts.map((n) => n.x + n.w)), y1 = Math.max(...parts.map((n) => n.y + n.h));
    z.x = x0 - PAD; z.y = y0 - PAD_TOP; z.w = x1 - x0 + 2 * PAD; z.h = y1 - y0 + PAD + PAD_TOP;
  }
  for (const [tid, z] of zoneOf) {
    const t = s.nodes[tid], b = z && zoneBefore.get(z.id);
    if (!t || !z || !b || (only && !only.has(t.layer))) continue;
    t.x += z.x - b.x; t.y += z.y - b.y;
  }
}

function commonPrefix(a: SNode[], b: SNode[]) {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

/** Longest-path ranks over the graph minus the arrows that close a cycle (found by DFS from entry points). */
function rankNodes(boxes: SNode[], outs: Map<string, string[]>): Map<string, number> {
  const indeg = new Map<string, number>(boxes.map((n) => [n.id, 0]));
  for (const ts of outs.values()) for (const t of ts) indeg.set(t, indeg.get(t)! + 1);
  // DFS, entry points first, marking back edges. In a pure cycle (e.g. request + response arrows) start
  // from clients, then from boxes that call more than they're called.
  const state = new Map<string, number>(); // 1 = on stack, 2 = done
  const back = new Set<string>();
  const bias = (n: SNode) => (indeg.get(n.id) === 0 ? -2e9 : n.kind === 'client' ? -1e9 : 0) + indeg.get(n.id)! - outs.get(n.id)!.length;
  const starts = boxes.map((n, i) => ({ n, i })).sort((a, b) => bias(a.n) - bias(b.n) || a.i - b.i).map((x) => x.n);
  for (const st of starts) {
    if (state.has(st.id)) continue;
    const stack: [string, number][] = [[st.id, 0]];
    state.set(st.id, 1);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const ts = outs.get(top[0])!;
      if (top[1] >= ts.length) { state.set(top[0], 2); stack.pop(); continue; }
      const t = ts[top[1]++];
      const k = state.get(t);
      if (k === 1) back.add(top[0] + '>' + t);
      else if (!k) { state.set(t, 1); stack.push([t, 0]); }
    }
  }
  const dag = new Map<string, string[]>();
  const din = new Map<string, number>(boxes.map((n) => [n.id, 0]));
  for (const [f, ts] of outs) {
    const keep = [...new Set(ts.filter((t) => !back.has(f + '>' + t)))];
    dag.set(f, keep);
    for (const t of keep) din.set(t, din.get(t)! + 1);
  }
  const rank = new Map<string, number>();
  const q = boxes.filter((n) => din.get(n.id) === 0).map((n) => n.id);
  for (const id of q) rank.set(id, 0);
  const topo: string[] = [];
  while (q.length) {
    const id = q.shift()!;
    topo.push(id);
    for (const t of dag.get(id)!) {
      rank.set(t, Math.max(rank.get(t) ?? 0, rank.get(id)! + 1));
      din.set(t, din.get(t)! - 1);
      if (din.get(t) === 0) q.push(t);
    }
  }
  // entry points that only call deep boxes sit right above them
  for (const id of [...topo].reverse()) {
    const ts = dag.get(id)!;
    if (ts.length && indeg.get(id) === 0) {
      rank.set(id, Math.max(rank.get(id)!, Math.min(...ts.map((t) => rank.get(t)!)) - 1));
    }
  }
  return rank;
}
