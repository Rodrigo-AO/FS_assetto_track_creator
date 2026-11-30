import { describe, expect, it } from 'vitest';
import { ovalProject } from '../../test/fixtures';
import { buildScene, type Scene } from '../../domain/project/scene';
import { createEmptyProject } from '../../domain/project/types';
import { vec } from '../../domain/geometry/vec2';
import { buildTrackGeometry, type TrackGeometry } from '../../domain/track/centerline';
import { gateTrackPosition } from '../../domain/track/gates';
import { distance } from '../../domain/geometry/vec2';
import { AI_SPLINE_FILE, buildAiSpline, encodeAiSpline, splineFraction } from './aiSpline';
import { CAMERA_SETS, camerasIni, tvCameras } from './cameras';
import { FLAT_GROUND } from './meshes';
import { buildTrackModel } from './trackScene';
import { buildTrackFiles } from '../trackPackage';

/** Circunferencia de radio r recorrida a izquierdas (antihoraria), con 16 nodos. */
function circle(r: number, closed = true): TrackGeometry {
  const anchors = Array.from({ length: 16 }, (_, i) => {
    const a = (i / 16) * 2 * Math.PI;
    return { position: vec(r * Math.cos(a), r * Math.sin(a)), handleIn: null, handleOut: null, widthLeft: 2, widthRight: 3 };
  });
  return buildTrackGeometry(anchors, closed)!;
}

/** Lee un fast_lane.ai como lo hace AC (formato comprobado con los de Kunos). */
function readAi(data: Uint8Array) {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let p = 0;
  const i32 = (): number => ((p += 4), v.getInt32(p - 4, true));
  const f32 = (): number => ((p += 4), v.getFloat32(p - 4, true));
  const version = i32();
  const n = i32();
  i32();
  i32();
  const points = Array.from({ length: n }, () => ({ x: f32(), y: f32(), z: f32(), length: f32(), id: i32() }));
  const extraCount = i32();
  const extras = Array.from({ length: extraCount }, () => Array.from({ length: 18 }, f32));
  const hasGrid = i32();
  const max = [f32(), f32(), f32()];
  const min = [f32(), f32(), f32()];
  const neighbours = i32();
  const cell = f32();
  const nx = i32();
  const cells = Array.from({ length: nx }, () => Array.from({ length: i32() }, () => Array.from({ length: i32() }, i32)));
  return { version, points, extras, hasGrid, max, min, neighbours, cell, cells, rest: data.length - p };
}

