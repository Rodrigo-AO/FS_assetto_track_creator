/**
 * Línea de IA de AC (`ai/fast_lane.ai`) generada desde el eje del trazado. AC la usa para la
 * posición normalizada de cada coche en la vuelta (0–1): de ella dependen el delta de tiempo frente
 * a la mejor vuelta (comparado punto a punto, cada ~1,5 m), el orden en carrera, las cámaras TV de
 * la repetición y la IA.
 *
 * Formato (versión 7, comprobado byte a byte con los .ai de Kunos instalados, p. ej. Magione y
 * Montmeló): cabecera `int32 versión, nº de puntos, tiempo de vuelta (0), nº de muestras (0)`; por
 * punto `float x, y, z, distancia acumulada, int32 id`; `int32 nº de extras` y por punto 18 floats
 * (velocidad, gas, freno, g lateral, radio, ancho izquierdo, ancho derecho, peralte, sentido de giro,
 * normal xyz, longitud del tramo, avance xyz, etiqueta, pendiente); y una rejilla de búsqueda:
 * `int32 1, float máx xyz, float mín xyz, int32 vecinos, float lado de celda, int32 nx` y, por
 * columna, `int32 nz` y por celda `int32 n` + los índices de los n puntos más cercanos a su centro.
 */
import type { Vec2 } from '../../domain/geometry/vec2';
import { leftNormal } from '../../domain/geometry/vec2';
import { pointAt, sampleAt, type TrackGeometry } from '../../domain/track/centerline';
import type { Ground, Vec3 } from './meshes';
import { toAc } from './meshes';

export const AI_SPLINE_FILE = 'ai/fast_lane.ai';

/** Separación entre puntos de la línea (m), la de las líneas de Kunos (1,4–1,6 m). */
const POINT_STEP_M = 1.5;
/** Puntos que lista cada celda de la rejilla (Kunos: 10). */
const GRID_NEIGHBOURS = 10;
/**
 * Lado de celda (Kunos: 10 m). Más fino en los circuitos de conos: con horquillas y eslálones los
 * dos tramos quedan a pocos metros y en una celda de 10 m los 10 vecinos serían todos del más cercano.
 */
const GRID_CELL_M = 2;
const GRID_MAX_CELLS = 80_000;
const GRID_MARGIN_M = 50;

/** Perfil de velocidad orientativo para la IA (un Formula Student). */
const G = 9.81;
const LATERAL_ACC = 1.4 * G;
const BRAKE_ACC = 1.2 * G;
const DRIVE_ACC = 0.6 * G;
const TOP_SPEED = 33;
const STRAIGHT_RADIUS_M = 10_000;
/** Puntos a cada lado para medir el radio de curva (~4,5 m). */
const RADIUS_SPAN = 3;

export interface AiSplinePoint {
  readonly position: Vec3;
  /** Distancia desde el primer punto (m). */
  readonly length: number;
  readonly speed: number;
  readonly gas: number;
  readonly brake: number;
  readonly latG: number;
  readonly radius: number;
  readonly sideLeft: number;
  readonly sideRight: number;
  /** 1 a izquierdas, −1 a derechas (convención de los .ai de Kunos). */
  readonly direction: number;
  readonly normal: Vec3;
  readonly segment: number;
  readonly forward: Vec3;
}

export interface AiSpline {
  readonly points: readonly AiSplinePoint[];
  /** Posición en el eje (m) del primer punto: la salida/meta en un circuito cerrado. */
  readonly start: number;
  /** Longitud total que usa AC para normalizar, incluido el tramo del último punto al primero. */
  readonly totalLength: number;
  readonly closed: boolean;
  readonly trackLength: number;
}

