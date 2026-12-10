/**
 * Zonas de paso: recorta las barreras de un kn5 ajeno (circuito de AC o escenario 3D) dentro de
 * unos polígonos del plano, para poder pasar por donde el modelo original pone un muro.
 *
 * Se trabaja sobre los bytes: solo se reescriben los bloques de vértices e índices de las mallas
 * recortadas y todo lo demás (texturas, materiales, LOD, capas, banderas) se copia tal cual, así que
 * el kn5 resultante es el original salvo los triángulos quitados. Los triángulos se cortan justo en
 * el borde de la zona (Sutherland–Hodgman contra los planos verticales de cada triángulo de la
 * zona), interpolando posición, normal, UV y tangente: la barrera queda entera fuera de la zona.
 *
 * Qué es barrera lo decide `BarrierTest`; `barrierTest` da la regla general: mallas de colisión
 * `WALL` de AC y triángulos visibles que sobresalen del suelo físico. El suelo, los pianos y las
 * líneas pintadas no se tocan.
 */
import { triangulate, type Ring } from '../../domain/geometry/polygon';
import type { Vec2 } from '../../domain/geometry/vec2';

/** Punto en el plano del circuito (x = X, y = −Z de AC) con su altura (Y de AC). */
export interface PlanPoint {
  readonly x: number;
  readonly y: number;
  readonly h: number;
}

/** ¿Se recorta este triángulo de la malla `meshName` dentro de las zonas? */
export type BarrierTest = (meshName: string, triangle: readonly PlanPoint[]) => boolean;

export interface Kn5CutResult {
  readonly data: Uint8Array;
  /** Triángulos originales quitados o recortados. */
  readonly cutTriangles: number;
  /** Mallas que han cambiado. */
  readonly meshes: readonly string[];
}

const VERTEX_BYTES = 44;
const VERTEX_FLOATS = 11;
const MAX_VERTICES = 65535;
/** Área 3D por debajo de la cual un trozo de triángulo se descarta (m²). */
const MIN_PIECE_AREA = 1e-7;
/** Altura sobre el suelo a partir de la cual un triángulo visible es barrera (m). */
export const BARRIER_MIN_HEIGHT_M = 0.25;

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** Producto de matrices 4×4 por filas (convención de AC: v' = v · M). */
function multiply(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(16);
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) out[r * 4 + c] = a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c] + a[r * 4 + 3] * b[12 + c];
  }
  return out;
}

// --------------------------------------------------------------------------- recorte geométrico

/** Vértice de trabajo: posición en el plano y atributos locales del kn5 (para interpolar). */
interface Vert {
  readonly x: number;
  readonly y: number;
  readonly h: number;
  readonly a: Float64Array;
}

type Tri2 = readonly [Vec2, Vec2, Vec2];

/** Triángulos (antihorarios) de los polígonos de las zonas. */
export function zoneTriangles(zones: readonly Ring[]): Tri2[] {
  const out: Tri2[] = [];
  for (const ring of zones) {
    if (ring.length < 3) continue;
    const { vertices, indices } = triangulate([[ring]]);
    for (let i = 0; i < indices.length; i += 3) {
      const [a, b, c] = [vertices[indices[i]], vertices[indices[i + 1]], vertices[indices[i + 2]]];
      const ccw = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) > 0;
      out.push(ccw ? [a, b, c] : [a, c, b]);
    }
  }
  return out;
}

const lerpVert = (p: Vert, q: Vert, t: number): Vert => {
  const a = new Float64Array(VERTEX_FLOATS);
  for (let k = 0; k < VERTEX_FLOATS; k++) a[k] = p.a[k] + (q.a[k] - p.a[k]) * t;
  return { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t, h: p.h + (q.h - p.h) * t, a };
};

/** Parte del polígono a la izquierda (`keepLeft`) o a la derecha de la recta a→b, en planta. */
function clipHalf(poly: readonly Vert[], a: Vec2, b: Vec2, keepLeft: boolean): Vert[] {
  const side = (v: Vert): number => {
    const s = (b.x - a.x) * (v.y - a.y) - (b.y - a.y) * (v.x - a.x);
    return keepLeft ? s : -s;
  };
  const out: Vert[] = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    const sp = side(p);
    const sq = side(q);
    if (sp >= 0) out.push(p);
    if ((sp >= 0) !== (sq >= 0)) out.push(lerpVert(p, q, sp / (sp - sq)));
  }
  return out;
}

