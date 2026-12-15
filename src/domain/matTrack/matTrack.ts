/**
 * Circuito a partir de un .mat del simulador de tiempo por vuelta (DIN-LaptimeSimulator,
 * Script_Circuito.m): eje `x`, `y` en metros y, si los hay, anchos `w_left` / `w_right`.
 *
 * El eje pasa por todos los puntos del archivo (spline cúbica sobre la longitud de arco, la misma
 * parametrización que el simulador) y se ajusta con nodos Bézier hasta 1 cm; los anchos, igual. Sale un Track preset (plano propio: x este, y norte)
 * que se coloca y gira en el mapa como los demás. En un trazado abierto (AutoX: salida y meta en
 * sitios distintos) se añaden una recta de entrada para la parrilla y una de salida tras la meta; la
 * salida es la línea de vuelta de AC y la meta su primer sector, como en Acceleration.
 */
import type { LatLng } from '../geo/projection';
import { add, distance, dot, leftNormal, normalize, scale, sub, vec, type Vec2 } from '../geometry/vec2';
import { generateEdgeCones, timingCones } from '../track/autoCones';
import { buildTrackGeometry, nearestSampleIndex, type CenterlineSample, type TrackGeometry } from '../track/centerline';
import { GATE_MARGIN_M, gateTrackPosition, type LocalGate } from '../track/gates';
import { placer, presetOutline, type Placement } from '../trackPresets/trackPresets';
import type { PresetAnchor, PresetCone, PresetLayout, XY } from '../trackPresets/types';
import { fitBezierAnchors, type DenseSample, type FittedAnchor } from './bezierFit';
import { MatFileError, readMatFile, type MatValue } from './matFile';
import { pchip } from './pchip';
import { cubicSpline } from './spline';

export interface MatTrackOptions {
  /** Ancho total (m) cuando el archivo no trae `w_left` / `w_right`. */
  readonly defaultWidth: number;
  /** Separación de los conos de cada borde (m). */
  readonly coneSpacing: number;
  /** Error máximo admitido del eje y de los anchos (m): menos error, más nodos. */
  readonly tolerance: number;
}

/** Error máximo por defecto del eje y de los anchos (m). */
export const FIT_TOLERANCE_M = 0.01;

export const DEFAULT_MAT_OPTIONS: MatTrackOptions = { defaultWidth: 3, coneSpacing: 5, tolerance: FIT_TOLERANCE_M };

/** Eje del circuito tal como viene en el archivo. */
export interface MatCenterline {
  readonly x: readonly number[];
  readonly y: readonly number[];
  readonly wLeft: readonly number[] | null;
  readonly wRight: readonly number[] | null;
  /** Altura (m), solo para avisar: la app no la importa. */
  readonly z: readonly number[] | null;
}

export interface MatTrackInfo {
  /** Puntos del archivo (sin repetidos). */
  readonly points: number;
  /** Longitud del eje del archivo, como la calcula el simulador (m). */
  readonly fileLength: number;
  /** Longitud del tramo cronometrado en la app (m). */
  readonly trackLength: number;
  readonly closed: boolean;
  readonly hasWidths: boolean;
  /** Ancho total mínimo y máximo (m). */
  readonly widthRange: readonly [number, number];
  readonly anchors: number;
  /** Distancia máxima de los puntos del archivo al eje de la app (m). */
  readonly maxDeviation: number;
  /** Error máximo de los anchos de la app respecto a los del archivo (m). */
  readonly maxWidthDeviation: number;
  /** Radio mínimo del eje (m). */
  readonly minRadius: number;
  /** Rectas añadidas antes de la salida y después de la meta (m); 0 en circuitos cerrados. */
  readonly entry: number;
  readonly exit: number;
}

export type MatTrackResult =
  | { readonly ok: true; readonly layout: PresetLayout; readonly info: MatTrackInfo; readonly warnings: readonly string[] }
  | { readonly ok: false; readonly error: string };