const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross3 = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len3 = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
const norm3 = (a: Vec3): Vec3 => {
  const l = len3(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** Radio de la circunferencia por tres puntos (plano) y su sentido de giro (+1 izquierda). */
function turn(a: Vec2, b: Vec2, c: Vec2): { radius: number; direction: number } {
  const ab = Math.hypot(b.x - a.x, b.y - a.y);
  const bc = Math.hypot(c.x - b.x, c.y - b.y);
  const ca = Math.hypot(a.x - c.x, a.y - c.y);
  const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
  const radius = Math.abs(cross) < 1e-9 ? STRAIGHT_RADIUS_M : Math.min(STRAIGHT_RADIUS_M, (ab * bc * ca) / (2 * Math.abs(cross)));
  return { radius, direction: cross < 0 ? -1 : 1 };
}

/** Velocidad máxima por punto: límite en curva y pasadas de frenada (hacia atrás) y aceleración. */
function speedProfile(radii: readonly number[], step: number, closed: boolean): number[] {
  const n = radii.length;
  const v = radii.map((r) => Math.min(TOP_SPEED, Math.sqrt(LATERAL_ACC * r)));
  const passes = closed ? 2 : 1;
  for (let pass = 0; pass < passes; pass++) {
    for (let k = n - 2 + (closed ? 1 : 0); k >= 0; k--) {
      const next = v[(k + 1) % n];
      v[k] = Math.min(v[k], Math.sqrt(next * next + 2 * BRAKE_ACC * step));
    }
  }
  const limit = [...v];
  v[0] = closed ? v[0] : 0;
  for (let pass = 0; pass < passes; pass++) {
    for (let k = 1; k < n + (closed ? 1 : 0); k++) {
      const prev = v[(k - 1 + n) % n];
      v[k % n] = Math.min(limit[k % n], Math.sqrt(prev * prev + 2 * DRIVE_ACC * step));
    }
  }
  return v;
}

/**
 * Línea de IA sobre el eje, empezando en `start` (m). En un circuito cerrado da la vuelta completa y
 * AC la cierra del último punto al primero; en uno abierto cubre de un extremo al otro.
 */
export function buildAiSpline(track: TrackGeometry, start: number, ground: Ground): AiSpline {
  const { closed, length: trackLength } = track;
  // Al menos tantos puntos como vecinos lista cada celda de la rejilla.
  const count = Math.max(2 * GRID_NEIGHBOURS, Math.round(trackLength / POINT_STEP_M) + (closed ? 0 : 1));
  const step = closed ? trackLength / count : trackLength / (count - 1);
  const first = closed ? start : 0;
  const at = Array.from({ length: count }, (_, i) => {
    const s = first + i * step;
    const p = pointAt(track, s);
    const m = sampleAt(track, s);
    return { s, plane: p.position, tangent: p.tangent, widthLeft: m.widthLeft, widthRight: m.widthRight };
  });
  const positions = at.map((a) => toAc(a.plane, ground(a.plane)));
  const neighbour = (i: number, d: number): Vec2 => at[closed ? (i + d + count) % count : Math.min(count - 1, Math.max(0, i + d))].plane;
  const turns = at.map((_, i) => turn(neighbour(i, -RADIUS_SPAN), at[i].plane, neighbour(i, RADIUS_SPAN)));
  const speeds = speedProfile(turns.map((t) => t.radius), step, closed);

  const points = at.map((a, i): AiSplinePoint => {
    const next = closed ? (i + 1) % count : Math.min(i + 1, count - 1);
    const prev = closed ? (i - 1 + count) % count : Math.max(i - 1, 0);
    const forward = norm3(next !== prev ? sub3(positions[next], positions[prev]) : toAc(a.tangent, 0));
    // Normal del suelo: derecha × avance (en el plano da +Y).
    const left = leftNormal(a.tangent);
    const side = 0.5;
    const rightPoint = { x: a.plane.x - left.x * side, y: a.plane.y - left.y * side };
    const leftPoint = { x: a.plane.x + left.x * side, y: a.plane.y + left.y * side };
    const right = sub3(toAc(rightPoint, ground(rightPoint)), toAc(leftPoint, ground(leftPoint)));
    const normal = norm3(cross3(right, forward));
    const speed = speeds[i];
    const nextSpeed = speeds[next];
    const decel = speed - nextSpeed;
    return {
      position: positions[i],
      length: i * step,
      speed,
      gas: decel > 1e-3 ? 0 : 1,
      brake: decel > 1e-3 ? Math.min(1, (speed * speed - nextSpeed * nextSpeed) / (2 * step * BRAKE_ACC)) : 0,
      latG: (speed * speed) / (turns[i].radius * G),
      radius: turns[i].radius,
      sideLeft: a.widthLeft,
      sideRight: a.widthRight,
      direction: turns[i].direction,
      normal,
      segment: closed || i < count - 1 ? step : 0,
      forward,
    };
  });
  const closing = len3(sub3(positions[0], positions[count - 1]));
  return { points, start: first, totalLength: (count - 1) * step + (closed ? step : closing), closed, trackLength };
}

/** Posición normalizada de AC (0–1) para una posición `s` (m) sobre el eje. */
export function splineFraction(spline: AiSpline, s: number): number {
  const along = spline.closed
    ? (((s - spline.start) % spline.trackLength) + spline.trackLength) % spline.trackLength
    : Math.min(Math.max(s, 0), spline.trackLength);
  return along / spline.totalLength;
}

/** Rejilla de búsqueda: para cada celda, los puntos más cercanos a su centro (de cerca a lejos). */
function searchGrid(points: readonly AiSplinePoint[]) {
  const xs = points.map((p) => p.position[0]);
  const zs = points.map((p) => p.position[2]);
  const min: [number, number] = [Math.min(...xs) - GRID_MARGIN_M, Math.min(...zs) - GRID_MARGIN_M];
  const max: [number, number] = [Math.max(...xs) + GRID_MARGIN_M, Math.max(...zs) + GRID_MARGIN_M];
  const cell = Math.max(GRID_CELL_M, Math.sqrt(((max[0] - min[0]) * (max[1] - min[1])) / GRID_MAX_CELLS));
  const nx = Math.max(1, Math.floor((max[0] - min[0]) / cell));
  const nz = Math.max(1, Math.floor((max[1] - min[1]) / cell));

  // Cubetas de 10 m para no comparar cada celda con todos los puntos.
  const bucket = 10;
  const buckets = new Map<string, number[]>();
  const key = (bx: number, bz: number): string => `${bx}_${bz}`;
  points.forEach((p, i) => {
    const k = key(Math.floor((p.position[0] - min[0]) / bucket), Math.floor((p.position[2] - min[1]) / bucket));
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k)!.push(i);
  });
  const k = Math.min(GRID_NEIGHBOURS, points.length);
  const nearest = (x: number, z: number): number[] => {
    const bx = Math.floor((x - min[0]) / bucket);
    const bz = Math.floor((z - min[1]) / bucket);
    const found: Array<[number, number]> = [];
    for (let ring = 0; ; ring++) {
      for (let dx = -ring; dx <= ring; dx++) {
        for (let dz = -ring; dz <= ring; dz++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue;
          for (const i of buckets.get(key(bx + dx, bz + dz)) ?? []) {
            found.push([Math.hypot(points[i].position[0] - x, points[i].position[2] - z), i]);
          }
        }
      }
      if (found.length >= k) {
        found.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
        // Lo que queda fuera de los anillos vistos está al menos a ring·bucket del centro.
        if (found[k - 1][0] <= ring * bucket || found.length === points.length) return found.slice(0, k).map((f) => f[1]);
      }
    }
  };
  const cells = Array.from({ length: nx }, (_, ix) =>
    Array.from({ length: nz }, (_, iz) => nearest(min[0] + (ix + 0.5) * cell, min[1] + (iz + 0.5) * cell)),
  );
  return { min, max, cell, cells };
}

/** Archivo `fast_lane.ai`. */
export function encodeAiSpline(spline: AiSpline): Uint8Array {
  const { points } = spline;
  const grid = searchGrid(points);
  const cellInts = grid.cells.reduce((sum, col) => sum + 1 + col.reduce((s, c) => s + 1 + c.length, 0), 0);
  const size = 16 + points.length * 20 + 4 + points.length * 72 + 4 + 24 + 4 + 4 + 4 + cellInts * 4;
  const view = new DataView(new ArrayBuffer(size));
  let o = 0;
  const i32 = (v: number): void => {
    view.setInt32(o, v, true);
    o += 4;
  };
  const f32 = (...vs: number[]): void => {
    for (const v of vs) {
      view.setFloat32(o, v, true);
      o += 4;
    }
  };
  i32(7);
  i32(points.length);
  i32(0);
  i32(0);
  points.forEach((p, i) => {
    f32(...p.position, p.length);
    i32(i);
  });
  i32(points.length);
  for (const p of points) {
    f32(p.speed, p.gas, p.brake, p.latG, p.radius, p.sideLeft, p.sideRight, 0, p.direction, ...p.normal, p.segment, ...p.forward, 0, p.forward[1]);
  }
  i32(1);
  f32(grid.max[0], 0, grid.max[1], grid.min[0], 0, grid.min[1]);
  i32(GRID_NEIGHBOURS);
  f32(grid.cell);
  i32(grid.cells.length);
  for (const column of grid.cells) {
    i32(column.length);
    for (const ids of column) {
      i32(ids.length);
      ids.forEach(i32);
    }
  }
  return new Uint8Array(view.buffer);
}