/** Área 3D del polígono (en abanico). */
function area3(poly: readonly Vert[]): number {
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (let i = 1; i + 1 < poly.length; i++) {
    const [o, p, q] = [poly[0], poly[i], poly[i + 1]];
    const ux = p.x - o.x, uy = p.y - o.y, uz = p.h - o.h;
    const vx = q.x - o.x, vy = q.y - o.y, vz = q.h - o.h;
    sx += uy * vz - uz * vy;
    sy += uz * vx - ux * vz;
    sz += ux * vy - uy * vx;
  }
  return Math.hypot(sx, sy, sz) / 2;
}

/**
 * Lo que queda de un polígono convexo fuera de un triángulo de zona, en trozos convexos. Si dentro
 * no queda nada apreciable, devuelve el polígono tal cual (`changed` falso).
 */
function outsideTriangle(poly: Vert[], tri: Tri2): { pieces: Vert[][]; changed: boolean } {
  const pieces: Vert[][] = [];
  let rest = poly;
  for (let k = 0; k < 3; k++) {
    const a = tri[k];
    const b = tri[(k + 1) % 3];
    const out = clipHalf(rest, a, b, false);
    if (out.length >= 3 && area3(out) > MIN_PIECE_AREA) pieces.push(out);
    rest = clipHalf(rest, a, b, true);
    if (rest.length < 3 || area3(rest) <= MIN_PIECE_AREA) return { pieces: [poly], changed: false };
  }
  return { pieces, changed: true };
}

const bboxOf = (pts: ReadonlyArray<{ x: number; y: number }>): [number, number, number, number] => {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of pts) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  return [x0, y0, x1, y1];
};
const overlaps = (a: readonly number[], b: readonly number[]): boolean => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];

/** Diagonal en planta hasta la que un objeto se quita entero si su centro está en una zona (m). */
export const SMALL_OBJECT_M = 12;

function insideZones(p: Vec2, tris: readonly Tri2[], boxes: ReadonlyArray<readonly number[]>): boolean {
  return tris.some((t, z) => {
    const b = boxes[z];
    if (p.x < b[0] || p.x > b[2] || p.y < b[1] || p.y > b[3]) return false;
    // Triángulos antihorarios: dentro si está a la izquierda de los tres lados.
    return [0, 1, 2].every((k) => {
      const [a, c] = [t[k], t[(k + 1) % 3]];
      return (c.x - a.x) * (p.y - a.y) - (c.y - a.y) * (p.x - a.x) >= 0;
    });
  });
}

/**
 * Objetos de una malla: grupos de vértices unidos por triángulos o por estar en el mismo sitio (las
 * costuras de UV duplican vértices). Devuelve el objeto de cada vértice y su recuadro en planta.
 */
