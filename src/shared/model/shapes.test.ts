import { describe, expect, it } from 'vitest';
import { emptyScene, makeNode, Scene } from './types';
import { canHaveShape, cleanShape, findShape, makeShape, MAX_POINTS, parseOutline, pruneShapeRefs, shapeOf, shapePolygon } from './shapes';

const square = [[0, 0], [1, 0], [1, 1], [0, 1]];
const arrow = [[0, 0.3], [0.6, 0.3], [0.6, 0], [1, 0.5], [0.6, 1], [0.6, 0.7], [0, 0.7]];

describe('parseOutline', () => {
  it('accepts [x, y] pairs and {x, y} objects', () => {
    expect(parseOutline(square)).toEqual(square);
    expect(parseOutline([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0.5, y: 1 }])).toEqual([[0, 0], [1, 0], [0.5, 1]]);
  });

  it('rescales any coordinates to fill the unit box, so the outline fills the node', () => {
    expect(parseOutline([[10, 10], [30, 10], [20, 50]])).toEqual([[0, 0], [1, 0], [0.5, 1]]);
    expect(parseOutline([[-1, -1], [1, -1], [1, 1], [-1, 1]])).toEqual(square);
  });

  it('rounds coordinates to 4 decimals (share links stay short)', () => {
    expect(parseOutline([[0, 0], [3, 0], [1, 3]])[2]).toEqual([0.3333, 1]);
  });

  it('accepts numeric strings', () => {
    expect(parseOutline([['0', '0'], ['1', '0'], ['0', '1']])).toEqual([[0, 0], [1, 0], [0, 1]]);
  });

  it('drops repeated consecutive points, including the last one closing back on the first', () => {
    expect(parseOutline([[0, 0], [0, 0], [1, 0], [1, 1], [0, 1], [0, 0]])).toEqual(square);
  });

  it.each([
    ['not an array', 'nope', /array/],
    ['fewer than 3 points', [[0, 0], [1, 1]], /at least 3/],
    ['3 points after duplicates go', [[0, 0], [0, 0], [1, 1], [1, 1]], /at least 3/],
    ['a point that is not a pair', [[0, 0], [1], [1, 1]], /point 2/],
    ['a non-number', [[0, 0], [1, 'a'], [1, 1]], /point 2/],
    ['NaN', [[0, 0], [1, NaN], [1, 1]], /point 2/],
    ['Infinity', [[0, 0], [Infinity, 0], [1, 1]], /point 2/],
    ['null point', [[0, 0], null, [1, 1]], /point 2/],
    ['undefined point', [[0, 0], undefined, [1, 1]], /point 2 .*undefined/],
    ['no width', [[0, 0], [0, 1], [0, 2]], /no area/],
    ['no height', [[0, 0], [1, 0], [2, 0]], /no area/],
    ['collinear diagonal', [[0, 0], [1, 1], [2, 2]], /no area/],
    ['a bow tie (self-intersecting)', [[0, 0], [1, 1], [1, 0], [0, 1]], /crosses itself/],
    ['an edge folding back onto another', [[0, 0], [2, 0], [1, 0], [1, 1]], /crosses itself/],
  ])('rejects %s', (_, pts, msg) => {
    expect(() => parseOutline(pts)).toThrow(msg);
  });

  it(`accepts ${MAX_POINTS} points and rejects more`, () => {
    const circle = (k: number) => Array.from({ length: k }, (_, i) => [Math.cos((i / k) * 2 * Math.PI), Math.sin((i / k) * 2 * Math.PI)]);
    expect(parseOutline(circle(MAX_POINTS))).toHaveLength(MAX_POINTS);
    expect(() => parseOutline(circle(MAX_POINTS + 1))).toThrow(new RegExp(`at most ${MAX_POINTS}`));
  });

  it('accepts concave outlines', () => {
    expect(parseOutline(arrow)).toHaveLength(7);
  });
});

describe('makeShape', () => {
  it('builds a definition with an s_ id, default round 0 and taper 1 left out', () => {
    const d = makeShape({ name: 'Arrow', points: arrow });
    expect(d.id).toMatch(/^s_/);
    expect(d).toEqual({ id: d.id, name: 'Arrow', points: parseOutline(arrow) });
  });

  it('keeps the id it is given', () => {
    expect(makeShape({ name: 'A', points: square }, 's_keep').id).toBe('s_keep');
  });

  it('clamps round to 0…1 and taper to 0…1', () => {
    expect(makeShape({ name: 'A', points: square, round: 3, taper: -1 })).toMatchObject({ round: 1, taper: 0 });
    expect(makeShape({ name: 'A', points: square, round: 0.25, taper: 0.5 })).toMatchObject({ round: 0.25, taper: 0.5 });
  });

  it('rejects a missing name and non-numeric round or taper', () => {
    expect(() => makeShape({ name: '  ', points: square })).toThrow(/name/);
    expect(() => makeShape({ points: square } as any)).toThrow(/name/);
    expect(() => makeShape({ name: 'A', points: square, round: 'x' as any })).toThrow(/round/);
    expect(() => makeShape({ name: 'A', points: square, taper: NaN })).toThrow(/taper/);
  });

  it('trims the name', () => {
    expect(makeShape({ name: '  Hex ', points: square }).name).toBe('Hex');
  });
});

