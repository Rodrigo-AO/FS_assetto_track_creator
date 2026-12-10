/**
 * Mallas del escenario decorativo: pilas de neumáticos, árboles y sus colisionadores invisibles.
 * Todo se genera aquí, sin modelos externos; las coordenadas siguen `toAc` (X este, Y arriba, Z sur).
 */
import type { Vec2 } from '../../domain/geometry/vec2';
import type { LocalTree } from '../../domain/project/scene';
import { hashString, seededRandom, type Random } from '../../domain/scenery/random';
import { TYRE_HEIGHT_M, TYRE_INNER_RADIUS_M, TYRE_OUTER_RADIUS_M } from '../../domain/scenery/tyreWalls';
import { FLAT_GROUND, MeshData, toAc, type Ground, type Vec3 } from './meshes';

const UP: Vec3 = [0, 1, 0];
const DOWN: Vec3 = [0, -1, 0];

/** Dirección horizontal en AC para un ángulo medido en el plano local (antihorario desde el este). */
const dirAc = (a: number): Vec3 => [Math.cos(a), 0, -Math.sin(a)];

function normalize3(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

// --------------------------------------------------------------------------- neumáticos

const TYRE_SEGMENTS = 10;
/** Redondeo del hombro del neumático (m). */
const TYRE_BEVEL_M = 0.04;
/** Profundidad del hueco central bajo la corona (m): más abajo no se ve. */
const TYRE_HOLE_DEPTH_M = 0.12;

/**
 * Pila de `layers` neumáticos tumbados con el centro en `center`: costado redondeado de cada uno
 * (hombro, banda, hombro), corona superior y hueco central oscuro. Unos 130 vértices por pila de
 * tres: un muro largo lleva miles. UV: u alrededor, v a lo alto de la pila.
 */
export function appendTyreStack(mesh: MeshData, center: Vec2, layers: number, baseY: number): void {
  const R = TYRE_OUTER_RADIUS_M;
  const Ri = TYRE_INNER_RADIUS_M;
  const H = TYRE_HEIGHT_M;
  const total = layers * H;
  const [cx, , cz] = toAc(center, 0);
  // Perfil de un neumático: radio, altura, componente radial y vertical de la normal.
  const profile: ReadonlyArray<readonly [number, number, number, number]> = [
    [R - TYRE_BEVEL_M, 0, 0.6, -0.8],
    [R, H / 2, 1, 0],
    [R - TYRE_BEVEL_M, H, 0.6, 0.8],
  ];
  const ring = (r: number, y: number, nr: number, ny: number): number[] =>
    Array.from({ length: TYRE_SEGMENTS + 1 }, (_, j) => {
      const a = (j / TYRE_SEGMENTS) * Math.PI * 2;
      const d = dirAc(a);
      const n = normalize3([d[0] * nr, ny, d[2] * nr]);
      return mesh.vertex([cx + d[0] * r, y, cz + d[2] * r], n, [(j / TYRE_SEGMENTS) * 3, 1 - (y - baseY) / total], [-d[2], 0, d[0]]);
    });
  const band = (lo: number[], hi: number[], nr: number, ny: number): void => {
    for (let j = 0; j < TYRE_SEGMENTS; j++) {
      const d = dirAc(((j + 0.5) / TYRE_SEGMENTS) * Math.PI * 2);
      mesh.quad(lo[j], lo[j + 1], hi[j + 1], hi[j], [d[0] * nr, ny, d[2] * nr]);
    }
  };
  for (let layer = 0; layer < layers; layer++) {
    const y0 = baseY + layer * H;
    const rings = profile.map(([r, dy, nr, ny]) => ring(r, y0 + dy, nr, ny));
    band(rings[0], rings[1], 0.8, -0.4);
    band(rings[1], rings[2], 0.8, 0.4);
  }
  const top = baseY + total;
  // Corona (de hombro a hueco); el borde del hueco comparte vértices con la pared, normal en diagonal.
  const crownOut = ring(R - TYRE_BEVEL_M, top, 0, 1);
  const lip = ring(Ri, top, -0.6, 0.8);
  for (let j = 0; j < TYRE_SEGMENTS; j++) mesh.quad(crownOut[j], crownOut[j + 1], lip[j + 1], lip[j], UP);
  const bottom = ring(Ri, top - TYRE_HOLE_DEPTH_M, -0.6, 0.8);
  band(bottom, lip, -1, 0);
  const middle = mesh.vertex([cx, top - TYRE_HOLE_DEPTH_M, cz], UP, [0.5, 1]);
  for (let j = 0; j < TYRE_SEGMENTS; j++) mesh.triangle(bottom[j], bottom[j + 1], middle, UP);
}

/** Paso con el que el colisionador sigue el relieve (m). */
const COLLIDER_STEP_M = 1;
/** El colisionador se hunde en el suelo para no dejar rendija en los desniveles (m). */
const COLLIDER_SINK_M = 0.3;

/** Franja vertical de doble cara entre dos puntos, apoyada en el suelo. */
function appendFence(mesh: MeshData, a: Vec2, b: Vec2, height: number, ground: Ground): void {
  const dx = b.x - a.x;
  const dz = -(b.y - a.y);
  const len = Math.hypot(dx, dz);
  if (len < 1e-6) return;
  const steps = Math.max(1, Math.ceil(len / COLLIDER_STEP_M));
  for (let k = 0; k < steps; k++) {
    const p = { x: a.x + ((b.x - a.x) * k) / steps, y: a.y + ((b.y - a.y) * k) / steps };
    const q = { x: a.x + ((b.x - a.x) * (k + 1)) / steps, y: a.y + ((b.y - a.y) * (k + 1)) / steps };
    const gp = ground(p);
    const gq = ground(q);
    for (const side of [1, -1]) {
      const n: Vec3 = [(side * -dz) / len, 0, (side * dx) / len];
      const quad = [toAc(p, gp - COLLIDER_SINK_M), toAc(q, gq - COLLIDER_SINK_M), toAc(q, gq + height), toAc(p, gp + height)].map((v) => mesh.vertex(v, n, [0, 0]));
      mesh.quad(quad[0], quad[1], quad[2], quad[3], n);
    }
  }
}

/** Línea desplazada `d` metros a la izquierda (inglete limitado en los vértices). */
function offsetLine(points: readonly Vec2[], closed: boolean, d: number): Vec2[] {
  const n = points.length;
  const segNormal = (i: number, j: number): Vec2 => {
    const dx = points[j].x - points[i].x;
    const dy = points[j].y - points[i].y;
    const len = Math.hypot(dx, dy) || 1;
    return { x: -dy / len, y: dx / len };
  };
  return points.map((p, i) => {
    const prev = i > 0 ? segNormal(i - 1, i) : closed ? segNormal(n - 1, 0) : null;
    const next = i < n - 1 ? segNormal(i, i + 1) : closed ? segNormal(n - 1, 0) : null;
    const a = prev ?? next!;
    const b = next ?? prev!;
    const m = { x: a.x + b.x, y: a.y + b.y };
    const mLen = Math.hypot(m.x, m.y);
    if (mLen < 1e-6) return { x: p.x + a.x * d, y: p.y + a.y * d };
    const cos = (m.x * a.x + m.y * a.y) / mLen;
    const k = d / Math.max(0.5, cos);
    return { x: p.x + (m.x / mLen) * k, y: p.y + (m.y / mLen) * k };
  });
}

/**
 * Colisionador de un muro de neumáticos: las dos caras del muro (a ±radio de la línea) y, si es
 * abierto, sus extremos. Así el coche choca con la cara de los neumáticos, no con su eje.
 */
export function appendTyreWallCollider(mesh: MeshData, points: readonly Vec2[], closed: boolean, height: number, ground: Ground = FLAT_GROUND): void {
  if (points.length < 2) return;
  const loop = closed && points.length > 2;
  const sides = [offsetLine(points, loop, TYRE_OUTER_RADIUS_M), offsetLine(points, loop, -TYRE_OUTER_RADIUS_M)];
  for (const line of sides) {
    for (let i = 0; i + 1 < line.length; i++) appendFence(mesh, line[i], line[i + 1], height, ground);
    if (loop) appendFence(mesh, line[line.length - 1], line[0], height, ground);
  }
  if (!loop) {
    const last = points.length - 1;
    appendFence(mesh, sides[0][0], sides[1][0], height, ground);
    appendFence(mesh, sides[0][last], sides[1][last], height, ground);
  }
}

// --------------------------------------------------------------------------- árboles

/** Escala de las UV del tronco y la copa (repeticiones por metro). */
const TREE_UV_PER_M = 0.4;

/** Esfera unidad: icosaedro subdividido una vez (42 vértices, 80 caras). */
const ICOSPHERE = (() => {
  const t = (1 + Math.sqrt(5)) / 2;
  const verts: Vec3[] = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ].map((v) => normalize3(v as unknown as Vec3));
  const faces = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ];
  const mids = new Map<string, number>();
  const mid = (a: number, b: number): number => {
    const key = a < b ? `${a}_${b}` : `${b}_${a}`;
    let i = mids.get(key);
    if (i === undefined) {
      const [p, q] = [verts[a], verts[b]];
      verts.push(normalize3([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2]));
      mids.set(key, (i = verts.length - 1));
    }
    return i;
  };
  const out: number[][] = [];
  for (const [a, b, c] of faces) {
    const [ab, bc, ca] = [mid(a, b), mid(b, c), mid(c, a)];
    out.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
  }
  return { verts, faces: out };
})();

