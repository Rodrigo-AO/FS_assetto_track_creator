import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { writeKn5, type Kn5Mesh } from '../src/export/ac/kn5';
import { readKn5 } from '../src/export/ac/kn5Reader';
import { parseZones } from './acInstallerPlugin';
import { planPassages, writePassages } from './acPassages';

/** Malla a partir de puntos de AC (X, Y, Z) y tríos de índices. */
function mesh(points: number[][], indices: number[]): Kn5Mesh {
  const n = points.length;
  return {
    positions: Float32Array.from(points.flat()), normals: new Float32Array(n * 3), uvs: new Float32Array(n * 2), tangents: new Float32Array(n * 3),
    indices: Uint16Array.from(indices), material: 0, castShadows: false, renderable: true,
  };
}

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

describe('zonas de paso sobre un circuito instalado', () => {
  it('recorta copias de los kn5 con barreras en la zona y no toca el circuito', () => {
    const tracks = mkdtempSync(join(tmpdir(), 'atc-passages-'));
    dirs.push(tracks);
    const dir = join(tracks, 'ks_test');
    mkdirSync(join(dir, 'gp', 'data'), { recursive: true });
    const model = (file: string, i: number, position = '0,0,0') => [`[MODEL_${i}]`, `FILE=${file}`, `POSITION=${position}`, 'ROTATION=0,0,0'].join('\r\n');
    writeFileSync(join(dir, 'models_gp.ini'), [model('track.kn5', 0), model('safety.kn5', 1, '100,0,0')].join('\r\n\r\n'));
    writeFileSync(join(dir, 'gp', 'data', 'surfaces.ini'), '[SURFACE_0]\r\nKEY=ASPH\r\n');
    const ground = mesh([[-200, 0, -50], [200, 0, -50], [200, 0, 50], [-200, 0, 50]], [0, 2, 1, 0, 3, 2]);
    writeFileSync(join(dir, 'track.kn5'), writeKn5({ textures: [], materials: [], root: { name: 'R', children: [{ name: '1ASPH_0', mesh: ground, children: [] }] } }));
    // Muro visual de 20 m en Z = 0, desplazado a x = 90…110 por el models.ini.
    const wall = mesh([[-10, 0, 0], [10, 0, 0], [10, 1, 0], [-10, 1, 0]], [0, 1, 2, 0, 2, 3]);
    const safety = writeKn5({ textures: [], materials: [], root: { name: 'R', children: [{ name: 'muro', mesh: wall, children: [] }] } });
    writeFileSync(join(dir, 'safety.kn5'), safety);

    const zone = [{ x: 98, y: -2 }, { x: 102, y: -2 }, { x: 102, y: 2 }, { x: 98, y: 2 }];
    const plan = planPassages(tracks, 'ks_test', 'gp', [zone])!;
    expect(plan.cuts.map(({ file, replacement }) => [file, replacement])).toEqual([['safety.kn5', 'atc_cut_safety.kn5']]);
    expect(planPassages(tracks, 'ks_test', 'gp', [zone])).toBe(plan); // se reutiliza al escribir

    const target = join(tracks, 'atc_mi_pista');
    mkdirSync(target);
    writePassages(target, plan);
    const cut = readKn5(readFileSync(join(target, 'atc_cut_safety.kn5'))).root.children[0].mesh!;
    expect(cut.indices.length).toBeGreaterThan(0);
    expect(readFileSync(join(dir, 'safety.kn5'))).toEqual(Buffer.from(safety)); // el original sigue igual
    expect(existsSync(join(dir, 'atc_cut_safety.kn5'))).toBe(false);
    expect(planPassages(tracks, 'ks_test', 'gp', [[{ x: 0, y: 30 }, { x: 4, y: 30 }, { x: 4, y: 34 }]])!.cuts).toEqual([]);
  });

  it('solo acepta polígonos con coordenadas numéricas', () => {
    expect(parseZones([[{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }]])).toHaveLength(1);
    expect(parseZones([[{ x: 0, y: 0 }, { x: 1, y: 0 }]])).toBeNull();
    expect(parseZones([[{ x: 0, y: 0 }, { x: 'a', y: 0 }, { x: 1, y: 1 }]])).toBeNull();
    expect(parseZones('nada')).toBeNull();
  });
});
