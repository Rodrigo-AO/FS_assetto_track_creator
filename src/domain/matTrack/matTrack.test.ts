import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { gridPoses } from '../../export/ac/trackScene';
import { readKn5 } from '../../export/ac/kn5Reader';
import { buildTrackFiles, validateForExport } from '../../export/trackPackage';
import { ll } from '../../test/fixtures';
import { writeMat } from '../../test/matWriter';
import { distance, vec, type Vec2 } from '../geometry/vec2';
import { pointInRing } from '../geometry/polygon';
import { buildScene } from '../project/scene';
import { createEmptyProject } from '../project/types';
import { buildTrackGeometry } from '../track/centerline';
import { applyTrackPreset, presetFits, type TrackPreset } from '../trackPresets/trackPresets';
import type { PresetLayout } from '../trackPresets/types';
import { readMatFile } from './matFile';
import { areaAround, DEFAULT_MAT_OPTIONS, ENTRY_M, EXIT_M, trackFromCenterline, trackFromMat, type MatCenterline, type MatTrackResult } from './matTrack';
import { pchip } from './pchip';
import { cubicSpline } from './spline';

const v = (p: readonly [number, number]): Vec2 => vec(p[0], p[1]);
const geometryOf = (layout: PresetLayout, step = 0.05) =>
  buildTrackGeometry(
    layout.anchors.map((a) => ({ position: v(a.p), handleIn: v(a.in), handleOut: v(a.out), widthLeft: a.left, widthRight: a.right })),
    layout.closed,
    step,
  )!;
const ok = (r: MatTrackResult) => {
  if (!r.ok) throw new Error(r.error);
  return r;
};
const centerline = (pts: readonly Vec2[], extra: Partial<MatCenterline> = {}): MatCenterline => ({
  x: pts.map((p) => p.x),
  y: pts.map((p) => p.y),
  wLeft: null,
  wRight: null,
  z: null,
  ...extra,
});

/** Circunferencia de radio r recorrida en antihorario, con un punto cada `step` m y el último repitiendo el primero. */
function circle(r: number, step: number): Vec2[] {
  const n = Math.round((2 * Math.PI * r) / step);
  return Array.from({ length: n + 1 }, (_, i) => vec(r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n)));
}

/** Eslalon abierto: y = 6·sin(x/12), de x = 0 a 120 m, un punto cada 0,1 m. */
function slalom(): Vec2[] {
  return Array.from({ length: 1201 }, (_, i) => vec(i * 0.1, 6 * Math.sin((i * 0.1) / 12)));
}

describe('lectura de .mat (formato 5)', () => {
  it('lee vectores comprimidos y sin comprimir, texto y estructuras', () => {
    for (const compress of [true, false]) {
      const vars = readMatFile(writeMat({ x: [1, 2.5, -3], name: 'FSG', circuito: { y: [4, 5], w_left: [1.5] } }, compress));
      expect(vars.x).toMatchObject({ kind: 'numeric', dims: [1, 3] });
      expect(Array.from((vars.x as { data: Float64Array }).data)).toEqual([1, 2.5, -3]);
      expect(vars.name).toMatchObject({ kind: 'char', text: 'FSG' });
      expect(vars.circuito.kind).toBe('struct');
      const fields = (vars.circuito as { fields: Record<string, { data: Float64Array }> }).fields;
      expect(Array.from(fields.y.data)).toEqual([4, 5]);
      expect(Array.from(fields.w_left.data)).toEqual([1.5]);
    }
  });

  it('rechaza lo que no es un .mat de formato 5 con un mensaje claro', () => {
    expect(() => readMatFile(new TextEncoder().encode('hola'))).toThrow(/pequeño/);
    expect(() => readMatFile(new Uint8Array(200).fill(65))).toThrow(/no es un \.mat/);
    const v73 = writeMat({ x: [1] });
    v73.set(new TextEncoder().encode('MATLAB 7.3 MAT-file'));
    expect(() => readMatFile(v73)).toThrow(/-v7/);
    expect(trackFromMat(writeMat({ a: [1, 2] }))).toEqual({ ok: false, error: expect.stringContaining('«x» e «y»') });
  });

  it('encuentra el eje dentro de una estructura (circuito.x, circuito.y)', () => {
    const pts = circle(20, 2);
    const r = ok(trackFromMat(writeMat({ circuito: { x: pts.map((p) => p.x), y: pts.map((p) => p.y) } })));
    expect(r.info.closed).toBe(true);
  });
});

