import { describe, expect, it } from 'vitest';
import { vec } from '../../domain/geometry/vec2';
import { writeKn5, type Kn5Mesh, type Kn5Node } from './kn5';
import { readKn5 } from './kn5Reader';
import { barrierTest, cutKn5, groundFromTriangles, type GroundAt } from './kn5Cut';

/** Malla a partir de puntos en coordenadas de AC (X, Y, Z) y tríos de índices. */
function mesh(points: ReadonlyArray<readonly [number, number, number]>, indices: number[]): Kn5Mesh {
  const n = points.length;
  return {
    positions: Float32Array.from(points.flat()),
    normals: Float32Array.from({ length: n * 3 }, (_, i) => (i % 3 === 2 ? 1 : 0)),
    uvs: Float32Array.from(points.flatMap((p) => [p[0] / 10, p[1]])),
    tangents: Float32Array.from({ length: n * 3 }, (_, i) => (i % 3 === 0 ? 1 : 0)),
    indices: Uint16Array.from(indices),
    material: 0,
    castShadows: true,
    renderable: true,
  };
}

/** Muro vertical de 1 m a lo largo de X (de −10 a 10), en Z = z. */
const wall = (z = 0): Kn5Mesh => mesh([[-10, 0, z], [10, 0, z], [10, 1, z], [-10, 1, z]], [0, 1, 2, 0, 2, 3]);
/** Suelo plano de 40 × 40 m a la altura y. */
const floor = (y = 0): Kn5Mesh => mesh([[-20, y, -20], [20, y, -20], [20, y, 20], [-20, y, 20]], [0, 2, 1, 0, 3, 2]);

const leaf = (name: string, m: Kn5Mesh): Kn5Node => ({ name, mesh: m, children: [] });
const kn5 = (children: Kn5Node[]): Uint8Array =>
  writeKn5({ textures: [], materials: [{ name: 'm', shader: 'ksPerPixel', properties: [], textures: [] }], root: { name: 'root', children } });

const square = (half: number, cx = 0, cy = 0) => [vec(cx - half, cy - half), vec(cx + half, cy - half), vec(cx + half, cy + half), vec(cx - half, cy + half)];
const FLAT: GroundAt = () => 0;
const KEYS = ['ROAD', 'GRASS', 'WALL'];

/** Triángulos de una malla en el plano (x = X, y = −Z) con su área en 3D. */
function triangles(m: Kn5Mesh): Array<{ cx: number; cy: number; area: number }> {
  const P = m.positions;
  const out = [];
  for (let k = 0; k < m.indices.length; k += 3) {
    const [a, b, c] = [m.indices[k], m.indices[k + 1], m.indices[k + 2]].map((i) => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]);
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const area = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
    out.push({ cx: (a[0] + b[0] + c[0]) / 3, cy: -(a[2] + b[2] + c[2]) / 3, area });
  }
  return out;
}
const meshOf = (data: Uint8Array, name: string): Kn5Mesh => {
  const find = (n: Kn5Node): Kn5Node | undefined => (n.name === name ? n : n.children.map(find).find(Boolean));
  return find(readKn5(data).root)!.mesh!;
};