/** Tronco troncocónico sin tapas (arriba queda dentro de la copa). */
function appendTrunk(mesh: MeshData, cx: number, cz: number, y0: number, y1: number, r0: number, r1: number, turn: number): void {
  const segments = 7;
  const ring = (r: number, y: number): number[] =>
    Array.from({ length: segments + 1 }, (_, j) => {
      const d = dirAc(turn + (j / segments) * Math.PI * 2);
      return mesh.vertex([cx + d[0] * r, y, cz + d[2] * r], d, [(j / segments) * 2, -y * TREE_UV_PER_M * 2], [-d[2], 0, d[0]]);
    });
  const lo = ring(r0, y0);
  const hi = ring(r1, y1);
  for (let j = 0; j < segments; j++) {
    const d = dirAc(turn + ((j + 0.5) / segments) * Math.PI * 2);
    mesh.quad(lo[j], lo[j + 1], hi[j + 1], hi[j], d);
  }
}

/** Mancha de follaje: esfera deformada con ruido, normales radiales (luz suave como una copa). */
function appendBlob(mesh: MeshData, c: Vec3, rx: number, ry: number, random: Random): void {
  const base = mesh.vertexCount;
  for (const d of ICOSPHERE.verts) {
    const k = 1 + (random() - 0.5) * 0.3;
    const p: Vec3 = [c[0] + d[0] * rx * k, c[1] + d[1] * ry * k, c[2] + d[2] * rx * k];
    mesh.vertex(p, normalize3([d[0], d[1] + 0.25, d[2]]), [(p[0] + p[2]) * TREE_UV_PER_M, -p[1] * TREE_UV_PER_M]);
  }
  for (const [a, b, cc] of ICOSPHERE.faces) {
    const [p, q, r] = [ICOSPHERE.verts[a], ICOSPHERE.verts[b], ICOSPHERE.verts[cc]];
    mesh.triangle(base + a, base + b, base + cc, [p[0] + q[0] + r[0], p[1] + q[1] + r[1], p[2] + q[2] + r[2]]);
  }
}