describe('interpolación', () => {
  it('pchip coincide con interp1(..., "pchip") de MATLAB', () => {
    const f = pchip([0, 1, 2], [0, 1, 0]);
    expect(f.value(0.5)).toBeCloseTo(0.75, 12); // pchip([0 1 2], [0 1 0], 0.5) en MATLAB
    expect(f.value(1)).toBe(1);
    // Monótona: no se pasa de los datos en un escalón.
    const step = pchip([0, 1, 2, 3], [0, 0, 1, 1]);
    for (let t = 0; t <= 3; t += 0.05) expect(step.value(t)).toBeGreaterThanOrEqual(-1e-12);
    for (let t = 0; t <= 3; t += 0.05) expect(step.value(t)).toBeLessThanOrEqual(1 + 1e-12);
  });

  it('la spline pasa por los nodos y reproduce una parábola exactamente', () => {
    const xs = [0, 0.7, 1.5, 3, 3.2, 5];
    const f = cubicSpline(xs, xs.map((x) => x * x));
    xs.forEach((x) => expect(f.value(x)).toBeCloseTo(x * x, 12));
    for (let t = 0; t <= 5; t += 0.1) {
      expect(f.value(t)).toBeCloseTo(t * t, 10);
      expect(f.slope(t)).toBeCloseTo(2 * t, 9);
    }
  });
});

