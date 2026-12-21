// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { installBrowserFakes } from '../../test/browserFakes';
import { Store } from '../../shared/model/store';
import { demoScene } from '../samples/demo';
import * as THREE from 'three';

// Smoke test: the real Viewer3D builds its scene graph from a store and reacts to changes.
// Only the WebGL renderer is faked (jsdom has no GPU); everything else is real three.js.
vi.mock('three', async (orig) => {
  const THREE = await orig<typeof import('three')>();
  class FakeRenderer {
    domElement = document.createElement('canvas');
    shadowMap = { enabled: false, type: 0, autoUpdate: true, needsUpdate: false };
    toneMapping = 0;
    toneMappingExposure = 1;
    renders = 0;
    setPixelRatio() {}
    setSize() {}
    render() { this.renders++; }
    dispose() {}
    getPixelRatio() { return 1; }
  }
  return { ...THREE, WebGLRenderer: FakeRenderer };
});

let store: Store;
let viewer: import('./Viewer3D').Viewer3D;
const hooks = { onHover: vi.fn(), onSim: vi.fn(), onToast: vi.fn() };

beforeAll(async () => {
  installBrowserFakes();
  const { Viewer3D } = await import('./Viewer3D');
  store = new Store();
  store.load(demoScene());
  const host = document.createElement('div');
  document.body.append(host);
  viewer = new Viewer3D(host, store, hooks);
});
afterAll(() => viewer?.stop());

describe('Viewer3D', () => {
  it('mounts a canvas and enters from the 2D view', async () => {
    expect(document.querySelector('canvas')).toBeTruthy();
    await viewer.enter({ cx: 300, cy: 300, width: 1200 });
    expect((viewer as any).renderer.renders).toBeGreaterThan(0);
  });

  it('builds one instance per visible node', () => {
    const meshes = [...((viewer as any).kindMeshes as Map<string, { mesh: { count: number }; ids: string[] }>).values()];
    const ids = meshes.flatMap((k) => k.ids).sort();
    expect(ids).toEqual(Object.keys(store.scene.nodes).sort());
    expect(meshes.reduce((n, k) => n + k.mesh.count, 0)).toBe(ids.length);
  });

  it('follows store changes, journeys, simulation and camera stops without throwing', async () => {
    const id = Object.keys(store.scene.nodes)[0];
    store.update((s) => { s.nodes[id].label = 'Renamed'; });
    store.setJourney(store.scene.journeys[0].id, 2);
    viewer.setFlows(true);
    viewer.setSim(true);
    viewer.focusNode(id);
    viewer.overview(0);
    const stop = viewer.captureStop('Here');
    expect(stop.name).toBe('Here');
    viewer.goTo(stop);
    expect(viewer.snapshot()).toMatch(/^data:image\/png/);
    expect(viewer.kindName(id)).toBeTruthy();
    store.setJourney(null);
    viewer.setSim(false);
  });

  it('draws custom shapes as their own extruded meshes, rebuilt on edit and freed on delete', () => {
    const meshes = () => (viewer as any).kindMeshes as Map<string, { mesh: { count: number; geometry: any }; ids: string[] }>;
    const shapeMeshes = () => [...meshes()].filter(([k]) => k.startsWith('shape:'));
    const [a, b] = Object.values(store.scene.nodes).filter((n) => n.kind === 'service');
    store.update((s) => {
      s.shapes = [{ id: 's_hex', name: 'Hex', points: [[0.25, 0], [0.75, 0], [1, 0.5], [0.75, 1], [0.25, 1], [0, 0.5]], round: 0.3, taper: 0.6 }];
      s.nodes[a.id].shape = 's_hex';
      s.nodes[b.id].shape = 's_hex';
    });
    (viewer as any).rebuild();
    let custom = shapeMeshes();
    expect(custom).toHaveLength(1);
    expect(custom[0][1].ids.sort()).toEqual([a.id, b.id].sort());
    expect(custom[0][1].mesh.count).toBe(2);
    expect(meshes().get('service')!.ids).not.toContain(a.id);
    // the extruded prism stays in the unit box the built-in kinds use, and tapers toward the top
    const box = custom[0][1].mesh.geometry.boundingBox ?? (custom[0][1].mesh.geometry.computeBoundingBox(), custom[0][1].mesh.geometry.boundingBox);
    expect(box.min.y).toBeCloseTo(0); expect(box.max.y).toBeCloseTo(1);
    expect(box.min.x).toBeGreaterThanOrEqual(-0.5 - 1e-6); expect(box.max.x).toBeLessThanOrEqual(0.5 + 1e-6);
    expect(box.min.z).toBeGreaterThanOrEqual(-0.5 - 1e-6); expect(box.max.z).toBeLessThanOrEqual(0.5 + 1e-6);
    const oldKey = custom[0][0];
    store.update((s) => { s.shapes![0].taper = 1; });
    (viewer as any).rebuild();
    custom = shapeMeshes();
    expect(custom).toHaveLength(1);
    expect(custom[0][0]).not.toBe(oldKey);
    store.update((s) => { s.shapes = []; });
    (viewer as any).rebuild();
    expect(shapeMeshes()).toHaveLength(0);
    expect(meshes().get('service')!.ids).toContain(a.id);
  });

  it('picks a node drawn with a custom shape', () => {
    const n = Object.values(store.scene.nodes).find((x) => x.kind === 'service')!;
    store.update((s) => {
      s.shapes = [{ id: 's_sq', name: 'Sq', points: [[0, 0], [1, 0], [1, 1], [0, 1]] }];
      s.nodes[n.id].shape = 's_sq';
    });
    (viewer as any).rebuild();
    const [key, km] = [...(viewer as any).kindMeshes].find(([k]: [string]) => k.startsWith('shape:'));
    expect(key).toBeTruthy();
    const m = new (THREE as any).Matrix4();
    km.mesh.getMatrixAt(km.ids.indexOf(n.id), m);
    const c = new (THREE as any).Vector3().setFromMatrixPosition(m);
    const cam = (viewer as any).camera;
    cam.aspect = 1200 / 800;
    cam.position.set(c.x, c.y + 40, c.z);
    cam.up.set(0, 0, -1);
    cam.lookAt(c);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    expect((viewer as any).pick(600, 400)?.id).toBe(n.id);
  });

  it('leaves back to a 2D view', async () => {
    const v = await viewer.leave();
    expect(v.width).toBeGreaterThan(0);
  });
});
