import { describe, expect, it } from 'vitest';
import { anchor, ll, ovalProject } from '../../test/fixtures';
import { buildTrackFiles, exportWarnings } from '../../export/trackPackage';
import { readKn5 } from '../../export/ac/kn5Reader';
import type { Kn5Node } from '../../export/ac/kn5';
import { projectFromJson } from '../../export/projectFile';
import { pointInRing } from '../geometry/polygon';
import { nearestOnPolyline } from '../geometry/polyline';
import { distance, vec } from '../geometry/vec2';
import * as actions from '../project/actions';
import { buildScene } from '../project/scene';
import { createEmptyProject, type TrackProject } from '../project/types';
import { PROXIMITY_RANGE_M, trackClearance } from './proximity';
import { hashString, seededRandom } from './random';
import { plantingSite, scatterBelt, scatterInCircle, sceneryOnTrack, treesWithin, TREE_DENSITIES } from './trees';
import { TYRE_HEIGHT_M, TYRE_OUTER_RADIUS_M, TYRE_PITCH_M, trackSideWalls, tyreStacks } from './tyreWalls';

const flatten = (node: Kn5Node): Kn5Node[] => [node, ...node.children.flatMap(flatten)];
const ys = (node: Kn5Node): number[] => [...node.mesh!.positions].filter((_, i) => i % 3 === 1);

/** Horquilla: dos rectas de 80 m con los ejes a unos 6 m (≈ 3 m de hueco entre bordes). */
function hairpinProject(): TrackProject {
  const base = createEmptyProject();
  const pts = [vec(-40, -2.5), vec(40, -2.5), vec(46, 0), vec(40, 2.5), vec(-40, 2.5), vec(-46, 0)];
  return {
    ...base,
    area: [ll(-100, -60), ll(100, -60), ll(100, 60), ll(-100, 60)],
    track: { ...base.track, anchors: pts.map((p, i) => anchor(`h${i}`, p)) },
  };
}

describe('muros de neumáticos: pilas', () => {
  it('línea abierta: pilas que se tocan, dentro de los extremos y con colores alternos', () => {
    const stacks = tyreStacks([vec(0, 0), vec(10, 0)], false, 'redWhite');
    expect(stacks).toHaveLength(Math.floor((10 - TYRE_PITCH_M) / TYRE_PITCH_M) + 1);
    for (let i = 1; i < stacks.length; i++) expect(distance(stacks[i].position, stacks[i - 1].position)).toBeCloseTo(TYRE_PITCH_M, 6);
    expect(stacks[0].position.x).toBeGreaterThanOrEqual(TYRE_OUTER_RADIUS_M - 1e-9);
    expect(stacks[stacks.length - 1].position.x).toBeLessThanOrEqual(10 - TYRE_OUTER_RADIUS_M + 1e-9);
    expect(stacks.slice(0, 4).map((s) => s.color)).toEqual(['red', 'white', 'red', 'white']);
  });

  it('sigue las esquinas y una línea muy corta lleva una sola pila', () => {
    const stacks = tyreStacks([vec(0, 0), vec(5, 0), vec(5, 5)], false, 'black');
    expect(stacks.every((s) => s.color === 'black')).toBe(true);
    expect(stacks.some((s) => s.position.y > 1 && Math.abs(s.position.x - 5) < 1e-9)).toBe(true);
    expect(tyreStacks([vec(0, 0), vec(0.3, 0)], false, 'white')).toHaveLength(1);
  });

  it('línea cerrada: el paso se ajusta para cerrar el anillo', () => {
    const circle = Array.from({ length: 72 }, (_, i) => vec(10 * Math.cos((i / 72) * 2 * Math.PI), 10 * Math.sin((i / 72) * 2 * Math.PI)));
    const stacks = tyreStacks(circle, true, 'black');
    const gaps = stacks.map((s, i) => distance(s.position, stacks[(i + 1) % stacks.length].position));
    expect(Math.min(...gaps)).toBeGreaterThan(TYRE_PITCH_M * 0.95);
    expect(Math.max(...gaps)).toBeLessThan(TYRE_PITCH_M * 1.05);
  });
});

describe('distancia al borde de la pista', () => {
  it('negativa sobre la pista, la real fuera y topada lejos', () => {
    const scene = buildScene(ovalProject())!;
    const clearance = trackClearance(scene.track);
    const s = scene.track!.samples[40];
    expect(clearance(s.position)).toBeCloseTo(-1.5, 2);
    const out = { x: s.position.x + s.normal.x * 6.5, y: s.position.y + s.normal.y * 6.5 };
    expect(clearance(out)).toBeCloseTo(5, 1);
    expect(clearance(vec(1000, 1000))).toBe(PROXIMITY_RANGE_M);
    expect(trackClearance(scene.track)).toBe(clearance); // se reutiliza el índice
  });
});

