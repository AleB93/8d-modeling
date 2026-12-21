// Custom node shapes: an outline the user or an agent defines as numbers, drawn in 2D and extruded in 3D.
// Shapes are data, never code, because scenes travel in share links and HTML exports.
import { NodeKind, Scene, ShapeDef, SNode, uid } from './types';

export const MAX_POINTS = 64;
const ROUND_SEGMENTS = 6;

type Pt = [number, number];

const r4 = (v: number) => Math.round(v * 1e4) / 1e4;

function toNum(v: unknown): number {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : NaN;
}

function toPoint(p: unknown): Pt | null {
  const [x, y] = Array.isArray(p) && p.length === 2 ? p : p && typeof p === 'object' && !Array.isArray(p) ? [(p as any).x, (p as any).y] : [];
  const nx = toNum(x), ny = toNum(y);
  return Number.isFinite(nx) && Number.isFinite(ny) ? [nx, ny] : null;
}

const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
const onSegment = (p: Pt, a: Pt, b: Pt) =>
  Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1]);

/** True if segments ab and cd share any point, touching and collinear overlap included. */
function segmentsMeet(a: Pt, b: Pt, c: Pt, d: Pt) {
  const d1 = cross(c, d, a), d2 = cross(c, d, b), d3 = cross(a, b, c), d4 = cross(a, b, d);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  return (d1 === 0 && onSegment(a, c, d)) || (d2 === 0 && onSegment(b, c, d)) || (d3 === 0 && onSegment(c, a, b)) || (d4 === 0 && onSegment(d, a, b));
}

function selfIntersects(p: Pt[]) {
  const n = p.length;
  for (let i = 0; i < n; i++) {
    const a = p[i], b = p[(i + 1) % n];
    for (let j = i + 1; j < n; j++) {
      const c = p[j], d = p[(j + 1) % n];
      const adjacent = j === i + 1 || (i === 0 && j === n - 1);
      if (!adjacent) { if (segmentsMeet(a, b, c, d)) return true; continue; }
      // neighbours share a corner; they only overlap when the outline folds straight back on itself
      const [shared, e1, e2] = j === i + 1 ? [b, a, d] : [a, b, c];
      if (cross(shared, e1, e2) === 0 && (e1[0] - shared[0]) * (e2[0] - shared[0]) + (e1[1] - shared[1]) * (e2[1] - shared[1]) > 0) return true;
    }
  }
  return false;
}

/**
 * A closed outline from `[x, y]` pairs or `{x, y}` objects, rescaled to fill the unit box (so it fills the
 * node's w × h). Throws a message an agent can act on when the outline can't be drawn or extruded.
 */
export function parseOutline(raw: unknown): Pt[] {
  if (!Array.isArray(raw)) throw new Error('points must be an array of [x, y] pairs');
  const pts: Pt[] = [];
  raw.forEach((p, i) => {
    const q = toPoint(p);
    if (!q) throw new Error(`point ${i + 1} must be [x, y] with finite numbers (got ${JSON.stringify(p) ?? String(p)})`);
    const last = pts[pts.length - 1];
    if (!last || last[0] !== q[0] || last[1] !== q[1]) pts.push(q);
  });
  if (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop();
  if (pts.length < 3) throw new Error('an outline needs at least 3 distinct points');
  if (pts.length > MAX_POINTS) throw new Error(`an outline can have at most ${MAX_POINTS} points (got ${pts.length})`);
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0, h = Math.max(...ys) - y0;
  const out = w > 0 && h > 0 ? pts.map(([x, y]): Pt => [r4((x - x0) / w), r4((y - y0) / h)]) : [];
  if (!out.length || out.every((p) => cross(out[0], out[1], p) === 0)) throw new Error('the outline has no area (its points are on one line)');
  if (selfIntersects(out)) throw new Error('the outline crosses itself; list the points in order around the shape');
  return out;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

function optional01(v: unknown, what: string): number | undefined {
  if (v == null) return undefined;
  const n = toNum(v);
  if (Number.isNaN(n)) throw new Error(`${what} must be a number from 0 to 1`);
  return clamp01(n);
}

export interface ShapeInput { name: string; points: unknown; round?: unknown; taper?: unknown }

/** A validated shape definition; throws a clear message on bad input. */
export function makeShape(input: ShapeInput, id = uid('s')): ShapeDef {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) throw new Error('a shape needs a name');
  const points = parseOutline(input.points);
  const round = optional01(input.round, 'round'), taper = optional01(input.taper, 'taper');
  return { id, name, points, ...(round ? { round } : {}), ...(taper != null && taper !== 1 ? { taper } : {}) };
}

/** A clean copy of a stored shape, or null when it can't be used (persistence drops it, never throws). */
export function cleanShape(raw: unknown): ShapeDef | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const s = raw as Record<string, unknown>;
  if (typeof s.id !== 'string' || !s.id) return null;
  try {
    return makeShape(s as unknown as ShapeInput, s.id);
  } catch {
    return null;
  }
}

/** A shape by id, or by name (case-insensitive). */
export function findShape(s: Scene, ref: string): ShapeDef | undefined {
  const shapes = s.shapes ?? [];
  return shapes.find((x) => x.id === ref) ?? shapes.find((x) => x.name.toLowerCase() === ref.toLowerCase());
}

/** Zones are grouping areas and text is a caption: neither has an outline to replace. */
export const canHaveShape = (kind: NodeKind) => kind !== 'zone' && kind !== 'text';

/** The custom shape a node is drawn with, if any. */
export function shapeOf(s: Scene, n: SNode): ShapeDef | undefined {
  return n.shape && canHaveShape(n.kind) ? s.shapes?.find((x) => x.id === n.shape) : undefined;
}

/** Forget shape references that can't be drawn: the node falls back to its kind's look. */
export function pruneShapeRefs(s: Scene) {
  const ids = new Set((s.shapes ?? []).map((x) => x.id));
  for (const n of Object.values(s.nodes)) {
    if ('shape' in n && (typeof n.shape !== 'string' || !ids.has(n.shape) || !canHaveShape(n.kind))) delete n.shape;
  }
}

const polyCache = new WeakMap<ShapeDef, Pt[]>();

/** The outline with rounded corners as a polygon in the unit box, ready to scale to a node. */
export function shapePolygon(d: ShapeDef): Pt[] {
  let out = polyCache.get(d);
  if (out) return out;
  const p = d.points, round = d.round ?? 0;
  if (!round) out = p;
  else {
    out = [];
    const n = p.length;
    for (let i = 0; i < n; i++) {
      const prev = p[(i + n - 1) % n], c = p[i], next = p[(i + 1) % n];
      const la = Math.hypot(prev[0] - c[0], prev[1] - c[1]), lb = Math.hypot(next[0] - c[0], next[1] - c[1]);
      const cut = (round * Math.min(la, lb)) / 2;
      const a: Pt = [c[0] + ((prev[0] - c[0]) * cut) / la, c[1] + ((prev[1] - c[1]) * cut) / la];
      const b: Pt = [c[0] + ((next[0] - c[0]) * cut) / lb, c[1] + ((next[1] - c[1]) * cut) / lb];
      for (let k = 0; k <= ROUND_SEGMENTS; k++) {
        const t = k / ROUND_SEGMENTS, u = 1 - t;
        out.push([u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]]);
      }
    }
  }
  polyCache.set(d, out);
  return out;
}