/** Tramo máximo entre nodos (m). */
const MAX_SEGMENT_M = 25;
/** Paso de la curva de referencia (m). */
const DENSE_STEP_M = 0.1;
/** Si el último punto está a menos de esto del primero, el circuito es cerrado (m). */
export const CLOSED_GAP_M = 1;
/** Recta de entrada: cabe la parrilla de 4 coches (4 m + 3·8 m). */
export const ENTRY_M = 30;
/** Recta de frenada tras la meta (m). */
export const EXIT_M = 30;
/** Límites de semiancho de la app (los mismos que al editar a mano). */
const MIN_HALF_M = 0.5;
const MAX_HALF_M = 15;
/** Distancia por pista a partir de la cual dos tramos cercanos son tramos distintos (m). */
const SEPARATE_TRACK_M = 30;

// --------------------------------------------------------------------------- lectura del archivo

const vector = (v: MatValue | undefined): number[] | null => {
  if (!v || v.kind !== 'numeric') return null;
  // Vectores fila o columna, como hace el simulador con x(:)'.
  return Array.from(v.data);
};

/** Variables del circuito: en la raíz del .mat o dentro de una estructura (p. ej. `circuito.x`). */
export function centerlineFromMat(bytes: Uint8Array): MatCenterline {
  const vars = readMatFile(bytes);
  const scopes: Record<string, MatValue>[] = [vars];
  for (const v of Object.values(vars)) if (v.kind === 'struct') scopes.push(v.fields as Record<string, MatValue>);
  const scope = scopes.find((s) => vector(s.x) && vector(s.y));
  if (!scope) {
    const names = Object.keys(vars).join(', ') || 'ninguna';
    throw new MatFileError(`El .mat no tiene los vectores «x» e «y» del eje del circuito (variables: ${names}).`);
  }
  return { x: vector(scope.x)!, y: vector(scope.y)!, wLeft: vector(scope.w_left), wRight: vector(scope.w_right), z: vector(scope.z) };
}

// --------------------------------------------------------------------------- conversión

const fmt = (v: number, digits = 1): string => v.toLocaleString('es-ES', { minimumFractionDigits: digits, maximumFractionDigits: digits });

interface CleanData {
  readonly pts: Vec2[];
  readonly wl: number[];
  readonly wr: number[];
  readonly closed: boolean;
  readonly hasWidths: boolean;
  readonly clamped: boolean;
}

function clean(data: MatCenterline, options: MatTrackOptions): CleanData | string {
  const n = data.x.length;
  if (n !== data.y.length) return `«x» e «y» tienen distinta longitud (${n} y ${data.y.length}).`;
  const widthsOk = (w: readonly number[] | null): w is readonly number[] => !!w && w.length === n && w.every((v) => Number.isFinite(v));
  // El simulador pone anchos 0 cuando faltan: 0 es «sin dato».
  const hasWidths = widthsOk(data.wLeft) && widthsOk(data.wRight) && data.wLeft.some((v) => v > 0) && data.wRight.some((v) => v > 0);
  const half = options.defaultWidth / 2;
  let clamped = false;
  const clampHalf = (w: number): number => {
    const c = Math.min(MAX_HALF_M, Math.max(MIN_HALF_M, w));
    if (Math.abs(c - w) > 1e-9) clamped = true;
    return c;
  };

  const pts: Vec2[] = [];
  const wl: number[] = [];
  const wr: number[] = [];
  for (let i = 0; i < n; i++) {
    const p = vec(data.x[i], data.y[i]);
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return `El punto ${i + 1} del eje no es un número.`;
    if (pts.length && distance(pts[pts.length - 1], p) < 1e-6) continue; // puntos repetidos
    pts.push(p);
    wl.push(clampHalf(hasWidths ? data.wLeft![i] : half));
    wr.push(clampHalf(hasWidths ? data.wRight![i] : half));
  }
  if (pts.length < 2) return 'El eje tiene menos de dos puntos distintos.';
  const closed = pts.length > 3 && distance(pts[0], pts[pts.length - 1]) < CLOSED_GAP_M;
  if (closed && distance(pts[0], pts[pts.length - 1]) < 1e-3) {
    // El cierre se hace con el primer punto: el último, repetido, sobra.
    pts.pop();
    wl.pop();
    wr.pop();
  }
  return { pts, wl, wr, closed, hasWidths, clamped };
}

