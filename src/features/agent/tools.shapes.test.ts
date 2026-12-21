// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../../shared/model/store';
import { AgentUI, createTools, ToolDef } from './tools';

let store: Store;
let tools: Record<string, ToolDef>;

const call = async (name: string, input?: unknown) => JSON.parse(await tools[`modeling8d_${name}`].execute(input));
const node = (label: string) => Object.values(store.scene.nodes).find((n) => n.label === label)!;
const arrow = [[0, 0.3], [0.6, 0.3], [0.6, 0], [1, 0.5], [0.6, 1], [0.6, 0.7], [0, 0.7]];
const tri = [[0, 1], [0.5, 0], [1, 1]];

beforeEach(() => {
  store = new Store();
  const ui = new Proxy({}, { get: () => vi.fn(async () => {}) }) as unknown as AgentUI;
  tools = Object.fromEntries(createTools(store, ui).map((t) => [t.name, t]));
});

describe('modeling8d_shapes', () => {
  it('defines a shape and lists it with how many boxes use it', async () => {
    const r = await call('shapes', { action: 'define', name: 'Arrow', points: arrow, round: 0.2 });
    expect(r.shape).toMatchObject({ name: 'Arrow', points: 7, round: 0.2, usedBy: 0 });
    expect(r.shape.id).toMatch(/^s_/);
    expect(store.scene.shapes).toHaveLength(1);
    await call('add_nodes', { nodes: [{ kind: 'service', label: 'A', shape: 'Arrow' }] });
    const l = await call('shapes', { action: 'list' });
    expect(l.shapes).toEqual([expect.objectContaining({ name: 'Arrow', usedBy: 1 })]);
    expect((await call('shapes', {})).shapes).toHaveLength(1); // list is the default action
  });

  it('refuses a name already in use (case-insensitive)', async () => {
    await call('shapes', { action: 'define', name: 'Arrow', points: arrow });
    await expect(call('shapes', { action: 'define', name: 'arrow', points: tri })).rejects.toThrow(/already/);
    expect(store.scene.shapes).toHaveLength(1);
  });

  it('reports a broken outline and changes nothing', async () => {
    await expect(call('shapes', { action: 'define', name: 'Bow', points: [[0, 0], [1, 1], [1, 0], [0, 1]] })).rejects.toThrow(/crosses itself/);
    await expect(call('shapes', { action: 'define', name: 'X', points: [[0, 0]] })).rejects.toThrow(/at least 3/);
    expect(store.scene.shapes ?? []).toHaveLength(0);
    expect(store.canUndo).toBe(false);
  });

  it('updates name, outline, round and taper in place', async () => {
    const { shape } = await call('shapes', { action: 'define', name: 'Arrow', points: arrow });
    await call('add_nodes', { nodes: [{ kind: 'service', label: 'A', shape: shape.id }] });
    const r = await call('shapes', { action: 'update', id: 'arrow', name: 'Tri', points: tri, round: 0.4, taper: 0.5 });
    expect(r.shape).toMatchObject({ id: shape.id, name: 'Tri', points: 3, round: 0.4, taper: 0.5, usedBy: 1 });
    expect(node('A').shape).toBe(shape.id);
    await call('shapes', { action: 'update', id: 'Tri', round: 0, taper: 1 });
    expect(store.scene.shapes![0]).toEqual({ id: shape.id, name: 'Tri', points: [[0, 1], [0.5, 0], [1, 1]] });
  });

  it('refuses renaming onto another shape\'s name, and unknown shapes', async () => {
    await call('shapes', { action: 'define', name: 'Arrow', points: arrow });
    await call('shapes', { action: 'define', name: 'Tri', points: tri });
    await expect(call('shapes', { action: 'update', id: 'Tri', name: 'ARROW' })).rejects.toThrow(/already/);
    await call('shapes', { action: 'update', id: 'Tri', name: 'TRI' }); // its own name in other case is fine
    await expect(call('shapes', { action: 'update', id: 'nope' })).rejects.toThrow(/No shape "nope".*Arrow/);
    await expect(call('shapes', { action: 'delete' })).rejects.toThrow(/No shape/);
  });

  it('deleting a shape sends the boxes that use it back to their kind\'s look', async () => {
    await call('shapes', { action: 'define', name: 'Arrow', points: arrow });
    await call('add_nodes', { nodes: [{ kind: 'service', label: 'A', shape: 'Arrow' }, { kind: 'database', label: 'B', shape: 'Arrow' }] });
    const r = await call('shapes', { action: 'delete', id: 'Arrow' });
    expect(r).toEqual({ deleted: 'Arrow', reverted: 2 });
    expect(store.scene.shapes).toEqual([]);
    expect('shape' in node('A')).toBe(false);
    store.undo();
    expect(node('A').shape).toBe(store.scene.shapes![0].id);
  });

  it('works on a scene that never had shapes', async () => {
    expect(await call('shapes', { action: 'list' })).toEqual({ shapes: [] });
    await expect(call('shapes', { action: 'delete', id: 'Hex' })).rejects.toThrow(/have: none/);
    await expect(call('add_nodes', { nodes: [{ kind: 'service', label: 'A', shape: 'Hex' }] })).rejects.toThrow(/have: none/);
  });

  it('rejects unknown actions', async () => {
    await expect(call('shapes', { action: 'explode' })).rejects.toThrow(/Unknown action/);
  });
});

