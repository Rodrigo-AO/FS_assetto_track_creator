/**
 * Zonas de paso sobre un circuito de AC instalado: copias recortadas de sus kn5 (sin las barreras
 * de dentro de las zonas) que la pista exportada carga en lugar de los originales. El circuito
 * original no se toca nunca: las copias van en la carpeta de la pista exportada.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Ring } from '../src/domain/geometry/polygon';
import { barrierTest, cutKn5, groundFromTriangles, zonesBox } from '../src/export/ac/kn5Cut';
import { passageFileName, type PassageCut } from '../src/domain/presets/circuit';
import { loadCircuit } from './acCircuit';

/** Margen alrededor de las zonas en el que se prepara el suelo (m). */
const GROUND_MARGIN_M = 10;

export interface PassagePlan {
  readonly cuts: ReadonlyArray<PassageCut & { readonly data: Uint8Array }>;
  /** Modelos girados en el models.ini: no se recortan. */
  readonly skipped: readonly string[];
}

let last: { key: string; plan: PassagePlan } | null = null;

/** Recorta los kn5 del circuito dentro de las zonas (plano del circuito); se guarda el último. */
export function planPassages(tracksDir: string, track: string, layout: string, zones: readonly Ring[]): PassagePlan | null {
  const circuit = loadCircuit(tracksDir, track, layout);
  if (!circuit) return null;
  const key = `${track}/${layout}|${circuit.stamp}|${JSON.stringify(zones)}`;
  if (last?.key === key) return last.plan;
  const isBarrier = barrierTest(circuit.keys, groundFromTriangles(circuit.ground, zonesBox(zones, GROUND_MARGIN_M)));
  const cuts: Array<PassageCut & { data: Uint8Array }> = [];
  const skipped: string[] = [];
  for (const model of circuit.models) {
    if (model.rotation.split(',').some((v) => Number(v) !== 0)) {
      skipped.push(model.file);
      continue;
    }
    const offset = model.position.split(',').map((v) => Number(v) || 0);
    const result = cutKn5(readFileSync(join(tracksDir, track, model.file)), zones, isBarrier, offset);
    if (result) {
      cuts.push({ file: model.file, replacement: passageFileName(model.file), triangles: result.cutTriangles, bytes: result.data.length, data: result.data });
    }
  }
  const plan = { cuts, skipped };
  last = { key, plan };
  return plan;
}

/** Escribe las copias recortadas en la carpeta de la pista exportada (ya instalada). */
export function writePassages(target: string, plan: PassagePlan): void {
  if (!existsSync(target)) throw new Error('La pista no está instalada');
  for (const cut of plan.cuts) writeFileSync(join(target, cut.replacement), cut.data);
}
