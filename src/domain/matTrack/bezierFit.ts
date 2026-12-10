/**
 * Ajuste de una curva densa con nodos Bézier del trazado (método de Schneider con tangentes fijas):
 * cada tramo es una cúbica cuyos manejadores van sobre la tangente de la curva en sus extremos, de
 * forma que el trazado es continuo en tangente. Se parte el tramo hasta que la curva y los anchos
 * quedan dentro de la tolerancia.
 */
import { add, distance, dot, scale, sub, vec, type Vec2 } from '../geometry/vec2';

/** Punto de la curva de referencia (orden de la marcha). */
export interface DenseSample {
  readonly position: Vec2;
  /** Tangente unitaria. */
  readonly tangent: Vec2;
  /** Distancia a lo largo de la curva (m). */
  readonly s: number;
  readonly widthLeft: number;
  readonly widthRight: number;
}

/** Nodo ajustado: manejadores explícitos, colineales con la tangente. */
export interface FittedAnchor {
  readonly position: Vec2;
  readonly handleIn: Vec2;
  readonly handleOut: Vec2;
  readonly widthLeft: number;
  readonly widthRight: number;
}

export interface FitOptions {
  /** Distancia máxima de la curva de referencia al tramo Bézier (m). */
  readonly tolerance: number;
  /** Error máximo de los anchos interpolados entre nodos (m). */
  readonly widthTolerance: number;
  /** Longitud máxima de un tramo (m), para que el trazado se pueda editar a mano. */
  readonly maxSegment: number;
}

interface Segment {
  readonly i: number;
  readonly j: number;
  /** Longitud de los manejadores de salida (en i) y de entrada (en j). */
  readonly alphaOut: number;
  readonly alphaIn: number;
}

const bernstein = (u: number): [number, number, number, number] => {
  const v = 1 - u;
  return [v * v * v, 3 * v * v * u, 3 * v * u * u, u * u * u];
};

const at = (c: readonly Vec2[], u: number): Vec2 => {
  const [b0, b1, b2, b3] = bernstein(u);
  return vec(b0 * c[0].x + b1 * c[1].x + b2 * c[2].x + b3 * c[3].x, b0 * c[0].y + b1 * c[1].y + b2 * c[2].y + b3 * c[3].y);
};

const d1 = (c: readonly Vec2[], u: number): Vec2 => {
  const v = 1 - u;
  const k = [3 * v * v, 6 * v * u, 3 * u * u];
  return vec(k[0] * (c[1].x - c[0].x) + k[1] * (c[2].x - c[1].x) + k[2] * (c[3].x - c[2].x), k[0] * (c[1].y - c[0].y) + k[1] * (c[2].y - c[1].y) + k[2] * (c[3].y - c[2].y));
};

const d2 = (c: readonly Vec2[], u: number): Vec2 => {
  const v = 1 - u;
  return vec(6 * v * (c[2].x - 2 * c[1].x + c[0].x) + 6 * u * (c[3].x - 2 * c[2].x + c[1].x), 6 * v * (c[2].y - 2 * c[1].y + c[0].y) + 6 * u * (c[3].y - 2 * c[2].y + c[1].y));
};

const smoothstep = (t: number): number => t * t * (3 - 2 * t);

/** Paso de Newton: parámetro del punto de la cúbica más cercano a `p`. */
function newton(c: readonly Vec2[], p: Vec2, u: number): number {
  const diff = sub(at(c, u), p);
  const q1 = d1(c, u);
  const den = dot(q1, q1) + dot(diff, d2(c, u));
  if (Math.abs(den) < 1e-12) return u;
  return Math.min(1, Math.max(0, u - dot(diff, q1) / den));
}

/** Manejadores por mínimos cuadrados (Schneider) para unos parámetros dados. */
function solveAlphas(pts: readonly DenseSample[], u: readonly number[], t0: Vec2, t3: Vec2): [number, number] | null {
  const p0 = pts[0].position;
  const p3 = pts[pts.length - 1].position;
  let c00 = 0;
  let c01 = 0;
  let c11 = 0;
  let x0 = 0;
  let x1 = 0;
  pts.forEach((q, k) => {
    const [b0, b1, b2, b3] = bernstein(u[k]);
    const a1 = scale(t0, b1);
    const a2 = scale(t3, -b2);
    c00 += dot(a1, a1);
    c01 += dot(a1, a2);
    c11 += dot(a2, a2);
    const tmp = sub(q.position, add(scale(p0, b0 + b1), scale(p3, b2 + b3)));
    x0 += dot(a1, tmp);
    x1 += dot(a2, tmp);
  });
  const det = c00 * c11 - c01 * c01;
  if (Math.abs(det) < 1e-12) return null;
  return [(x0 * c11 - x1 * c01) / det, (c00 * x1 - c01 * x0) / det];
}

