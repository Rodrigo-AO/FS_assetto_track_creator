/**
 * Distancia de un punto al borde del trazado (al asfalto), con un índice espacial de las muestras
 * del eje: la usan los muros de neumáticos automáticos y la plantación de árboles.
 */
import { dot, sub, type Vec2 } from '../geometry/vec2';
import type { TrackGeometry } from '../track/centerline';

/** Lado de las celdas del índice (m). */
const CELL_M = 4;
/** Más allá de esta distancia al borde (m) no interesa el valor exacto. */
export const PROXIMITY_RANGE_M = 40;

/**
 * Devuelve la distancia (m) del punto al borde más cercano del trazado: negativa si cae sobre la
 * pista; `PROXIMITY_RANGE_M` si está más lejos que eso.
 */
export type TrackClearance = (p: Vec2) => number;

const cache = new WeakMap<TrackGeometry, TrackClearance>();

export function trackClearance(track: TrackGeometry | null): TrackClearance {
  if (!track || track.samples.length === 0) return () => PROXIMITY_RANGE_M;
  const cached = cache.get(track);
  if (cached) return cached;
  const cells = new Map<string, number[]>();
  const key = (ix: number, iy: number): string => `${ix},${iy}`;
  let maxHalf = 0;
  track.samples.forEach((s, i) => {
    const k = key(Math.floor(s.position.x / CELL_M), Math.floor(s.position.y / CELL_M));
    let list = cells.get(k);
    if (!list) cells.set(k, (list = []));
    list.push(i);
    maxHalf = Math.max(maxHalf, s.widthLeft, s.widthRight);
  });
  const clearanceTo = (i: number, p: Vec2): number => {
    const s = track.samples[i];
    const v = sub(p, s.position);
    return Math.hypot(v.x, v.y) - (dot(v, s.normal) >= 0 ? s.widthLeft : s.widthRight);
  };
  const maxRing = Math.ceil((PROXIMITY_RANGE_M + maxHalf) / CELL_M) + 1;
  const fn: TrackClearance = (p) => {
    const cx = Math.floor(p.x / CELL_M);
    const cy = Math.floor(p.y / CELL_M);
    let best = Infinity;
    // Anillos de celdas cada vez más lejanos; tras el anillo k, lo no visto está a ≥ k·CELL_M del punto.
    for (let k = 0; k <= maxRing; k++) {
      for (let iy = cy - k; iy <= cy + k; iy++) {
        for (let ix = cx - k; ix <= cx + k; ix++) {
          if (Math.max(Math.abs(ix - cx), Math.abs(iy - cy)) !== k) continue;
          const list = cells.get(key(ix, iy));
          if (list) for (const i of list) best = Math.min(best, clearanceTo(i, p));
        }
      }
      if (best <= k * CELL_M - maxHalf) break;
    }
    return Math.min(best, PROXIMITY_RANGE_M);
  };
  cache.set(track, fn);
  return fn;
}