describe('circuito desde el eje de un .mat', () => {
  it('circuito cerrado: sigue la curva real a menos de 1 cm aunque los puntos estén a 2 m', () => {
    const r = ok(trackFromCenterline(centerline(circle(20, 2))));
    expect(r.info.closed).toBe(true);
    expect(r.layout.closed).toBe(true);
    expect(r.info.maxDeviation).toBeLessThan(0.0105);
    // No solo pasa por los puntos: entre ellos sigue siendo la circunferencia.
    const g = geometryOf(r.layout);
    for (const m of g.samples) expect(Math.abs(distance(m.position, vec(0, 0)) - 20)).toBeLessThan(0.012);
    expect(g.length).toBeCloseTo(2 * Math.PI * 20, 1);
    expect(r.info.minRadius).toBeGreaterThan(19.5);
    // Sin anchos en el archivo: el de la opción, con aviso.
    expect(r.info.hasWidths).toBe(false);
    expect(r.layout.anchors.every((a) => a.left === 1.5 && a.right === 1.5)).toBe(true);
    expect(r.warnings.join(' ')).toMatch(/no trae anchos/);
    // Salida en el primer punto del archivo, perpendicular, y sin sectores.
    expect(r.layout.gate.left[0]).toBeCloseTo(20 - 2.5, 6); // izquierda = interior en antihorario
    expect(r.layout.gate.right[0]).toBeCloseTo(20 + 2.5, 6);
    expect(r.layout.sectors).toEqual([]);
    expect(r.info.entry).toBe(0);
  });

  it('respeta los anchos variables del archivo (w_left / w_right) a menos de 1 cm', () => {
    const pts = slalom();
    const wLeft = pts.map((p) => 1.5 + 0.5 * Math.sin(p.x / 20));
    // Ensanche de 1 m en 2 m de pista.
    const wRight = pts.map((p) => 1.5 + Math.min(1, Math.max(0, (p.x - 59) / 2)));
    const r = ok(trackFromCenterline(centerline(pts, { wLeft, wRight })));
    expect(r.info.hasWidths).toBe(true);
    expect(r.info.maxDeviation).toBeLessThan(0.0105);
    expect(r.info.maxWidthDeviation).toBeLessThan(0.0105);
    const totals = wLeft.map((l, i) => l + wRight[i]);
    expect(r.info.widthRange[0]).toBeCloseTo(Math.min(...totals), 6);
    expect(r.info.widthRange[1]).toBeCloseTo(Math.max(...totals), 6);
    expect(r.warnings.some((w) => /anchos/.test(w))).toBe(false);
  });

  it('trazado abierto: recta de entrada para la parrilla, meta como primer sector y frenada con conos naranjas', () => {
    const pts = slalom();
    const r = ok(trackFromCenterline(centerline(pts)));
    expect(r.info.closed).toBe(false);
    expect(r.info.entry).toBe(ENTRY_M);
    expect(r.info.exit).toBe(EXIT_M);
    // El tramo cronometrado mide lo que el eje del archivo.
    expect(r.info.trackLength).toBeCloseTo(r.info.fileLength, 1);
    // Salida en el primer punto y meta (sector) en el último.
    const mid = (g: { left: readonly [number, number]; right: readonly [number, number] }) => vec((g.left[0] + g.right[0]) / 2, (g.left[1] + g.right[1]) / 2);
    expect(distance(mid(r.layout.gate), pts[0])).toBeLessThan(1e-9);
    expect(r.layout.sectors).toHaveLength(1);
    expect(distance(mid(r.layout.sectors![0]), pts[pts.length - 1])).toBeLessThan(1e-9);
    // Conos: azules y amarillos en el tramo cronometrado, naranjas fuera, y dos pares grandes en cada línea.
    const cones = r.layout.cones;
    expect(cones.filter((c) => c.color === 'orangeBig')).toHaveLength(8);
    const orange = cones.filter((c) => c.color === 'orange');
    expect(orange.length).toBeGreaterThan(0);
    expect(orange.every((c) => c.p[0] < 0 || c.p[0] > 120)).toBe(true);
    expect(cones.filter((c) => c.color === 'blue' || c.color === 'yellow').every((c) => c.p[0] > -0.5 && c.p[0] < 120.5)).toBe(true);

    // Colocado y exportado: la parrilla queda en la recta de entrada, antes de la salida.
    const preset: TrackPreset = { id: 'mat', name: 'Eslalon', description: '', layout: r.layout, home: null };
    const placement = { center: ll(0, 0), rotationDeg: 0 };
    const p = applyTrackPreset({ ...createEmptyProject(), area: areaAround(r.layout, placement) }, preset, placement);
    const scene = buildScene(p)!;
    expect(validateForExport(p, scene)).toEqual([]);
    const grid = gridPoses(scene, scene.startFinish!, 4, p.track.startOffset);
    const start = scene.projection.toLocal(ll(0, 0));
    for (const pose of grid) {
      expect(pose.position.x).toBeLessThan(start.x - 3);
      expect(pose.position.x).toBeGreaterThan(start.x - ENTRY_M);
    }
    const files = buildTrackFiles(p, { trackId: 'atc_mat', perimeterWalls: false, satellite: null });
    const names = readKn5(files['atc_mat.kn5']).root.children.map((n) => n.name);
    expect(names).toEqual(expect.arrayContaining(['AC_TIME_0_L', 'AC_TIME_1_L', 'AC_START_0', 'AC_START_3']));
  });

  it('el área automática contiene el circuito colocado, girado o no', () => {
    const r = ok(trackFromCenterline(centerline(slalom())));
    for (const rotationDeg of [0, 37, 90]) {
      const placement = { center: ll(10, -5), rotationDeg };
      const area = areaAround(r.layout, placement);
      expect(presetFits(r.layout, placement, area)).toBe(true);
      const preset: TrackPreset = { id: 'mat', name: 'x', description: '', layout: r.layout, home: null };
      const scene = buildScene(applyTrackPreset({ ...createEmptyProject(), area }, preset, placement))!;
      expect(scene.track!.samples.every((m) => pointInRing(m.position, scene.area))).toBe(true);
    }
  });

  it('avisa de la altura que no se importa, de los cruces y de los anchos fuera de rango', () => {
    const pts = slalom();
    const z = pts.map((p) => p.x / 100);
    expect(ok(trackFromCenterline(centerline(pts, { z }))).warnings.join(' ')).toMatch(/altura.*no se importa/);
    // Ocho: el trazado se cruza.
    const eight = Array.from({ length: 2001 }, (_, i) => {
      const t = (2 * Math.PI * i) / 2000;
      return vec(30 * Math.sin(t), 15 * Math.sin(2 * t));
    });
    expect(ok(trackFromCenterline(centerline(eight))).warnings.join(' ')).toMatch(/pasa a .* de sí mismo/);
    const narrow = pts.map(() => 0.2);
    expect(ok(trackFromCenterline(centerline(pts, { wLeft: narrow, wRight: narrow }))).warnings.join(' ')).toMatch(/semiancho/);
  });

  it('más tolerancia, menos nodos; errores claros con datos malos', () => {
    const pts = circle(12, 1.5);
    const fine = ok(trackFromCenterline(centerline(pts)));
    const coarse = ok(trackFromCenterline(centerline(pts), { ...DEFAULT_MAT_OPTIONS, tolerance: 0.1 }));
    expect(coarse.info.anchors).toBeLessThanOrEqual(fine.info.anchors);
    expect(coarse.info.maxDeviation).toBeLessThan(0.105);
    expect(trackFromCenterline({ x: [0, 1], y: [0], wLeft: null, wRight: null, z: null })).toMatchObject({ ok: false });
    expect(trackFromCenterline(centerline([vec(1, 1), vec(1, 1)]))).toMatchObject({ ok: false });
    expect(trackFromCenterline({ x: [0, NaN, 2], y: [0, 1, 2], wLeft: null, wRight: null, z: null })).toMatchObject({ ok: false });
  });
});