describe('shape on boxes', () => {
  beforeEach(async () => { await call('shapes', { action: 'define', name: 'Arrow', points: arrow }); });

  it('add_nodes and get_scene: by name or id, reported by name', async () => {
    const id = store.scene.shapes![0].id;
    await call('add_nodes', { nodes: [{ kind: 'service', label: 'A', shape: 'ARROW' }, { kind: 'queue', label: 'B', shape: id }, { kind: 'cache', label: 'C' }] });
    expect(node('A').shape).toBe(id);
    expect(node('B').shape).toBe(id);
    const s = await call('get_scene');
    expect(s.shapes).toEqual([{ id, name: 'Arrow', points: 7 }]);
    expect(s.nodes.find((n: any) => n.label === 'A').shape).toBe('Arrow');
    expect('shape' in s.nodes.find((n: any) => n.label === 'C')).toBe(false);
  });

  it('get_scene leaves shapes out when there are none', async () => {
    await call('shapes', { action: 'delete', id: 'Arrow' });
    expect('shapes' in (await call('get_scene'))).toBe(false);
  });

  it('add_nodes refuses an unknown shape, and shapes on zones and text; nothing is added', async () => {
    await expect(call('add_nodes', { nodes: [{ kind: 'service', label: 'A' }, { kind: 'service', label: 'B', shape: 'Hex' }] })).rejects.toThrow(/No shape "Hex"/);
    await expect(call('add_nodes', { nodes: [{ kind: 'zone', label: 'Z', shape: 'Arrow' }] })).rejects.toThrow(/zone.*can't have a shape/);
    await expect(call('add_nodes', { nodes: [{ kind: 'text', label: 'T', shape: 'Arrow' }] })).rejects.toThrow(/text.*can't have a shape/);
    expect(Object.keys(store.scene.nodes)).toHaveLength(0);
  });

  it('update sets and clears a shape ("" or null = the kind\'s own look)', async () => {
    await call('add_nodes', { nodes: [{ kind: 'service', label: 'A' }, { kind: 'zone', label: 'Z' }] });
    await call('update', { updates: [{ target: 'A', shape: 'Arrow' }] });
    expect(node('A').shape).toBe(store.scene.shapes![0].id);
    await call('update', { updates: [{ target: 'A', shape: '' }] });
    expect('shape' in node('A')).toBe(false);
    await call('update', { updates: [{ target: 'A', shape: 'Arrow' }] });
    await call('update', { updates: [{ target: 'A', shape: null }] });
    expect('shape' in node('A')).toBe(false);
    await expect(call('update', { updates: [{ target: 'Z', shape: 'Arrow' }] })).rejects.toThrow(/can't have a shape/);
    await expect(call('update', { updates: [{ target: 'A', shape: 'Hex' }] })).rejects.toThrow(/No shape/);
  });

  it('turning a shaped box into a zone drops its shape', async () => {
    await call('add_nodes', { nodes: [{ kind: 'service', label: 'A', shape: 'Arrow' }] });
    await call('update', { updates: [{ target: 'A', kind: 'zone' }] });
    expect('shape' in node('A')).toBe(false);
  });
});

describe('batch with shapes', () => {
  it('define + use in one batch is a single undo step', async () => {
    const depth = store.undoDepth;
    await call('batch', { calls: [
      { tool: 'shapes', input: { action: 'define', name: 'Tri', points: tri } },
      { tool: 'add_nodes', input: { nodes: [{ kind: 'service', label: 'A', shape: 'Tri' }] } },
    ] });
    expect(store.undoDepth).toBe(depth + 1);
    store.undo();
    expect(store.scene.shapes ?? []).toHaveLength(0);
    expect(Object.keys(store.scene.nodes)).toHaveLength(0);
  });

  it('a failing call rolls the new shape back too', async () => {
    await expect(call('batch', { calls: [
      { tool: 'shapes', input: { action: 'define', name: 'Tri', points: tri } },
      { tool: 'add_nodes', input: { nodes: [{ kind: 'bogus', label: 'A' }] } },
    ] })).rejects.toThrow(/Call 2/);
    expect(store.scene.shapes ?? []).toHaveLength(0);
  });
});
