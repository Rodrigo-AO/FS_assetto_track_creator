/**
 * Interpolación cúbica de Hermite monótona por tramos, igual que `interp1(..., 'pchip')` de MATLAB
 * (pendientes de Fritsch-Butland y extremos de `pchipend`). Es la que usa el simulador de tiempo
 * por vuelta para pasar el circuito a su malla, así que el trazado importado sigue la misma curva.
 */
export interface Pchip {
  /** Valor en `t` (fuera del rango, extrapola con el tramo extremo como MATLAB). */
  value(t: number): number;
  /** Derivada en `t`. */
  slope(t: number): number;
}

function endSlope(h1: number, h2: number, del1: number, del2: number): number {
  let d = ((2 * h1 + h2) * del1 - h1 * del2) / (h1 + h2);
  if (Math.sign(d) !== Math.sign(del1)) d = 0;
  else if (Math.sign(del1) !== Math.sign(del2) && Math.abs(d) > Math.abs(3 * del1)) d = 3 * del1;
  return d;
}

/** Pendientes de `pchip` en cada nodo; `x` estrictamente creciente. */
export function pchipSlopes(x: ArrayLike<number>, y: ArrayLike<number>): Float64Array {
  const n = x.length;
  const d = new Float64Array(n);
  if (n < 2) return d;
  const h = new Float64Array(n - 1);
  const del = new Float64Array(n - 1);
  for (let k = 0; k < n - 1; k++) {
    h[k] = x[k + 1] - x[k];
    del[k] = (y[k + 1] - y[k]) / h[k];
  }
  if (n === 2) {
    d[0] = d[1] = del[0];
    return d;
  }
  for (let k = 1; k < n - 1; k++) {
    if (del[k - 1] * del[k] > 0) {
      const w1 = 2 * h[k] + h[k - 1];
      const w2 = h[k] + 2 * h[k - 1];
      d[k] = (w1 + w2) / (w1 / del[k - 1] + w2 / del[k]);
    }
  }
  d[0] = endSlope(h[0], h[1], del[0], del[1]);
  d[n - 1] = endSlope(h[n - 2], h[n - 3], del[n - 2], del[n - 3]);
  return d;
}

export function pchip(x: ArrayLike<number>, y: ArrayLike<number>): Pchip {
  const n = x.length;
  const d = pchipSlopes(x, y);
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
  const coeffs = (k: number) => {
    const h = x[k + 1] - x[k];
    const del = (y[k + 1] - y[k]) / h;
    return { h, c: (3 * del - 2 * d[k] - d[k + 1]) / h, b: (d[k] - 2 * del + d[k + 1]) / (h * h) };
  };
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