/** Longitud de arco por cuerdas, la del simulador (S_orig). */
function chordLengths(pts: readonly Vec2[]): number[] {
  const s = [0];
  for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + distance(pts[i - 1], pts[i]));
  return s;
}

/**
 * Curva de referencia cada DENSE_STEP_M, interpolada sobre la longitud de arco por cuerdas (como el
 * simulador) y pasando por todos los puntos del archivo. En circuitos cerrados se extiende
 * periódicamente para que el cierre sea tan suave como el resto.
 */
function denseCurve(d: CleanData): { samples: DenseSample[]; fileS: number[]; fileLength: number } {
  const { pts, wl, wr, closed } = d;
  const n = pts.length;
  const ring = closed ? [...pts, pts[0]] : pts;
  const fileS = chordLengths(ring);
  const fileLength = fileS[fileS.length - 1];

  let S = fileS;
  let X = ring.map((p) => p.x);
  let Y = ring.map((p) => p.y);
  let WL = closed ? [...wl, wl[0]] : wl;
  let WR = closed ? [...wr, wr[0]] : wr;
  if (closed) {
    const k = Math.min(10, n - 1);
    const before = Array.from({ length: k }, (_, i) => n - k + i);
    const after = Array.from({ length: k }, (_, i) => i + 1);
    S = [...before.map((i) => fileS[i] - fileLength), ...fileS, ...after.map((i) => fileS[i] + fileLength)];
    const wrap = <T>(arr: readonly T[], src: readonly T[]): T[] => [...before.map((i) => src[i]), ...arr, ...after.map((i) => src[i])];
    X = wrap(X, X);
    Y = wrap(Y, Y);
    WL = wrap(WL, WL);
    WR = wrap(WR, WR);
  }
  // Eje con spline cúbica (curvatura continua: el coche no nota escalones de curvatura en cada punto
  // del archivo, que sí deja pchip con puntos separados); anchos con pchip, que no se pasa de los datos.
  const fx = cubicSpline(S, X);
  const fy = cubicSpline(S, Y);
  const fl = pchip(S, WL);
  const fr = pchip(S, WR);

  // Rejilla regular más los propios puntos del archivo: el ajuste se comprueba en todos ellos.
  const count = Math.max(2, Math.ceil(fileLength / DENSE_STEP_M));
  const grid = Array.from({ length: count + 1 }, (_, k) => (fileLength * k) / count);
  const positions: number[] = [];
  for (let a = 0, b = 0; a < grid.length || b < fileS.length; ) {
    const s = b >= fileS.length || (a < grid.length && grid[a] < fileS[b]) ? grid[a++] : fileS[b++];
    if (!positions.length || s - positions[positions.length - 1] > 1e-6) positions.push(s);
  }
  const samples: DenseSample[] = positions.map((s) => ({
    position: vec(fx.value(s), fy.value(s)),
    tangent: normalize(vec(fx.slope(s), fy.slope(s))),
    s,
    widthLeft: fl.value(s),
    widthRight: fr.value(s),
  }));
  if (closed) samples[samples.length - 1] = { ...samples[0], s: fileLength }; // cierre exacto
  return { samples, fileS, fileLength };
}

const straightAnchor = (p: Vec2, dir: Vec2, length: number, wl: number, wr: number): FittedAnchor => ({
  position: p,
  handleIn: sub(p, scale(dir, length / 3)),
  handleOut: add(p, scale(dir, length / 3)),
  widthLeft: wl,
  widthRight: wr,
});

function gateAt(p: Vec2, tangent: Vec2, wl: number, wr: number): LocalGate {
  const n = leftNormal(tangent);
  return { left: add(p, scale(n, wl + GATE_MARGIN_M)), right: sub(p, scale(n, wr + GATE_MARGIN_M)) };
}