describe('línea de IA (ai/fast_lane.ai)', () => {
  it('circuito cerrado: empieza en la salida/meta y la posición normalizada da la vuelta en ella', () => {
    const track = circle(40);
    const start = track.length / 4;
    const spline = buildAiSpline(track, start, FLAT_GROUND);
    expect(spline.points.length).toBe(Math.round(track.length / 1.5));
    expect(spline.totalLength).toBeCloseTo(track.length, 6);
    // Primer punto: el de la salida (s = L/4 en la circunferencia: (0, 40) → AC (0, 0, −40)).
    const [x, , z] = spline.points[0].position;
    expect(Math.hypot(x - 0, z + 40)).toBeLessThan(0.2);
    expect(splineFraction(spline, start)).toBeCloseTo(0, 9);
    expect(splineFraction(spline, start - 4)).toBeCloseTo(1 - 4 / track.length, 6);
    expect(splineFraction(spline, start + track.length / 2)).toBeCloseTo(0.5, 6);
    for (const [i, pt] of spline.points.entries()) {
      expect(pt.length).toBeCloseTo((i * track.length) / spline.points.length, 4);
      // Curva a izquierdas de 40 m: sentido +1, radio ~40 m y velocidad por debajo del límite.
      expect(pt.direction).toBe(1);
      expect(pt.radius).toBeGreaterThan(34);
      expect(pt.radius).toBeLessThan(46);
      expect(pt.speed).toBeCloseTo(Math.sqrt(1.4 * 9.81 * pt.radius), 0);
      expect(pt.normal[1]).toBeCloseTo(1, 6);
      expect([pt.sideLeft, pt.sideRight]).toEqual([2, 3]);
    }
    const meanRadius = spline.points.reduce((sum, pt) => sum + pt.radius, 0) / spline.points.length;
    expect(meanRadius).toBeGreaterThan(38);
    expect(meanRadius).toBeLessThan(42);
  });

  it('se escribe con el formato de los .ai de Kunos (versión 7 con rejilla de vecinos)', () => {
    const track = circle(30);
    const spline = buildAiSpline(track, 0, (p) => 0.05 * p.x);
    const ai = readAi(encodeAiSpline(spline));
    expect(ai.version).toBe(7);
    expect(ai.rest).toBe(0);
    expect(ai.points.length).toBe(spline.points.length);
    expect(ai.extras.length).toBe(spline.points.length);
    expect(ai.points.map((p) => p.id)).toEqual(spline.points.map((_, i) => i));
    // Altura del suelo y avance con su pendiente (grade = componente vertical del avance).
    const first = ai.points[0];
    expect(first.y).toBeCloseTo(0.05 * first.x, 4);
    for (const e of ai.extras) expect(e[17]).toBeCloseTo(e[14], 6);
    expect(ai.hasGrid).toBe(1);
    expect(ai.neighbours).toBe(10);
    expect(ai.min[0]).toBeCloseTo(Math.min(...ai.points.map((p) => p.x)) - 50, 3);
    // Cada celda lista los 10 puntos más cercanos a su centro, de cerca a lejos.
    for (const [ix, iz] of [[0, 0], [20, 30], [ai.cells.length - 1, 5]]) {
      const cx = ai.min[0] + (ix + 0.5) * ai.cell;
      const cz = ai.min[2] + (iz + 0.5) * ai.cell;
      const byDistance = ai.points.map((p, i) => [Math.hypot(p.x - cx, p.z - cz), i]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      expect(ai.cells[ix][iz]).toEqual(byDistance.slice(0, 10).map(([, i]) => i));
    }
  });

  it('trazado abierto: de un extremo al otro, y AC cierra la línea del último punto al primero', () => {
    const anchors = [vec(0, 0), vec(0, 100)].map((p) => ({ position: p, handleIn: null, handleOut: null, widthLeft: 1.5, widthRight: 1.5 }));
    const track = buildTrackGeometry(anchors, false)!;
    const spline = buildAiSpline(track, 37, FLAT_GROUND);
    expect(spline.start).toBe(0);
    expect(spline.points[0].position[2]).toBeCloseTo(0, 6);
    expect(spline.points.at(-1)!.position[2]).toBeCloseTo(-100, 6);
    expect(spline.totalLength).toBeCloseTo(200, 3);
    expect(splineFraction(spline, 50)).toBeCloseTo(0.25, 6);
    // Recta: sin giro, a fondo, y parada al principio (sale de parado).
    expect(spline.points[0].speed).toBe(0);
    expect(spline.points.at(-2)!.speed).toBeGreaterThan(spline.points[1].speed);
  });
});

describe('cámaras TV de la repetición', () => {
  const scene = buildScene(ovalProject()) as Scene;
  const track = scene.track!;
  const start = gateTrackPosition(track, scene.startFinish!);
  const spline = buildAiSpline(track, start, FLAT_GROUND);

  it('reparten la vuelta en tramos seguidos desde la salida/meta, del 0 al 1', () => {
    for (const spec of CAMERA_SETS) {
      const cams = tvCameras(track, spline, scene.area, FLAT_GROUND, spec);
      expect(cams.length).toBe(Math.max(3, Math.round(track.length / spec.spacing)));
      expect(cams[0].inPoint).toBe(0);
      expect(cams.at(-1)!.outPoint).toBe(1);
      cams.slice(1).forEach((c, i) => expect(c.inPoint).toBeCloseTo(cams[i].outPoint, 9));
    }
  });

  it('cada cámara está fuera de la pista, dentro del área, a su altura y mirando a su tramo', () => {
    for (const spec of CAMERA_SETS) {
      for (const cam of tvCameras(track, spline, scene.area, FLAT_GROUND, spec)) {
        const plane = vec(cam.position[0], -cam.position[2]);
        const nearest = Math.min(...track.samples.map((m) => distance(m.position, plane)));
        expect(nearest).toBeGreaterThanOrEqual(1.5 + 2 - 1e-6);
        expect(Math.abs(plane.x)).toBeLessThan(100);
        expect(Math.abs(plane.y)).toBeLessThan(100);
        expect(cam.position[1]).toBe(spec.height);
        // Hacia abajo, y avance/arriba ortonormales con el arriba hacia el cielo.
        expect(cam.forward[1]).toBeLessThan(0);
        expect(Math.hypot(...cam.forward)).toBeCloseTo(1, 6);
        expect(Math.hypot(...cam.up)).toBeCloseTo(1, 6);
        expect(cam.forward[0] * cam.up[0] + cam.forward[1] * cam.up[1] + cam.forward[2] * cam.up[2]).toBeCloseTo(0, 6);
        expect(cam.up[1]).toBeGreaterThan(0.5);
      }
    }
  });

  it('cameras.ini con la cabecera y las claves de los de Kunos', () => {
    const spec = CAMERA_SETS[0];
    const ini = camerasIni(spec, tvCameras(track, spline, scene.area, FLAT_GROUND, spec));
    expect(ini.startsWith('[HEADER]\r\nVERSION=3\r\nCAMERA_COUNT=')).toBe(true);
    expect(ini).toContain(`SET_NAME=${spec.name}`);
    for (const key of ['POSITION=', 'FORWARD=', 'UP=', 'MIN_FOV=', 'MAX_FOV=', 'IN_POINT=', 'OUT_POINT=', 'NEAR_PLANE=', 'IS_FIXED=0']) {
      expect(ini).toContain(key);
    }
  });
});

describe('exportación: línea de IA, cámaras y asfalto', () => {
  it('solo con trazado: sin él no hay línea de IA ni cámaras', () => {
    const files = buildTrackFiles(ovalProject(), { trackId: 'atc_test', perimeterWalls: false, satellite: null });
    expect(files[AI_SPLINE_FILE]).toBeDefined();
    expect(files['data/cameras.ini']).toBeDefined();
    const base = ovalProject();
    const bare = buildTrackFiles({ ...base, track: { ...base.track, anchors: [] } }, { trackId: 'atc_test', perimeterWalls: false, satellite: null });
    expect(Object.keys(bare).some((k) => k.startsWith('ai/') || k.includes('cameras'))).toBe(false);
  });

  it('el asfalto se ilumina más oscuro que el césped y la grava', () => {
    const project = ovalProject();
    const model = buildTrackModel(project, buildScene(project)!, { pitCount: 4, perimeterWalls: false, satellite: null });
    const prop = (material: string, name: string): number | undefined =>
      model.materials.find((m) => m.name === material)?.properties.find((p) => p.name === name)?.a;
    expect(prop('ATC_ASPHALT', 'ksDiffuse')).toBe(0.3);
    expect(prop('ATC_ASPHALT', 'ksAmbient')).toBe(0.3);
    expect(prop('ATC_GRAVEL', 'ksDiffuse')).toBe(0.45);
  });

  it('sin trazado (proyecto vacío con área) tampoco falla', () => {
    const project = { ...createEmptyProject(), area: ovalProject().area, startFinish: ovalProject().startFinish };
    expect(() => buildTrackFiles(project, { trackId: 'atc_vacio', perimeterWalls: false, satellite: null })).not.toThrow();
  });
});
