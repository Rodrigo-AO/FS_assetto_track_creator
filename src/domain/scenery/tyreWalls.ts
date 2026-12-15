/**
 * Muros de neumáticos: pilas de neumáticos de turismo tumbados, una junto a otra a lo largo de una
 * línea. Aquí se decide dónde va cada pila y de qué color; la malla está en export/ac/sceneryMeshes.
 */
import { pointInRing, type Ring } from '../geometry/polygon';
import { simplify } from '../geometry/polyline';
import { add, distance, lerp, scale, type Vec2 } from '../geometry/vec2';
import type { TyreWallStyle } from '../project/types';
import type { TrackGeometry } from '../track/centerline';
import { trackClearance } from './proximity';

/** Neumático de turismo (≈ 205/55 R16) tumbado: radio exterior, radio del hueco y alto (m). */
export const TYRE_OUTER_RADIUS_M = 0.31;
export const TYRE_INNER_RADIUS_M = 0.2;
export const TYRE_HEIGHT_M = 0.21;
/** Distancia entre centros de pilas contiguas: se tocan. */
export const TYRE_PITCH_M = TYRE_OUTER_RADIUS_M * 2;

export const TYRE_WALL_MIN_LAYERS = 1;
export const TYRE_WALL_MAX_LAYERS = 5;
export const TYRE_WALL_DEFAULT_LAYERS = 3;
/** Distancia por defecto del borde de la pista a la cara del muro (m), al rodear la pista. */
export const TYRE_WALL_DEFAULT_OFFSET_M = 3;
/** Tramos automáticos más cortos que esto (m) no se ponen. */
const MIN_AUTO_RUN_M = 4;
/** Tolerancia con la que se simplifica la línea de un muro automático (m). */
const AUTO_SIMPLIFY_M = 0.02;
/** Holgura al comparar la distancia a la pista (anchos que varían, muestreo cada 0,5 m). */
const AUTO_CLEARANCE_SLACK_M = 0.1;

export type TyreColor = 'black' | 'red' | 'white';

export const TYRE_COLORS: Readonly<Record<TyreColor, { readonly rgb: readonly [number, number, number] }>> = {
  black: { rgb: [30, 30, 32] },
  red: { rgb: [178, 28, 30] },
  white: { rgb: [226, 226, 220] },
};

export const TYRE_WALL_STYLES: readonly TyreWallStyle[] = ['black', 'redWhite', 'white'];

export const TYRE_WALL_SPECS: Readonly<Record<TyreWallStyle, { readonly label: string; readonly colors: readonly TyreColor[]; readonly mapColor: string }>> = {
  black: { label: 'Negro', colors: ['black'], mapColor: '#1C1C1E' },
  redWhite: { label: 'Rojo y blanco', colors: ['red', 'white'], mapColor: '#D0302F' },
  white: { label: 'Blanco', colors: ['white'], mapColor: '#F2F2EC' },
};

/** Alto del muro (m). */
export const tyreWallHeight = (layers: number): number => layers * TYRE_HEIGHT_M;

export interface TyreStack {
  readonly position: Vec2;
  readonly color: TyreColor;
}

/** Longitud de la línea del muro (m). */
export function wallLength(points: readonly Vec2[], closed: boolean): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += distance(points[i - 1], points[i]);
  if (closed && points.length > 2) total += distance(points[points.length - 1], points[0]);
  return total;
}

/**
 * Centros de las pilas a lo largo de la línea, tocándose. En una línea abierta, la primera y la
 * última pila quedan dentro de sus extremos; en una cerrada, el paso se ajusta para que cierren.
 */
export function tyreStacks(points: readonly Vec2[], closed: boolean, style: TyreWallStyle): TyreStack[] {
  if (points.length === 0) return [];
  const path = closed && points.length > 2 ? [...points, points[0]] : [...points];
  const total = wallLength(points, closed && points.length > 2);
  const colors = TYRE_WALL_SPECS[style].colors;
  const at = (s: number): Vec2 => {
    let left = s;
    for (let i = 1; i < path.length; i++) {
      const seg = distance(path[i - 1], path[i]);
      if (left <= seg || i === path.length - 1) return seg > 0 ? lerp(path[i - 1], path[i], Math.min(1, left / seg)) : path[i];
      left -= seg;
    }
    return path[0];
  };
  let offsets: number[];
  if (closed && points.length > 2) {
    const n = Math.max(3, Math.round(total / TYRE_PITCH_M));
    offsets = Array.from({ length: n }, (_, i) => (i * total) / n);
  } else if (total < TYRE_PITCH_M) {
    offsets = [total / 2];
  } else {
    const n = Math.floor((total - TYRE_PITCH_M) / TYRE_PITCH_M) + 1;
    const start = (total - (n - 1) * TYRE_PITCH_M) / 2;
    offsets = Array.from({ length: n }, (_, i) => start + i * TYRE_PITCH_M);
  }
  return offsets.map((s, i) => ({ position: at(s), color: colors[i % colors.length] }));
}

export interface AutoWall {
  readonly points: Vec2[];
  readonly closed: boolean;
}

/**
 * Muros a ambos lados del trazado, con la cara a `offset` metros del borde de la pista. Se quitan
 * los tramos que quedarían más cerca de otra parte del trazado (horquillas, rectas paralelas), los
 * del interior de las curvas cerradas y los que salen del área.
 */
export function trackSideWalls(track: TrackGeometry, area: Ring, offset: number): AutoWall[] {
  const clearance = trackClearance(track);
  const along = offset + TYRE_OUTER_RADIUS_M;
  const walls: AutoWall[] = [];
  for (const side of [1, -1] as const) {
    const pts = track.samples.map((s) => add(s.position, scale(s.normal, side * ((side === 1 ? s.widthLeft : s.widthRight) + along))));
    const keep = pts.map((p) => pointInRing(p, area) && clearance(p) >= along - AUTO_CLEARANCE_SLACK_M);
    const runs: Vec2[][] = [];
    let current: Vec2[] = [];
    pts.forEach((p, i) => {
      if (keep[i]) current.push(p);
      else if (current.length) {
        runs.push(current);
        current = [];
      }
    });
    if (current.length) runs.push(current);
    let closed = false;
    if (track.closed && runs.length) {
      if (keep.every(Boolean)) closed = true;
      // El tramo que cruza el inicio del trazado se une con el del final.
      else if (keep[0] && keep[keep.length - 1] && runs.length > 1) runs[0] = [...runs.pop()!, ...runs[0]];
    }
    for (const run of runs) {
      if (wallLength(run, closed) < MIN_AUTO_RUN_M) continue;
      walls.push({ points: simplify(run, AUTO_SIMPLIFY_M), closed });
    }
  }
  return walls;
}