describe('muros de neumáticos alrededor de la pista', () => {
  it('óvalo: un muro cerrado a cada lado, a la distancia pedida del borde', () => {
    const scene = buildScene(ovalProject())!;
    const walls = trackSideWalls(scene.track!, scene.area, 3);
    expect(walls).toHaveLength(2);
    const clearance = trackClearance(scene.track);
    for (const wall of walls) {
      expect(wall.closed).toBe(true);
      for (const p of wall.points) expect(clearance(p)).toBeCloseTo(3 + TYRE_OUTER_RADIUS_M, 1);
    }
  });

  it('horquilla: no pone muro donde no cabe entre las dos rectas, sí por fuera', () => {
    const scene = buildScene(hairpinProject())!;
    const walls = trackSideWalls(scene.track!, scene.area, 2);
    const clearance = trackClearance(scene.track);
    const along = 2 + TYRE_OUTER_RADIUS_M;
    const points = walls.flatMap((w) => w.points);
    expect(points.length).toBeGreaterThan(0);
    for (const p of points) {
      expect(clearance(p)).toBeGreaterThan(along - 0.15);
      expect(pointInRing(p, scene.area)).toBe(true);
    }
    // Entre las rectas no queda nada; por fuera hay muro a lo largo de las dos.
    expect(points.some((p) => Math.abs(p.y) < 2 && Math.abs(p.x) < 35)).toBe(false);
    expect(points.some((p) => p.y > 5 && Math.abs(p.x) < 30)).toBe(true);
    expect(points.some((p) => p.y < -5 && Math.abs(p.x) < 30)).toBe(true);
  });

  it('recorta lo que sale del área', () => {
    const project = { ...ovalProject(), area: [ll(-100, -55), ll(100, -55), ll(100, 100), ll(-100, 100)] };
    const scene = buildScene(project)!;
    const walls = trackSideWalls(scene.track!, scene.area, 3);
    // El plano local se centra en el área: su borde sur ya no está en y = −55.
    const south = Math.min(...scene.area.map((p) => p.y));
    expect(walls.flatMap((w) => w.points).every((p) => p.y > south)).toBe(true);
    expect(Math.min(...scene.track!.samples.map((s) => s.position.y)) - 1.5 - 3).toBeLessThan(south);
    expect(walls.some((w) => !w.closed)).toBe(true);
  });
});

describe('árboles', () => {
  const options = { kind: 'mixed' as const, height: 10, spacing: TREE_DENSITIES.medium.spacing };

  it('el pincel planta separados, lejos de la pista, los muros y los conos, y se satura', () => {
    let project = actions.addTyreWall(ovalProject(), [ll(40, 70), ll(80, 70)], { layers: 3, style: 'black' });
    const random = seededRandom(7);
    let scene = buildScene(project)!;
    const site = plantingSite(scene, 4);
    const first = scatterInCircle(site, vec(50, 50), 30, options, random);
    expect(first.length).toBeGreaterThan(5);
    project = actions.addTrees(project, first);
    scene = buildScene(project)!;
    const clearance = trackClearance(scene.track);
    const trunks = scene.trees.map((t) => t.position);
    for (let i = 0; i < trunks.length; i++) {
      for (let j = i + 1; j < trunks.length; j++) expect(distance(trunks[i], trunks[j])).toBeGreaterThanOrEqual(options.spacing - 1e-6);
      expect(clearance(trunks[i])).toBeGreaterThanOrEqual(4);
      expect(distance(trunks[i], scene.cones[0].position)).toBeGreaterThan(1.5);
      expect(nearestOnPolyline(scene.tyreWalls[0].points, trunks[i], false)!.distance).toBeGreaterThan(1 + TYRE_OUTER_RADIUS_M);
      expect(pointInRing(trunks[i], scene.area)).toBe(true);
    }
    expect(new Set(scene.trees.map((t) => t.kind)).size).toBe(2);
    expect(scene.trees.every((t) => t.height >= 7.5 && t.height <= 12.5)).toBe(true);
    // Repasar la misma zona apenas añade: ya está llena a esa densidad.
    const again = scatterInCircle(plantingSite(scene, 4), vec(50, 50), 30, options, random);
    expect(again.length).toBeLessThan(first.length / 2);
  });

  it('franja junto al borde del área y goma', () => {
    const scene = buildScene(ovalProject())!;
    const belt = scatterBelt(plantingSite(scene, 4), 12, options, seededRandom(3));
    expect(belt.length).toBeGreaterThan(20);
    for (const t of belt) expect(nearestOnPolyline(scene.area, t.position, true)!.distance).toBeLessThanOrEqual(12);
    const project = actions.addTrees(ovalProject(), belt);
    const planted = buildScene(project)!.trees;
    const hit = treesWithin(planted, planted[0].position, 0.1);
    expect(hit).toEqual([planted[0].id]);
    expect(actions.removeTrees(project, hit).trees).toHaveLength(belt.length - 1);
    expect(actions.clearTrees(project).trees).toHaveLength(0);
  });
});