function objectsOf(count: number, nIdx: number, index: (k: number) => number, px: Float64Array, py: Float64Array, ph: Float64Array) {
  const parent = Int32Array.from({ length: count }, (_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  const join = (a: number, b: number): void => {
    const [ra, rb] = [find(a), find(b)];
    if (ra !== rb) parent[ra] = rb;
  };
  for (let k = 0; k + 2 < nIdx; k += 3) {
    join(index(k), index(k + 1));
    join(index(k), index(k + 2));
  }
  const seen = new Map<string, number>();
  for (let i = 0; i < count; i++) {
    const key = `${px[i].toFixed(3)},${py[i].toFixed(3)},${ph[i].toFixed(3)}`;
    const other = seen.get(key);
    if (other === undefined) seen.set(key, i);
    else join(i, other);
  }
  const of = new Int32Array(count);
  const ids = new Map<number, number>();
  for (let i = 0; i < count; i++) {
    const root = find(i);
    let id = ids.get(root);
    if (id === undefined) ids.set(root, (id = ids.size));
    of[i] = id;
  }
  const boxes = new Float64Array(ids.size * 4);
  for (let o = 0; o < ids.size; o++) boxes.set([Infinity, Infinity, -Infinity, -Infinity], o * 4);
  for (let i = 0; i < count; i++) {
    const o = of[i] * 4;
    boxes[o] = Math.min(boxes[o], px[i]);
    boxes[o + 1] = Math.min(boxes[o + 1], py[i]);
    boxes[o + 2] = Math.max(boxes[o + 2], px[i]);
    boxes[o + 3] = Math.max(boxes[o + 3], py[i]);
  }
  return { of, boxes, count: ids.size };
}

// --------------------------------------------------------------------------- kn5

/**
 * Recorta las barreras del kn5 dentro de las zonas (polígonos del plano del circuito). `offset` es
 * la posición del modelo en el models.ini (X, Y, Z de AC). Devuelve null si no cambia nada.
 */
export function cutKn5(data: Uint8Array, zones: readonly Ring[], isBarrier: BarrierTest, offset: readonly number[] = [0, 0, 0]): Kn5CutResult | null {
  const zoneTris = zoneTriangles(zones);
  if (!zoneTris.length) return null;
  const zoneBoxes = zoneTris.map((t) => bboxOf(t));
  const allBox = bboxOf(zoneTris.flat());
  const [ox, oy, oz] = offset;

  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const dec = new TextDecoder('latin1');
  let p = 0;
  const i32 = (): number => {
    const v = view.getInt32(p, true);
    p += 4;
    return v;
  };
  const str = (): string => {
    const n = i32();
    const s = dec.decode(data.subarray(p, p + n));
    p += n;
    return s;
  };
  if (dec.decode(data.subarray(0, 6)) !== 'sc6969') throw new Error('No es un archivo kn5');
  p = 6;
  if (i32() > 5) i32();
  for (let t = i32(); t > 0; t--) {
    i32();
    str();
    const size = i32();
    p += size;
  }
  for (let m = i32(); m > 0; m--) {
    str();
    str();
    p += 6;
    for (let k = i32(); k > 0; k--) {
      str();
      p += 40;
    }
    for (let k = i32(); k > 0; k--) {
      str();
      i32();
      str();
    }
  }

  const patches: Array<{ start: number; end: number; bytes: Uint8Array }> = [];
  const meshes: string[] = [];
  let cutTriangles = 0;

  const node = (parent: readonly number[]): void => {
    const cls = i32();
    const name = str();
    const children = i32();
    p += 1;
    let world = parent;
    if (cls === 1) {
      const local = Array.from({ length: 16 }, (_, k) => view.getFloat32(p + k * 4, true));
      p += 64;
      world = multiply(local, parent);
    } else if (cls === 2) {
      p += 3;
      const start = p;
      const count = i32();
      const base = p;
      p += count * VERTEX_BYTES;
      const nIdx = i32();
      const idxBase = p;
      p += nIdx * 2;
      const end = p;
      p += 16 + 16 + 1;
      const patch = cutMesh(name, world, count, base, nIdx, idxBase);
      if (patch) {
        patches.push({ start, end, bytes: patch.bytes });
        meshes.push(name);
        cutTriangles += patch.cut;
      }
    } else {
      throw new Error(`Nodo kn5 de tipo ${cls} no soportado (${name})`);
    }
    for (let c = 0; c < children; c++) node(world);
  };

  function cutMesh(name: string, w: readonly number[], count: number, base: number, nIdx: number, idxBase: number) {
    // Posiciones en el plano del circuito.
    const px = new Float64Array(count);
    const py = new Float64Array(count);
    const ph = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      const o = base + i * VERTEX_BYTES;
      const x = view.getFloat32(o, true);
      const y = view.getFloat32(o + 4, true);
      const z = view.getFloat32(o + 8, true);
      px[i] = x * w[0] + y * w[4] + z * w[8] + w[12] + ox;
      ph[i] = x * w[1] + y * w[5] + z * w[9] + w[13] + oy;
      py[i] = -(x * w[2] + y * w[6] + z * w[10] + w[14] + oz);
    }
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = 0; i < count; i++) {
      x0 = Math.min(x0, px[i]);
      x1 = Math.max(x1, px[i]);
      y0 = Math.min(y0, py[i]);
      y1 = Math.max(y1, py[i]);
    }
    if (!overlaps([x0, y0, x1, y1], allBox)) return null;

    const vert = (i: number): Vert => {
      const a = new Float64Array(VERTEX_FLOATS);
      for (let k = 0; k < VERTEX_FLOATS; k++) a[k] = view.getFloat32(base + i * VERTEX_BYTES + k * 4, true);
      return { x: px[i], y: py[i], h: ph[i], a };
    };
    const index = (k: number): number => view.getUint16(idxBase + k * 2, true);
    const point = (i: number): PlanPoint => ({ x: px[i], y: py[i], h: ph[i] });

    // Objetos pequeños (un neumático, un bloque de hormigón, un árbol) con el centro dentro de una
    // zona se quitan enteros en lugar de quedar cortados por la mitad.
    const object = objectsOf(count, nIdx, index, px, py, ph);
    const whole = new Uint8Array(object.count); // 0 sin decidir, 1 se quita entero, 2 no
    for (let o = 0; o < object.count; o++) {
      const b = object.boxes.subarray(o * 4, o * 4 + 4);
      const small = Math.hypot(b[2] - b[0], b[3] - b[1]) <= SMALL_OBJECT_M;
      whole[o] = small && insideZones({ x: (b[0] + b[2]) / 2, y: (b[1] + b[3]) / 2 }, zoneTris, zoneBoxes) ? 0 : 2;
    }
    for (let k = 0; k + 2 < nIdx; k += 3) {
      const o = object.of[index(k)];
      if (whole[o] === 0 && isBarrier(name, [index(k), index(k + 1), index(k + 2)].map(point))) whole[o] = 1;
    }

    const keep: number[] = [];
    const extra: Vert[] = [];
    const extraTris: number[] = [];
    let cut = 0;
    for (let k = 0; k + 2 < nIdx; k += 3) {
      const ids = [index(k), index(k + 1), index(k + 2)];
      if (whole[object.of[ids[0]]] === 1) {
        cut++;
        continue;
      }
      const tb: [number, number, number, number] = [
        Math.min(px[ids[0]], px[ids[1]], px[ids[2]]), Math.min(py[ids[0]], py[ids[1]], py[ids[2]]),
        Math.max(px[ids[0]], px[ids[1]], px[ids[2]]), Math.max(py[ids[0]], py[ids[1]], py[ids[2]]),
      ];
      const candidates = zoneTris.filter((_, z) => overlaps(tb, zoneBoxes[z]));
      if (!candidates.length || !isBarrier(name, ids.map(point))) {
        keep.push(...ids);
        continue;
      }
      let pieces: Vert[][] = [ids.map(vert)];
      let changed = false;
      for (const zt of candidates) {
        const next: Vert[][] = [];
        for (const piece of pieces) {
          const r = outsideTriangle(piece, zt);
          changed ||= r.changed;
          next.push(...r.pieces);
        }
        pieces = next;
      }
      if (!changed) {
        keep.push(...ids);
        continue;
      }
      cut++;
      for (const piece of pieces) {
        if (area3(piece) <= MIN_PIECE_AREA) continue;
        const first = count + extra.length;
        extra.push(...piece);
        for (let j = 1; j + 1 < piece.length; j++) extraTris.push(first, first + j, first + j + 1);
      }
    }
    if (!cut) return null;
    if (count + extra.length > MAX_VERTICES) {
      throw new Error(`${name}: el recorte deja más de ${MAX_VERTICES} vértices en la malla`);
    }
    // Bloque nuevo: nVert, vértices (los originales sin tocar + los de los trozos), nIdx, índices.
    const total = count + extra.length;
    const indices = [...keep, ...extraTris];
    const bytes = new Uint8Array(4 + total * VERTEX_BYTES + 4 + indices.length * 2);
    const out = new DataView(bytes.buffer);
    out.setInt32(0, total, true);
    bytes.set(data.subarray(base, base + count * VERTEX_BYTES), 4);
    let o = 4 + count * VERTEX_BYTES;
    for (const v of extra) {
      const a = Float64Array.from(v.a);
      // Normal y tangente interpoladas: vuelven a ser unitarias.
      for (const at of [3, 8]) {
        const len = Math.hypot(a[at], a[at + 1], a[at + 2]) || 1;
        for (let c = 0; c < 3; c++) a[at + c] /= len;
      }
      for (let k = 0; k < VERTEX_FLOATS; k++, o += 4) out.setFloat32(o, a[k], true);
    }
    out.setInt32(o, indices.length, true);
    o += 4;
    for (const i of indices) {
      out.setUint16(o, i, true);
      o += 2;
    }
    return { bytes, cut };
  }

  node(IDENTITY);
  if (!patches.length) return null;
  // El archivo original con los bloques de las mallas recortadas sustituidos.
  const size = data.length + patches.reduce((s, q) => s + q.bytes.length - (q.end - q.start), 0);
  const result = new Uint8Array(size);
  let from = 0;
  let to = 0;
  for (const q of patches) {
    result.set(data.subarray(from, q.start), to);
    to += q.start - from;
    result.set(q.bytes, to);
    to += q.bytes.length;
    from = q.end;
  }
  result.set(data.subarray(from), to);
  return { data: result, cutTriangles, meshes };
}

