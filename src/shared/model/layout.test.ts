import { describe, expect, it } from 'vitest';
import { autoLayout } from './layout';
import { emptyScene, makeEdge, makeNode } from './types';

describe('autoLayout', () => {
  it('places each box under its callers, so arrows do not cross', () => {
    const s = emptyScene();
    const L = s.layers[0].id;
    const left = makeNode('client', -500, 0, L, { label: 'B left' });
    const right = makeNode('client', 500, 0, L, { label: 'A right' });
    const zUnderLeft = makeNode('service', 0, 0, L, { label: 'Z' });
    const aUnderRight = makeNode('service', 0, 0, L, { label: 'A' });
    for (const n of [left, right, zUnderLeft, aUnderRight]) s.nodes[n.id] = n;
    for (const e of [makeEdge(left.id, zUnderLeft.id), makeEdge(right.id, aUnderRight.id)]) s.edges[e.id] = e;
    autoLayout(s);
    expect(left.x).toBeLessThan(right.x); // sources keep their order
    expect(zUnderLeft.x).toBeLessThan(aUnderRight.x); // not alphabetical: under their callers
    expect(zUnderLeft.y).toBeGreaterThan(left.y);
  });
});

import { addPage } from './pages';
import type { Scene, SNode } from './types';
import { demoScene } from '../../features/samples/demo';

const overlap = (a: SNode, b: SNode) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
function chainScene() {
  const s = emptyScene();
  const L = s.layers[0].id;
  const add = (kind: Parameters<typeof makeNode>[0], label: string, x = 0, y = 0, over = {}) => {
    const n = makeNode(kind, x, y, L, { label, ...over });
    s.nodes[n.id] = n;
    return n;
  };
  const link = (a: SNode, b: SNode) => { const e = makeEdge(a.id, b.id); s.edges[e.id] = e; };
  return { s, L, add, link };
}
const boxesOf = (s: Scene) => Object.values(s.nodes).filter((n) => n.kind !== 'zone' && n.kind !== 'text');