describe('acciones de muros', () => {
  it('regenerar los automáticos conserva los dibujados a mano', () => {
    const look = { layers: 2, style: 'white' as const };
    let p = actions.addTyreWall(ovalProject(), [ll(0, 80), ll(20, 80)], look, 'manual');
    p = actions.replaceAutoTyreWalls(p, [{ points: [vec(0, 0), vec(5, 0)], closed: false }], look);
    p = actions.replaceAutoTyreWalls(p, [{ points: [vec(0, 0), vec(6, 0)], closed: false }, { points: [vec(0, 1), vec(6, 1)], closed: false }], look);
    expect(p.tyreWalls.map((w) => !!w.auto)).toEqual([false, true, true]);
    p = actions.updateTyreWall(p, 'manual', { layers: 4 });
    expect(p.tyreWalls[0].layers).toBe(4);
    p = actions.removeTyreWallVertex(p, 'manual', 0);
    expect(p.tyreWalls.some((w) => w.id === 'manual')).toBe(false);
    expect(actions.addTyreWall(p, [ll(0, 0)], look)).toBe(p);
  });

  it('un proyecto guardado sin muros ni árboles se abre con listas vacías', () => {
    const { tyreWalls: _w, trees: _t, ...old } = ovalProject();
    const opened = projectFromJson(old);
    expect(opened.ok && opened.project.tyreWalls).toEqual([]);
    expect(opened.ok && opened.project.trees).toEqual([]);
  });
});

describe('exportación del escenario', () => {
  function sceneryProject(): TrackProject {
    let p = actions.addTyreWall(ovalProject(), [ll(40, 70), ll(60, 70)], { layers: 3, style: 'redWhite' });
    p = actions.addTrees(p, [
      { position: vec(-70, 70), kind: 'broadleaf', height: 10 },
      { position: vec(-70, -70), kind: 'conifer', height: 12 },
    ]);
    return p;
  }

  it('neumáticos y árboles visibles, con su altura, y colisionadores invisibles', () => {
    const files = buildTrackFiles(sceneryProject(), { trackId: 'atc_test', perimeterWalls: false, satellite: null });
    const nodes = flatten(readKn5(files['atc_test.kn5']).root).filter((n) => n.mesh);
    const named = (prefix: string): Kn5Node[] => nodes.filter((n) => n.name.startsWith(prefix));
    for (const prefix of ['TYRES_RED_', 'TYRES_WHITE_', 'TREE_TRUNK_', 'TREE_BROADLEAF_', 'TREE_CONIFER_']) {
      expect(named(prefix).length, prefix).toBeGreaterThan(0);
      expect(named(prefix).every((n) => n.mesh!.renderable && n.mesh!.castShadows)).toBe(true);
    }
    expect(Math.max(...named('TYRES_').flatMap(ys))).toBeCloseTo(3 * TYRE_HEIGHT_M, 5);
    const crownTop = (prefix: string): number => Math.max(...named(prefix).flatMap(ys));
    expect(crownTop('TREE_BROADLEAF_')).toBeGreaterThan(8.5);
    expect(crownTop('TREE_BROADLEAF_')).toBeLessThan(11);
    expect(crownTop('TREE_CONIFER_')).toBeCloseTo(12 * (0.12 + 0.57 + 0.3), 1);
    const colliders = named('1WALL_SCENERY');
    expect(colliders.length).toBeGreaterThan(0);
    expect(colliders.every((n) => !n.mesh!.renderable)).toBe(true);
    // El colisionador del muro va en la cara de los neumáticos (a ±radio de la línea, y = 70).
    const zs = colliders.flatMap((n) => [...n.mesh!.positions].filter((_, i) => i % 3 === 2));
    expect(zs.some((z) => Math.abs(z + 70 - TYRE_OUTER_RADIUS_M) < 1e-3)).toBe(true);
    expect(zs.some((z) => Math.abs(z + 70 + TYRE_OUTER_RADIUS_M) < 1e-3)).toBe(true);
  });

  it('avisa de muros y árboles sobre la pista', () => {
    const clean = sceneryProject();
    expect(sceneryOnTrack(buildScene(clean)!)).toEqual({ walls: 0, trees: 0 });
    // Un muro que cruza la recta derecha del óvalo (x ≈ 30) y un árbol sobre el eje.
    let p = actions.addTyreWall(clean, [ll(20, 0), ll(40, 0)], { layers: 2, style: 'black' });
    const onAxis = buildScene(clean)!.track!.samples[40].position;
    p = actions.addTrees(p, [{ position: onAxis, kind: 'conifer', height: 8 }]);
    const scene = buildScene(p)!;
    expect(sceneryOnTrack(scene)).toEqual({ walls: 1, trees: 1 });
    const warnings = exportWarnings(p, scene).join(' ');
    expect(warnings).toContain('Un muro de neumáticos pisa la pista');
    expect(warnings).toContain('Un árbol ha quedado sobre la pista');
  });

  it('la misma forma en cada exportación (sale del id de cada árbol)', () => {
    const project = sceneryProject();
    const a = buildTrackFiles(project, { trackId: 'atc_test', perimeterWalls: false, satellite: null })['atc_test.kn5'];
    const b = buildTrackFiles(project, { trackId: 'atc_test', perimeterWalls: false, satellite: null })['atc_test.kn5'];
    expect(a).toEqual(b);
    expect(hashString('abc')).toBe(hashString('abc'));
    expect(hashString('abc')).not.toBe(hashString('abd'));
  });
});