const xy = (p: Vec2): XY => [p.x, p.y];

/** Proyección de un punto sobre el segmento ab: distancia y posición relativa (0 en a, 1 en b). */
function projectOnSegment(p: Vec2, a: Vec2, b: Vec2): { distance: number; t: number } {
  const ab = sub(b, a);
  const len2 = dot(ab, ab);
  const t = len2 > 0 ? Math.min(1, Math.max(0, dot(sub(p, a), ab) / len2)) : 0;
  return { distance: distance(p, add(a, scale(ab, t))), t };
}

/** Celda de la rejilla de búsqueda del eje (m). */
const SEARCH_CELL_M = 2;

/**
 * Comprobación independiente: distancia de cada punto del archivo al eje que construye la app con
 * los nodos (el mismo que se exporta), y error de los anchos en esos puntos. Búsqueda exacta del
 * segmento más cercano con una rejilla.
 */
export function measureDeviation(points: readonly Vec2[], wl: readonly number[], wr: readonly number[], geometry: TrackGeometry) {
  const { samples, closed } = geometry;
  const n = samples.length;
  const segments = closed ? n : n - 1;
  const cellOf = (v: number): number => Math.floor(v / SEARCH_CELL_M);
  const grid = new Map<string, number[]>();
  for (let i = 0; i < segments; i++) {
    const a = samples[i].position;
    const b = samples[(i + 1) % n].position;
    // Los segmentos miden ~0,1 m: basta con registrarlos en las celdas de sus extremos.
    for (const key of new Set([`${cellOf(a.x)},${cellOf(a.y)}`, `${cellOf(b.x)},${cellOf(b.y)}`])) {
      const list = grid.get(key);
      if (list) list.push(i);
      else grid.set(key, [i]);
    }
  }
  let maxDeviation = 0;
  let maxWidthDeviation = 0;
  points.forEach((p, k) => {
    let best = Infinity;
    let bestIdx = 0;
    let bestT = 0;
    const [cx, cy] = [cellOf(p.x), cellOf(p.y)];
    // Anillos de celdas crecientes hasta que ninguna celda más lejana pueda tener algo más cerca.
    for (let r = 0; best > (r - 1) * SEARCH_CELL_M && r <= 1 + segments; r++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dy = -r; dy <= r; dy++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          for (const i of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
            const q = projectOnSegment(p, samples[i].position, samples[(i + 1) % n].position);
            if (q.distance < best) {
              best = q.distance;
              bestIdx = i;
              bestT = q.t;
            }
          }
        }
      }
    }
    maxDeviation = Math.max(maxDeviation, best);
    const [a, b] = [samples[bestIdx], samples[(bestIdx + 1) % n]];
    const left = a.widthLeft + (b.widthLeft - a.widthLeft) * bestT;
    const right = a.widthRight + (b.widthRight - a.widthRight) * bestT;
    maxWidthDeviation = Math.max(maxWidthDeviation, Math.abs(left - wl[k]), Math.abs(right - wr[k]));
  });
  return { maxDeviation, maxWidthDeviation };
}

/** Radio mínimo del eje, medido con muestras cada ~2 m. */
function minimumRadius(geometry: TrackGeometry, sStart: number, sEnd: number): number {
  const pts = geometry.samples.filter((m, i) => i % 4 === 0 && m.s >= sStart && m.s <= sEnd).map((m) => m.position);
  let min = Infinity;
  for (let i = 1; i < pts.length - 1; i++) {
    const [a, b, c] = [pts[i - 1], pts[i], pts[i + 1]];
    const cr = Math.abs((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x));
    if (cr > 1e-9) min = Math.min(min, (distance(a, b) * distance(b, c) * distance(a, c)) / (2 * cr));
  }
  return min;
}

/**
 * Tramos del trazado que se tocan con otros (cruces, pasos paralelos muy juntos): sus conos se
 * mezclarían. Devuelve la distancia mínima entre ejes, o null si no hay.
 */