describe('autoLayout (tidy up)', () => {
  it('a request/response cycle keeps depth order instead of collapsing into one row', () => {
    const { s, add, link } = chainScene();
    const web = add('client', 'Web', 300, 900), api = add('service', 'API', 0, 0), db = add('database', 'DB', 600, 300);
    link(web, api); link(api, db); link(db, api); link(api, web); // responses close cycles
    autoLayout(s);
    expect(web.y).toBeLessThan(api.y);
    expect(api.y).toBeLessThan(db.y);
  });

  it('never overlaps boxes, even with a messy starting point', () => {
    const { s, add, link } = chainScene();
    const ns = Array.from({ length: 12 }, (_, i) => add('service', 'S' + i, 0, 0));
    ns.forEach((n, i) => { if (i) link(ns[Math.floor((i - 1) / 3)], n); });
    link(ns[11], ns[2]);
    autoLayout(s);
    for (const a of ns) for (const b of ns) if (a !== b) expect(overlap(a, b)).toBe(false);
  });

  it('entry points that only call deep boxes sit right above them', () => {
    const { s, add, link } = chainScene();
    const a = add('client', 'A'), b = add('service', 'B'), c = add('service', 'C'), d = add('database', 'D');
    const admin = add('client', 'Admin');
    link(a, b); link(b, c); link(c, d); link(admin, d);
    autoLayout(s);
    expect(admin.y + admin.h / 2).toBe(c.y + c.h / 2); // same row
  });

  it('zones keep their boxes, wrap them and never overlap each other', () => {
    const { s, add, link } = chainScene();
    const z1 = add('zone', 'Z1', 0, 0, { w: 600, h: 600 });
    const z2 = add('zone', 'Z2', 700, 0, { w: 600, h: 600 });
    const a = add('service', 'A', 50, 50), b = add('service', 'B', 50, 300);
    const c = add('service', 'C', 750, 50), d = add('service', 'D', 750, 300);
    const t = add('text', 'note', 100, 500);
    link(a, d); link(c, b); // crossing links between zones
    const tBefore = { x: t.x - z1.x, y: t.y - z1.y };
    autoLayout(s);
    const inZ = (z: SNode, n: SNode) => n.x >= z.x && n.y >= z.y && n.x + n.w <= z.x + z.w && n.y + n.h <= z.y + z.h;
    expect([a, b].every((n) => inZ(z1, n))).toBe(true);
    expect([c, d].every((n) => inZ(z2, n))).toBe(true);
    expect(overlap(z1, z2)).toBe(false);
    expect({ x: t.x - z1.x, y: t.y - z1.y }).toEqual(tBefore); // text moves with its zone
  });

  it('page option leaves other pages untouched', () => {
    const { s, add, link } = chainScene();
    const a = add('client', 'A', 10, 10), b = add('service', 'B', 10, 10);
    link(a, b);
    const { layer } = addPage(s);
    const c = makeNode('service', 33, 44, layer.id, { label: 'C' });
    s.nodes[c.id] = c;
    autoLayout(s, { page: s.pages![0].id });
    expect(overlap(a, b)).toBe(false);
    expect([c.x, c.y]).toEqual([33, 44]);
  });

  it('nested zones become nested columns, each wrapping its own boxes and text', () => {
    const { s, add, link } = chainScene();
    const outer = add('zone', 'Outer', 0, 0, { w: 1200, h: 700 });
    const left = add('zone', 'Left', 40, 60, { w: 500, h: 560 });
    const right = add('zone', 'Right', 600, 60, { w: 540, h: 560 });
    const a = add('service', 'A', 100, 120), b = add('service', 'B', 100, 350);
    const c = add('service', 'C', 680, 120), d = add('service', 'D', 680, 350);
    const note = add('text', 'note', 150, 560); // sits in Outer *and* Left: the innermost zone owns it
    link(a, b); link(c, d);
    const noteInLeft = { x: note.x - left.x, y: note.y - left.y };
    autoLayout(s);
    const inZ = (z: SNode, n: SNode) => n.x >= z.x && n.y >= z.y && n.x + n.w <= z.x + z.w && n.y + n.h <= z.y + z.h;
    expect([a, b].every((n) => inZ(left, n))).toBe(true);
    expect([c, d].every((n) => inZ(right, n))).toBe(true);
    expect([left, right].every((z) => inZ(outer, z))).toBe(true); // the outer zone wraps both inner ones
    expect(overlap(left, right)).toBe(false); // sibling zones get their own columns
    expect({ x: note.x - left.x, y: note.y - left.y }).toEqual(noteInLeft);
  });

  it('the layers option leaves other floors alone, zones and their text included', () => {
    const { s, L, add, link } = chainScene();
    const top = { id: 'l_top', name: 'Top', visible: true, page: s.pages![0].id };
    s.layers.push(top);
    const zg = add('zone', 'Ground zone', 0, 0, { w: 600, h: 500 });
    const g1 = add('service', 'G1', 60, 60), g2 = add('service', 'G2', 60, 300);
    const gNote = add('text', 'ground note', 80, 440);
    link(g1, g2);
    const onTop = [
      makeNode('zone', 0, 0, top.id, { label: 'Top zone', w: 600, h: 500 }),
      makeNode('service', 60, 60, top.id, { label: 'T1' }),
      makeNode('text', 80, 440, top.id, { label: 'top note' }),
    ];
    for (const n of onTop) s.nodes[n.id] = n;
    const frozen = JSON.stringify(onTop);
    autoLayout(s, { layers: new Set([L]) });
    expect(JSON.stringify(onTop)).toBe(frozen); // the Top floor kept its zone, box and text
    expect(zg.w).toBe(220); // the Ground zone wrapped its two boxes
    expect(gNote.y - 440).toBe(zg.y - 0); // ... and its text moved with it
  });

  it('is stable: tidying a tidy diagram changes nothing', () => {
    const s = demoScene();
    autoLayout(s);
    const once = JSON.stringify(s);
    autoLayout(s);
    expect(JSON.stringify(s)).toBe(once);
    for (const p of s.pages!) {
      const bs = boxesOf(s).filter((n) => s.layers.find((l) => l.id === n.layer)!.page === p.id);
      for (const x of bs) for (const y of bs) if (x !== y) expect(overlap(x, y)).toBe(false);
    }
  });
});