interface Trial {
  readonly alphaOut: number;
  readonly alphaIn: number;
  readonly error: number;
  readonly worst: number;
}

function fitRange(samples: readonly DenseSample[], i: number, j: number, opts: FitOptions): Trial {
  const pts = samples.slice(i, j + 1);
  const a = samples[i];
  const b = samples[j];
  const chord = distance(a.position, b.position);
  const span = b.s - a.s;
  let u = pts.map((q) => (q.s - a.s) / span);
  const fallback = Math.max(chord, 1e-6) / 3;

  const evaluate = (alphaOut: number, alphaIn: number): Trial & { u: number[] } => {
    const c = [a.position, add(a.position, scale(a.tangent, alphaOut)), sub(b.position, scale(b.tangent, alphaIn)), b.position];
    let error = 0;
    let worst = i;
    const refined = u.map((uk, k) => {
      const r = newton(c, pts[k].position, newton(c, pts[k].position, uk));
      const pos = distance(at(c, r), pts[k].position);
      const w = smoothstep(r);
      const wl = Math.abs(a.widthLeft + (b.widthLeft - a.widthLeft) * w - pts[k].widthLeft);
      const wr = Math.abs(a.widthRight + (b.widthRight - a.widthRight) * w - pts[k].widthRight);
      // Error normalizado: 1 = justo en la tolerancia.
      const e = Math.max(pos / opts.tolerance, Math.max(wl, wr) / opts.widthTolerance);
      if (e > error) {
        error = e;
        worst = i + k;
      }
      return r;
    });
    return { alphaOut, alphaIn, error, worst, u: refined };
  };

  const valid = (x: number): boolean => Number.isFinite(x) && x > chord * 1e-3 && x < chord * 2;
  let best = evaluate(fallback, fallback);
  for (let iter = 0; iter < 4 && best.error > 1; iter++) {
    const alphas = solveAlphas(pts, u, a.tangent, b.tangent);
    if (!alphas || !valid(alphas[0]) || !valid(alphas[1])) break;
    const trial = evaluate(alphas[0], alphas[1]);
    u = trial.u; // reparametrización (Newton) para la siguiente iteración
    if (trial.error < best.error) best = trial;
  }
  return best;
}

function fitSegments(samples: readonly DenseSample[], i: number, j: number, opts: FitOptions, out: Segment[]): void {
  const trial = fitRange(samples, i, j, opts);
  const tooLong = samples[j].s - samples[i].s > opts.maxSegment;
  if ((trial.error <= 1 && !tooLong) || j - i < 2) {
    out.push({ i, j, alphaOut: trial.alphaOut, alphaIn: trial.alphaIn });
    return;
  }
  // Se parte por el peor punto, sin dejar tramos minúsculos; si es por longitud, por la mitad.
  const quarter = Math.max(1, Math.floor((j - i) / 4));
  const split = trial.error <= 1 ? Math.floor((i + j) / 2) : Math.min(j - quarter, Math.max(i + quarter, trial.worst));
  fitSegments(samples, i, split, opts, out);
  fitSegments(samples, split, j, opts, out);
}

/**
 * Nodos Bézier que siguen la curva densa. En un trazado cerrado, la última muestra debe repetir la
 * primera (s = longitud total); el nodo de cierre no se repite.
 */
export function fitBezierAnchors(samples: readonly DenseSample[], closed: boolean, opts: FitOptions): FittedAnchor[] {
  if (samples.length < 2) return [];
  const segments: Segment[] = [];
  const last = samples.length - 1;
  if (closed) {
    // Al menos tres nodos: un trazado cerrado de la app necesita tres.
    const third = Math.max(1, Math.floor(last / 3));
    fitSegments(samples, 0, third, opts, segments);
    fitSegments(samples, third, 2 * third, opts, segments);
    fitSegments(samples, 2 * third, last, opts, segments);
  } else {
    fitSegments(samples, 0, last, opts, segments);
  }

  const anchors: FittedAnchor[] = [];
  segments.forEach((seg, k) => {
    const prev = segments[k - 1] ?? (closed ? segments[segments.length - 1] : null);
    const q = samples[seg.i];
    const alphaIn = prev ? prev.alphaIn : seg.alphaOut;
    anchors.push({
      position: q.position,
      handleIn: sub(q.position, scale(q.tangent, alphaIn)),
      handleOut: add(q.position, scale(q.tangent, seg.alphaOut)),
      widthLeft: q.widthLeft,
      widthRight: q.widthRight,
    });
  });
  if (!closed) {
    const end = segments[segments.length - 1];
    const q = samples[end.j];
    anchors.push({
      position: q.position,
      handleIn: sub(q.position, scale(q.tangent, end.alphaIn)),
      handleOut: add(q.position, scale(q.tangent, end.alphaIn)),
      widthLeft: q.widthLeft,
      widthRight: q.widthRight,
    });
  }
  return anchors;
}