/** Piso de una conífera: cono con la falda irregular y tapa inferior. */
function appendTier(mesh: MeshData, cx: number, cz: number, y0: number, height: number, radius: number, turn: number, random: Random): void {
  const segments = 9;
  const slope = radius / height;
  const ring = Array.from({ length: segments + 1 }, (_, j) => {
    const a = turn + (j / segments) * Math.PI * 2;
    const d = dirAc(a);
    const droop = j === segments ? 0 : (random() - 0.5) * 0.12 * height;
    const r = radius * (j === segments ? 1 : 0.9 + random() * 0.2);
    return { d, p: [cx + d[0] * r, y0 + droop, cz + d[2] * r] as Vec3 };
  });
  ring[segments] = { ...ring[segments], p: ring[0].p };
  const side = ring.map(({ d, p }) => mesh.vertex(p, normalize3([d[0], slope, d[2]]), [(p[0] + p[2]) * TREE_UV_PER_M, -p[1] * TREE_UV_PER_M]));
  const apex = mesh.vertex([cx, y0 + height, cz], UP, [(cx + cz) * TREE_UV_PER_M, -(y0 + height) * TREE_UV_PER_M]);
  for (let j = 0; j < segments; j++) {
    const d = dirAc(turn + ((j + 0.5) / segments) * Math.PI * 2);
    mesh.triangle(side[j], side[j + 1], apex, [d[0], slope, d[2]]);
  }
  const under = ring.map(({ p }) => mesh.vertex(p, DOWN, [(p[0] + p[2]) * TREE_UV_PER_M, -p[1] * TREE_UV_PER_M]));
  const hub = mesh.vertex([cx, y0 + height * 0.08, cz], DOWN, [(cx + cz) * TREE_UV_PER_M, -y0 * TREE_UV_PER_M]);
  for (let j = 0; j < segments; j++) mesh.triangle(under[j], under[j + 1], hub, DOWN);
}