// --------------------------------------------------------------------------- qué es barrera

/** Altura del suelo físico en un punto del plano (null si no hay suelo debajo). */
export type GroundAt = (x: number, y: number) => number | null;

/** Doble del área en planta a partir de la cual una cara cuenta como «hacia abajo» (m²). */
const DOWN_FACING_MIN_AREA = 1e-6;

/** Radios a los que se busca suelo alrededor de un vértice que no lo tiene justo debajo (m). */
const GROUND_SEARCH_M = [0.5, 1, 2, 3];

/**
 * Regla general de barrera: las mallas de colisión `WALL` de AC siempre; las demás mallas físicas
 * (suelos, pianos) nunca; y de las visibles, los triángulos con algún vértice a más de
 * `BARRIER_MIN_HEIGHT_M` sobre el suelo (muros, vallas, neumáticos, carteles, árboles). Lo pintado
 * en el suelo y la hierba baja se quedan. `keys`: claves de superficie del circuito.
 */
export function barrierTest(keys: readonly string[], groundAt: GroundAt): BarrierTest {
  const kinds = new Map<string, 'wall' | 'ground' | 'visual' | 'skip'>();
  const kindOf = (name: string): 'wall' | 'ground' | 'visual' | 'skip' => {
    let kind = kinds.get(name);
    if (kind) return kind;
    // Malla física: número + clave de superficie (la más larga que encaje, como hace AC).
    const m = /^\d+(.+)$/.exec(name);
    const key = m ? keys.filter((k) => m[1].startsWith(k)).sort((a, b) => b.length - a.length)[0] : undefined;
    if (m && (key === 'WALL' || (!key && /^WALL/.test(m[1])))) kind = 'wall';
    else if (key) kind = 'ground';
    else kind = name.startsWith('AC_') ? 'skip' : 'visual';
    kinds.set(name, kind);
    return kind;
  };
  const groundNear = (x: number, y: number): number | null => {
    const here = groundAt(x, y);
    if (here !== null) return here;
    for (const r of GROUND_SEARCH_M) {
      let best: number | null = null;
      for (let k = 0; k < 8; k++) {
        const g = groundAt(x + r * Math.cos((k * Math.PI) / 4), y + r * Math.sin((k * Math.PI) / 4));
        if (g !== null && (best === null || g > best)) best = g;
      }
      if (best !== null) return best;
    }
    return null;
  };
  return (name, tri) => {
    const kind = kindOf(name);
    if (kind === 'wall') return true;
    if (kind !== 'visual') return false;
    // Cara hacia abajo (horaria en planta): la base de un neumático o de un muro, que nadie ve
    // desde arriba; se va con el resto de la barrera.
    const [a, b, c] = tri;
    if ((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) < -DOWN_FACING_MIN_AREA) return true;
    let above = -Infinity;
    for (const v of tri) {
      const g = groundNear(v.x, v.y);
      if (g !== null) above = Math.max(above, v.h - g);
    }
    return above > BARRIER_MIN_HEIGHT_M;
  };
}