describe('cleanShape (persistence: never throws)', () => {
  it('returns a clean copy of a valid shape', () => {
    expect(cleanShape({ id: 's_1', name: 'Sq', points: square, round: 0.2, junk: 1 })).toEqual({ id: 's_1', name: 'Sq', points: square, round: 0.2 });
  });

  it.each([
    ['null', null],
    ['an array', []],
    ['no id', { name: 'A', points: square }],
    ['no name', { id: 's_1', points: square }],
    ['a broken outline', { id: 's_1', name: 'A', points: [[0, 0]] }],
    ['a bad taper', { id: 's_1', name: 'A', points: square, taper: 'x' }],
  ])('drops %s', (_, raw) => {
    expect(cleanShape(raw)).toBeNull();
  });
});

describe('lookup', () => {
  const scene = (): Scene => {
    const s = emptyScene();
    s.shapes = [makeShape({ name: 'Arrow', points: arrow }, 's_a'), makeShape({ name: 'Hex', points: square }, 's_h')];
    return s;
  };

  it('findShape matches an id or a case-insensitive name', () => {
    const s = scene();
    expect(findShape(s, 's_h')?.name).toBe('Hex');
    expect(findShape(s, 'arrow')?.id).toBe('s_a');
    expect(findShape(s, 'nope')).toBeUndefined();
    expect(findShape(emptyScene(), 'Hex')).toBeUndefined();
  });

  it('canHaveShape: every kind but zones and text', () => {
    expect(canHaveShape('service')).toBe(true);
    expect(canHaveShape('client')).toBe(true);
    expect(canHaveShape('zone')).toBe(false);
    expect(canHaveShape('text')).toBe(false);
  });

  it('shapeOf returns the node\'s shape only when it exists and the kind allows it', () => {
    const s = scene();
    const l = s.layers[0].id;
    expect(shapeOf(s, makeNode('service', 0, 0, l, { shape: 's_a' }))?.name).toBe('Arrow');
    expect(shapeOf(s, makeNode('service', 0, 0, l))).toBeUndefined();
    expect(shapeOf(s, makeNode('service', 0, 0, l, { shape: 's_gone' }))).toBeUndefined();
    expect(shapeOf(s, makeNode('zone', 0, 0, l, { shape: 's_a' }))).toBeUndefined();
  });

  it('pruneShapeRefs drops references to missing shapes and from zones and text', () => {
    const s = scene();
    const l = s.layers[0].id;
    const ok = makeNode('service', 0, 0, l, { shape: 's_a' });
    const gone = makeNode('database', 0, 0, l, { shape: 's_gone' });
    const zone = makeNode('zone', 0, 0, l, { shape: 's_a' });
    const text = makeNode('text', 0, 0, l, { shape: 's_h' });
    const notString = makeNode('cache', 0, 0, l, { shape: 7 as any });
    for (const n of [ok, gone, zone, text, notString]) s.nodes[n.id] = n;
    pruneShapeRefs(s);
    expect(s.nodes[ok.id].shape).toBe('s_a');
    for (const n of [gone, zone, text, notString]) expect('shape' in s.nodes[n.id]).toBe(false);
  });

  it('pruneShapeRefs works on scenes without shapes', () => {
    const s = emptyScene();
    const n = makeNode('service', 0, 0, s.layers[0].id, { shape: 's_a' });
    s.nodes[n.id] = n;
    pruneShapeRefs(s);
    expect(n.shape).toBeUndefined();
  });
});

describe('shapePolygon', () => {
  it('is the outline itself without rounding', () => {
    const d = makeShape({ name: 'A', points: square });
    expect(shapePolygon(d)).toEqual(square);
  });

  it('rounds corners with extra points that stay inside the unit box', () => {
    const d = makeShape({ name: 'A', points: square, round: 0.5 });
    const p = shapePolygon(d);
    expect(p.length).toBeGreaterThan(square.length);
    for (const [x, y] of p) {
      expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(1);
      expect(y).toBeGreaterThanOrEqual(0); expect(y).toBeLessThanOrEqual(1);
    }
    // corners are cut: (0,0) itself is no longer on the outline
    expect(p.some(([x, y]) => x === 0 && y === 0)).toBe(false);
  });

  it('is cached per definition object and recomputed for a changed one', () => {
    const d = makeShape({ name: 'A', points: square, round: 0.3 });
    expect(shapePolygon(d)).toBe(shapePolygon(d));
    expect(shapePolygon({ ...d, round: 0 })).toEqual(square);
  });
});