/** Radio del tronco en la base (m) para un árbol de esta altura. */
export const trunkRadius = (tree: Pick<LocalTree, 'kind' | 'height'>): number =>
  (tree.kind === 'conifer' ? 0.018 : 0.024) * tree.height + 0.05;

/**
 * Árbol con la base en `baseY`: tronco en `trunk` y copa en `crown`. Su forma (giro, manchas de la
 * copa, pisos de la conífera) sale del id, así que es la misma en cada exportación.
 */
export function appendTree(trunk: MeshData, crown: MeshData, tree: LocalTree, baseY: number): void {
  const random = seededRandom(hashString(tree.id));
  const H = tree.height;
  const [cx, , cz] = toAc(tree.position, 0);
  const turn = random() * Math.PI * 2;
  const r0 = trunkRadius(tree);
  if (tree.kind === 'conifer') {
    appendTrunk(trunk, cx, cz, baseY - 0.1, baseY + 0.45 * H, r0, r0 * 0.5, turn);
    const tiers = 4;
    for (let k = 0; k < tiers; k++) {
      const y0 = baseY + H * (0.12 + 0.19 * k);
      const h = H * (0.36 - 0.02 * k);
      const r = H * 0.22 * (1 - 0.2 * k) * (0.9 + random() * 0.2);
      appendTier(crown, cx, cz, y0, h, r, turn + random(), random);
    }
    return;
  }
  appendTrunk(trunk, cx, cz, baseY - 0.1, baseY + 0.55 * H, r0, r0 * 0.6, turn);
  const rx = 0.3 * H * (0.9 + random() * 0.2);
  const ry = 0.32 * H;
  appendBlob(crown, [cx, baseY + 0.64 * H, cz], rx, ry, random);
  // Una o dos manchas más a los lados: la silueta deja de ser una bola.
  const extra = 1 + Math.floor(random() * 2);
  for (let k = 0; k < extra; k++) {
    const d = dirAc(turn + (k * Math.PI * 2) / extra + random());
    const off = rx * (0.35 + random() * 0.2);
    appendBlob(crown, [cx + d[0] * off, baseY + (0.5 + random() * 0.15) * H, cz + d[2] * off], rx * 0.65, ry * 0.6, random);
  }
}

/** Altura del colisionador del tronco (m): basta para que el coche no lo atraviese. */
const TRUNK_COLLIDER_HEIGHT_M = 3;

/** Colisionador del tronco: prisma hexagonal invisible. */
export function appendTrunkCollider(mesh: MeshData, tree: LocalTree, baseY: number): void {
  const r = trunkRadius(tree) * 1.1;
  const corners = Array.from({ length: 6 }, (_, k) => {
    const a = (k / 6) * Math.PI * 2;
    return { x: tree.position.x + Math.cos(a) * r, y: tree.position.y + Math.sin(a) * r };
  });
  const y0 = baseY - COLLIDER_SINK_M;
  const y1 = baseY + TRUNK_COLLIDER_HEIGHT_M;
  for (let k = 0; k < 6; k++) {
    const a = corners[k];
    const b = corners[(k + 1) % 6];
    const m = { x: (a.x + b.x) / 2 - tree.position.x, y: (a.y + b.y) / 2 - tree.position.y };
    const n = normalize3([m.x, 0, -m.y]);
    const quad = [toAc(a, y0), toAc(b, y0), toAc(b, y1), toAc(a, y1)].map((v) => mesh.vertex(v, n, [0, 0]));
    mesh.quad(quad[0], quad[1], quad[2], quad[3], n);
  }
}