describe('cutKn5', () => {
  it('abre un hueco en el muro justo en el borde de la zona y deja el suelo intacto', () => {
    const data = kn5([leaf('1ROAD', floor()), leaf('1WALL_A', wall()), leaf('valla', wall(5))]);
    const result = cutKn5(data, [square(2)], barrierTest(KEYS, FLAT));
    expect(result).not.toBeNull();
    expect(result!.meshes).toEqual(['1WALL_A']);
    const cut = triangles(meshOf(result!.data, '1WALL_A'));
    // Quedan 16 m² de los 20: el hueco mide lo mismo que la zona (4 m) y no queda nada dentro.
    expect(cut.reduce((s, t) => s + t.area, 0)).toBeCloseTo(16, 4);
    expect(cut.every((t) => Math.abs(t.cx) >= 2 - 1e-4)).toBe(true);
    // El suelo y la valla de fuera de la zona salen tal cual.
    expect(meshOf(result!.data, '1ROAD')).toEqual(meshOf(data, '1ROAD'));
    expect(meshOf(result!.data, 'valla')).toEqual(meshOf(data, 'valla'));
  });

  it('recorta las barreras solo visuales que sobresalen del suelo, no lo pintado en él', () => {
    const lines = mesh([[-10, 0.01, -1], [10, 0.01, -1], [10, 0.01, 1], [-10, 0.01, 1]], [0, 2, 1, 0, 3, 2]);
    const data = kn5([leaf('0TWALL1_SUB0', wall()), leaf('lineas', lines)]);
    const result = cutKn5(data, [square(2)], barrierTest(KEYS, FLAT));
    expect(result!.meshes).toEqual(['0TWALL1_SUB0']);
    expect(triangles(meshOf(result!.data, 'lineas'))).toHaveLength(2);
  });

  it('interpola UV y normales en los vértices nuevos', () => {
    const result = cutKn5(kn5([leaf('1WALL', wall())]), [square(2)], barrierTest(KEYS, FLAT))!;
    const m = meshOf(result.data, '1WALL');
    for (let i = 4; i < m.positions.length / 3; i++) {
      expect(m.uvs[i * 2]).toBeCloseTo(m.positions[i * 3] / 10, 5);
      expect(Math.hypot(m.normals[i * 3], m.normals[i * 3 + 1], m.normals[i * 3 + 2])).toBeCloseTo(1, 5);
    }
  });

  it('tiene en cuenta los dummies y la posición del models.ini', () => {
    // Muro desplazado 30 m en X por un dummy y −5 m más por el models.ini: queda centrado en x = 25.
    const moved: Kn5Node = { name: 'grupo', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 30, 0, 0, 1], children: [leaf('1WALL', wall())] };
    const data = kn5([moved]);
    expect(cutKn5(data, [square(2)], barrierTest(KEYS, FLAT), [-5, 0, 0])).toBeNull();
    const result = cutKn5(data, [square(2, 25)], barrierTest(KEYS, FLAT), [-5, 0, 0]);
    expect(triangles(meshOf(result!.data, '1WALL')).reduce((s, t) => s + t.area, 0)).toBeCloseTo(16, 4);
  });

  it('una zona cóncava solo quita lo que cae dentro', () => {
    // «U» que rodea el muro sin tocarlo en el centro (x de −1 a 1).
    const u = [vec(-3, -2), vec(-1, -2), vec(-1, 1), vec(1, 1), vec(1, -2), vec(3, -2), vec(3, 2), vec(-3, 2)];
    const result = cutKn5(kn5([leaf('1WALL', wall(0.5))]), [u], barrierTest(KEYS, FLAT))!;
    // El muro está en y = −0.5: dentro de los dos brazos de la U (2 m cada uno), fuera en el centro.
    expect(triangles(meshOf(result.data, '1WALL')).reduce((s, t) => s + t.area, 0)).toBeCloseTo(16, 4);
  });

  it('quita enteros los objetos pequeños con el centro dentro y recorta los que solo asoman', () => {
    // Dos bloques de 3 m en la misma malla: uno centrado en x = 1 (dentro de la zona, que llega a
    // x = 2) y otro en x = 3 (fuera; su mitad izquierda entra 0.5 m en la zona).
    const block = (cx: number): Array<[number, number, number]> => [[cx - 1.5, 0, 0], [cx + 1.5, 0, 0], [cx + 1.5, 1, 0], [cx - 1.5, 1, 0]];
    const blocks = mesh([...block(1), ...block(3)], [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
    const result = cutKn5(kn5([leaf('bloques', blocks)]), [square(2)], barrierTest(KEYS, FLAT))!;
    const left = triangles(meshOf(result.data, 'bloques'));
    // Del primero no queda nada; del segundo, lo que está fuera de la zona (2.5 de 3 m).
    expect(left.every((t) => t.cx > 2)).toBe(true);
    expect(left.reduce((s, t) => s + t.area, 0)).toBeCloseTo(2.5, 4);
  });

  it('devuelve null si la zona no toca ninguna barrera', () => {
    const data = kn5([leaf('1ROAD', floor()), leaf('1WALL', wall(8))]);
    expect(cutKn5(data, [square(2)], barrierTest(KEYS, FLAT))).toBeNull();
    expect(cutKn5(data, [], barrierTest(KEYS, FLAT))).toBeNull();
  });
});

describe('barrierTest', () => {
  it('mide la altura sobre el suelo cercano cuando no hay suelo justo debajo', () => {
    const ground: GroundAt = (x) => (x < 0 ? 2 : null);
    const test = barrierTest(KEYS, ground);
    // Bordillo a 2.1 m (0.1 sobre el suelo vecino) y barrera a 3 m.
    expect(test('pieza', [{ x: 0.5, y: 0, h: 2.1 }, { x: 0.6, y: 0, h: 2.1 }, { x: 0.5, y: 1, h: 2.1 }])).toBe(false);
    expect(test('pieza', [{ x: 0.5, y: 0, h: 2 }, { x: 0.6, y: 0, h: 3 }, { x: 0.5, y: 1, h: 2 }])).toBe(true);
    expect(test('1ROAD_x', [{ x: 0.5, y: 0, h: 9 }, { x: 0.6, y: 0, h: 9 }, { x: 0.5, y: 1, h: 9 }])).toBe(false);
  });
});

describe('groundFromTriangles', () => {
  it('da la superficie más alta en cada punto', () => {
    const tris = Float32Array.from([0, 0, 1, 10, 0, 1, 0, 10, 1, 0, 0, 3, 4, 0, 3, 0, 4, 3]);
    const at = groundFromTriangles(tris, [-1, -1, 11, 11]);
    expect(at(1, 1)).toBeCloseTo(3);
    expect(at(6, 1)).toBeCloseTo(1);
    expect(at(9, 9)).toBeNull();
  });
});
