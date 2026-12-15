/**
 * Spline cúbica de interpolación (C2: curvatura continua). Con extremos «sujetos» a las pendientes
 * de tres puntos de MATLAB (`pchipend`), que no inventan curvatura en los extremos de un trazado abierto.
 */
import type { Pchip } from './pchip';

/** Pendiente en un extremo a partir de tres puntos (fórmula no centrada de segundo orden). */
function threePointSlope(h1: number, h2: number, del1: number, del2: number): number {
  return ((2 * h1 + h2) * del1 - h1 * del2) / (h1 + h2);
}

/** Spline cúbica que pasa por todos los nodos; `x` estrictamente creciente. */
export function cubicSpline(x: ArrayLike<number>, y: ArrayLike<number>): Pchip {
  const n = x.length;
  const h = new Float64Array(Math.max(0, n - 1));
  const del = new Float64Array(Math.max(0, n - 1));
  for (let k = 0; k < n - 1; k++) {
    h[k] = x[k + 1] - x[k];
    del[k] = (y[k + 1] - y[k]) / h[k];
  }
  // Pendientes d de los nodos: sistema tridiagonal de la spline sujeta.
  const d = new Float64Array(n);
  if (n === 2) {
    d[0] = d[1] = del[0];
  } else if (n > 2) {
    const a = new Float64Array(n);
    const b = new Float64Array(n);
    const c = new Float64Array(n);
    const r = new Float64Array(n);
    b[0] = 1;
    r[0] = threePointSlope(h[0], h[1], del[0], del[1]);
    b[n - 1] = 1;
    r[n - 1] = threePointSlope(h[n - 2], h[n - 3], del[n - 2], del[n - 3]);
    for (let k = 1; k < n - 1; k++) {
      a[k] = h[k];
      b[k] = 2 * (h[k - 1] + h[k]);
      c[k] = h[k - 1];
      r[k] = 3 * (h[k] * del[k - 1] + h[k - 1] * del[k]);
    }
    // Algoritmo de Thomas.
    for (let k = 1; k < n; k++) {
      const m = a[k] / b[k - 1];
      b[k] -= m * c[k - 1];
      r[k] -= m * r[k - 1];
    }
    d[n - 1] = r[n - 1] / b[n - 1];
    for (let k = n - 2; k >= 0; k--) d[k] = (r[k] - c[k] * d[k + 1]) / b[k];
  }

  const interval = (t: number): number => {
    let lo = 0;
    let hi = n - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (x[mid] <= t) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const coeffs = (k: number) => ({ c: (3 * del[k] - 2 * d[k] - d[k + 1]) / h[k], b: (d[k] - 2 * del[k] + d[k + 1]) / (h[k] * h[k]) });
  return {
    value(t) {
      if (n === 1) return y[0];
      const k = interval(t);
      const s = t - x[k];
      const { c, b } = coeffs(k);
      return y[k] + s * (d[k] + s * (c + s * b));
    },
    slope(t) {
      if (n === 1) return 0;
      const k = interval(t);
      const s = t - x[k];
      const { c, b } = coeffs(k);
      return d[k] + s * (2 * c + 3 * s * b);
    },
  };
}