function closestApproach(geometry: TrackGeometry, a: (m: CenterlineSample) => boolean, b: (m: CenterlineSample) => boolean): number | null {
  const pts = geometry.samples.filter((_, i) => i % 4 === 0);
  const half = (m: CenterlineSample): number => Math.max(m.widthLeft, m.widthRight);
  let min: number | null = null;
  for (let i = 0; i < pts.length; i++) {
    if (!a(pts[i])) continue;
    for (let j = 0; j < pts.length; j++) {
      if (!b(pts[j])) continue;
      let ds = Math.abs(pts[i].s - pts[j].s);
      if (geometry.closed) ds = Math.min(ds, geometry.length - ds);
      if (ds < SEPARATE_TRACK_M) continue;
      const dd = distance(pts[i].position, pts[j].position);
      if (dd < half(pts[i]) + half(pts[j]) + 1 && (min === null || dd < min)) min = dd;
    }
  }
  return min;
}

/** Track preset a partir del eje de un .mat. */
export function trackFromCenterline(data: MatCenterline, options: MatTrackOptions = DEFAULT_MAT_OPTIONS): MatTrackResult {
  const d = clean(data, options);
  if (typeof d === 'string') return { ok: false, error: d };
  const { samples, fileLength } = denseCurve(d);
  const fitted = fitBezierAnchors(samples, d.closed, { tolerance: options.tolerance, widthTolerance: options.tolerance, maxSegment: MAX_SEGMENT_M });

  const first = samples[0];
  const last = samples[samples.length - 1];
  let anchors = fitted;
  if (!d.closed) {
    // Rectas de entrada y de frenada, en la prolongación del eje.
    const start = straightAnchor(sub(first.position, scale(first.tangent, ENTRY_M)), first.tangent, ENTRY_M, first.widthLeft, first.widthRight);
    const end = straightAnchor(add(last.position, scale(last.tangent, EXIT_M)), last.tangent, EXIT_M, last.widthLeft, last.widthRight);
    const head = { ...fitted[0], handleIn: sub(first.position, scale(first.tangent, ENTRY_M / 3)) };
    const tail = { ...fitted[fitted.length - 1], handleOut: add(last.position, scale(last.tangent, EXIT_M / 3)) };
    anchors = [start, head, ...fitted.slice(1, -1), tail, end];
  }

  const geometry = buildTrackGeometry(anchors, d.closed, 0.1);
  if (!geometry) return { ok: false, error: 'No se pudo construir el trazado.' };
  const startGate = gateAt(first.position, first.tangent, first.widthLeft, first.widthRight);
  const finishGate = d.closed ? null : gateAt(last.position, last.tangent, last.widthLeft, last.widthRight);
  const sStart = d.closed ? 0 : gateTrackPosition(geometry, startGate);
  const sEnd = finishGate ? gateTrackPosition(geometry, finishGate) : geometry.length;

  // Conos: los de la app (azules a la izquierda, amarillos a la derecha); naranjas fuera del tramo cronometrado.
  const coneGeometry = buildTrackGeometry(anchors, d.closed) ?? geometry;
  let cones = generateEdgeCones(coneGeometry, options.coneSpacing, startGate);
  if (finishGate) {
    const finish = timingCones(finishGate);
    const timed = (p: Vec2): boolean => {
      const s = coneGeometry.samples[nearestSampleIndex(coneGeometry.samples, p)].s;
      return s >= sStart - 0.5 && s <= sEnd + 0.5;
    };
    cones = [
      ...cones
        .filter((c) => c.color === 'orangeBig' || finish.every((f) => distance(f.position, c.position) >= 1.5))
        .map((c) => (c.color === 'orangeBig' || timed(c.position) ? c : { ...c, color: 'orange' as const })),
      ...finish,
    ];
  }

  const { maxDeviation, maxWidthDeviation } = measureDeviation(d.pts, d.wl, d.wr, geometry);
  const minRadius = minimumRadius(geometry, sStart, sEnd);
  const widths = d.wl.map((l, i) => l + d.wr[i]);
  const info: MatTrackInfo = {
    points: d.pts.length + (d.closed ? 1 : 0),
    fileLength,
    trackLength: sEnd - sStart,
    closed: d.closed,
    hasWidths: d.hasWidths,
    widthRange: [Math.min(...widths), Math.max(...widths)],
    anchors: anchors.length,
    maxDeviation,
    maxWidthDeviation,
    minRadius,
    entry: d.closed ? 0 : ENTRY_M,
    exit: d.closed ? 0 : EXIT_M,
  };

  const warnings: string[] = [];
  if (!d.hasWidths) warnings.push(`El archivo no trae anchos (w_left / w_right): se usa ${fmt(options.defaultWidth)} m.`);
  if (d.clamped) warnings.push(`Algún semiancho estaba fuera de ${fmt(MIN_HALF_M)}–${fmt(MAX_HALF_M)} m y se ha ajustado.`);
  if (data.z && data.z.some((v) => Math.abs(v - data.z![0]) > 0.05)) {
    warnings.push(`La altura del archivo (z de ${fmt(Math.min(...data.z), 2)} a ${fmt(Math.max(...data.z), 2)} m) no se importa: la pista queda plana.`);
  }
  if (maxDeviation > options.tolerance * 2) warnings.push(`El trazado se separa hasta ${fmt(maxDeviation * 100)} cm del archivo.`);
  const inTimed = (m: CenterlineSample): boolean => m.s >= sStart && m.s <= sEnd;
  const self = closestApproach(geometry, inTimed, inTimed);
  if (self !== null) warnings.push(`El trazado pasa a ${fmt(self)} m de sí mismo (cruce o tramos pegados): revisa los conos en esa zona.`);
  if (!d.closed) {
    const lanes = closestApproach(geometry, (m) => !inTimed(m), inTimed);
    if (lanes !== null) warnings.push(`La recta de entrada o la de frenada pasa a ${fmt(lanes)} m del trazado: revisa los conos en esa zona.`);
  }

  const toPresetAnchor = (a: FittedAnchor): PresetAnchor => ({ p: xy(a.position), in: xy(a.handleIn), out: xy(a.handleOut), left: a.widthLeft, right: a.widthRight });
  const layout: PresetLayout = {
    anchors: anchors.map(toPresetAnchor),
    closed: d.closed,
    cones: cones.map((c): PresetCone => ({ p: xy(c.position), color: c.color })),
    gate: { left: xy(startGate.left), right: xy(startGate.right) },
    sectors: finishGate ? [{ left: xy(finishGate.left), right: xy(finishGate.right) }] : [],
  };
  return { ok: true, layout, info, warnings };
}

/** Lee el .mat y lo convierte; los errores de lectura salen como mensaje. */
export function trackFromMat(bytes: Uint8Array, options: MatTrackOptions = DEFAULT_MAT_OPTIONS): MatTrackResult {
  try {
    return trackFromCenterline(centerlineFromMat(bytes), options);
  } catch (e) {
    if (e instanceof MatFileError) return { ok: false, error: e.message };
    throw e;
  }
}

/**
 * Área rectangular (girada con el circuito) que contiene el trazado, los conos y las líneas con un
 * margen: con ella se puede colocar el circuito sin haber delimitado antes un área.
 */
export function areaAround(layout: PresetLayout, placement: Placement, margin = 15): LatLng[] {
  const { left, right } = presetOutline(layout);
  const gates = [layout.gate, ...(layout.sectors ?? [])].flatMap((g) => [g.left, g.right]);
  const all = [...left, ...right, ...layout.cones.map((c) => c.p), ...gates];
  const xs = all.map((p) => p[0]);
  const ys = all.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs) - margin, Math.max(...xs) + margin, Math.min(...ys) - margin, Math.max(...ys) + margin];
  const at = placer(placement);
  return [at([x0, y0]), at([x1, y0]), at([x1, y1]), at([x0, y1])];
}