// Circuitos reales del simulador de tiempo por vuelta, si están en el repositorio (mat-tracks/).
const REAL = 'mat-tracks';
describe.skipIf(!existsSync(`${REAL}/AutoX_FSG25_fixed.mat`) || !existsSync(`${REAL}/AutoX_FSMost_26.mat`))('circuitos reales (mat-tracks/)', () => {
  const load = (name: string) => ok(trackFromMat(new Uint8Array(readFileSync(`${REAL}/${name}`))));

  it('AutoX_FSG25_fixed: cerrado, a 1 cm del archivo y con su longitud', () => {
    const r = load('AutoX_FSG25_fixed.mat');
    expect(r.info.closed).toBe(true);
    expect(r.info.points).toBe(931);
    expect(r.info.maxDeviation).toBeLessThan(0.0105);
    expect(Math.abs(r.info.trackLength - r.info.fileLength) / r.info.fileLength).toBeLessThan(0.001);
    // Colocado con el área automática, se exporta completo (línea de IA incluida).
    const preset: TrackPreset = { id: 'mat', name: 'FSG25', description: '', layout: r.layout, home: null };
    const placement = { center: ll(0, 0), rotationDeg: 25 };
    const p = applyTrackPreset({ ...createEmptyProject(), area: areaAround(r.layout, placement) }, preset, placement);
    const files = buildTrackFiles(p, { trackId: 'atc_fsg25', perimeterWalls: true, satellite: null });
    expect(Object.keys(files)).toEqual(expect.arrayContaining(['atc_fsg25.kn5', 'ai/fast_lane.ai']));
  });

  it('AutoX_FSMost_26: abierto, 3 m de ancho del archivo, salida y meta, y aviso de la altura', () => {
    const r = load('AutoX_FSMost_26.mat');
    expect(r.info.closed).toBe(false);
    expect(r.info.hasWidths).toBe(true);
    expect(r.info.widthRange[0]).toBeCloseTo(3, 6);
    expect(r.info.widthRange[1]).toBeCloseTo(3, 6);
    expect(r.info.maxDeviation).toBeLessThan(0.0105);
    expect(r.info.maxWidthDeviation).toBeLessThan(0.001);
    expect(Math.abs(r.info.trackLength - r.info.fileLength) / r.info.fileLength).toBeLessThan(0.001);
    expect(r.layout.sectors).toHaveLength(1);
    expect(r.warnings.join(' ')).toMatch(/altura/);
    expect(r.warnings.join(' ')).not.toMatch(/sí mismo|recta de entrada/);
  });
});