/** Celda del índice de triángulos de suelo (m). */
const GROUND_CELL_M = 2;

/**
 * Altura del suelo físico a partir de sus triángulos en el plano (x, y, altura; 9 números por
 * triángulo), solo en el recuadro dado: la superficie más alta en cada punto.
 */
export function groundFromTriangles(triangles: Float32Array, box: readonly [number, number, number, number]): GroundAt {
  const cells = new Map<string, number[]>();
  const key = (i: number, j: number): string => `${i},${j}`;
  for (let t = 0; t < triangles.length; t += 9) {
    const xs = [triangles[t], triangles[t + 3], triangles[t + 6]];
    const ys = [triangles[t + 1], triangles[t + 4], triangles[t + 7]];
    const tb = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    if (!overlaps(tb, box)) continue;
    for (let j = Math.floor(tb[1] / GROUND_CELL_M); j <= Math.floor(tb[3] / GROUND_CELL_M); j++) {
      for (let i = Math.floor(tb[0] / GROUND_CELL_M); i <= Math.floor(tb[2] / GROUND_CELL_M); i++) {
        let list = cells.get(key(i, j));
        if (!list) cells.set(key(i, j), (list = []));
        list.push(t);
      }
    }
  }
  return (x, y) => {
    const list = cells.get(key(Math.floor(x / GROUND_CELL_M), Math.floor(y / GROUND_CELL_M)));
    if (!list) return null;
    let best: number | null = null;
    for (const t of list) {
      const [ax, ay, ah, bx, by, bh, cx, cy, ch] = triangles.subarray(t, t + 9);
      const det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
      if (Math.abs(det) < 1e-12) continue;
      const l1 = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / det;
      const l2 = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / det;
      const l3 = 1 - l1 - l2;
      if (l1 < -1e-6 || l2 < -1e-6 || l3 < -1e-6) continue;
      const h = l1 * ah + l2 * bh + l3 * ch;
      if (best === null || h > best) best = h;
    }
    return best;
  };
}

/** Recuadro de las zonas con un margen (m), para preparar solo el suelo que hace falta. */
export function zonesBox(zones: readonly Ring[], margin: number): [number, number, number, number] {
  const [x0, y0, x1, y1] = bboxOf(zones.flat());
  return [x0 - margin, y0 - margin, x1 + margin, y1 + margin];
}
