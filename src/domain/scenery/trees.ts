/**
 * Árboles decorativos: dónde se pueden plantar y cómo se reparten (muestreo de disco de Poisson
 * por lanzamiento de dardos: separación mínima entre troncos, aspecto natural). La malla de cada
 * árbol está en export/ac/sceneryMeshes.
 */
import { pointInRing, type Ring } from '../geometry/polygon';
import { nearestOnPolyline } from '../geometry/polyline';
import { distance, type Vec2 } from '../geometry/vec2';
import type { Scene } from '../project/scene';
import type { TreeKind } from '../project/types';
import { trackClearance } from './proximity';
import type { Random } from './random';
import { TYRE_OUTER_RADIUS_M, tyreStacks } from './tyreWalls';

export const TREE_KINDS: readonly TreeKind[] = ['broadleaf', 'conifer'];
/** Lo que se planta con el pincel: un tipo o una mezcla al azar. */
export type TreeChoice = TreeKind | 'mixed';

export const TREE_SPECS: Readonly<Record<TreeKind, { readonly label: string; readonly mapColor: string; readonly crown: number }>> = {
  /** `crown`: radio de la copa como fracción de la altura. */
  broadleaf: { label: 'Frondoso', mapColor: '#4E8A2E', crown: 0.3 },
  conifer: { label: 'Conífera', mapColor: '#2F5E35', crown: 0.22 },
};

export const TREE_HEIGHT_MIN_M = 3;
export const TREE_HEIGHT_MAX_M = 25;
export const TREE_DEFAULT_HEIGHT_M = 9;
/** Variación de altura de cada árbol respecto a la elegida (±). */
const HEIGHT_JITTER = 0.25;

export type TreeDensity = 'low' | 'medium' | 'high';
/** Separación mínima entre troncos para cada densidad (m). */
export const TREE_DENSITIES: Readonly<Record<TreeDensity, { readonly label: string; readonly spacing: number }>> = {
  low: { label: 'Baja', spacing: 14 },
  medium: { label: 'Media', spacing: 9 },
  high: { label: 'Alta', spacing: 5.5 },
};

/** Distancia por defecto del borde de la pista al tronco más cercano (m). */
export const TREE_DEFAULT_TRACK_CLEARANCE_M = 4;
/** Ancho por defecto de la franja de árboles junto al borde del área (m). */
export const TREE_DEFAULT_BELT_M = 15;
/** A partir de estos árboles la exportación avisa de que AC puede ir lento. */
export const TREE_WARNING_COUNT = 2500;

/** Separación mínima del tronco a un muro de neumáticos y a un cono (m). */
const WALL_CLEARANCE_M = 1 + TYRE_OUTER_RADIUS_M;
const CONE_CLEARANCE_M = 1.5;
/** Intentos de dardo por árbol que cabría en la zona, y topes por operación. */
const ATTEMPTS_PER_SLOT = 3;
const MAX_CIRCLE_ATTEMPTS = 600;
const MAX_BELT_ATTEMPTS = 60000;

/** Radio de la copa en planta (m), para dibujarla en el mapa. */
export const crownRadius = (kind: TreeKind, height: number): number => TREE_SPECS[kind].crown * height;

export interface NewTree {
  readonly position: Vec2;
  readonly kind: TreeKind;
  readonly height: number;
}

export interface PlantOptions {
  readonly kind: TreeChoice;
  readonly height: number;
  /** Separación mínima entre troncos (m). */
  readonly spacing: number;
}

/** Dónde se puede plantar: dentro del área, lejos de la pista, de los muros y de los conos. */
export interface PlantingSite {
  readonly area: Ring;
  readonly isFree: (p: Vec2) => boolean;
  /** Troncos ya plantados. */
  readonly occupied: readonly Vec2[];
}

export function plantingSite(scene: Scene, trackClearanceM: number): PlantingSite {
  const clearance = trackClearance(scene.track);
  const walls = scene.tyreWalls;
  const cones = [...scene.cones, ...scene.autoCones].map((c) => c.position);
  const isFree = (p: Vec2): boolean => {
    if (!pointInRing(p, scene.area)) return false;
    if (clearance(p) < trackClearanceM) return false;
    for (const w of walls) {
      const near = nearestOnPolyline(w.points, p, w.closed);
      if (near && near.distance < WALL_CLEARANCE_M) return false;
      if (w.points.length === 1 && distance(w.points[0], p) < WALL_CLEARANCE_M) return false;
    }
    return !cones.some((c) => distance(c, p) < CONE_CLEARANCE_M);
  };
  return { area: scene.area, isFree, occupied: scene.trees.map((t) => t.position) };
}

/** Rejilla para comprobar rápido la separación con los troncos cercanos. */
class SpacingGrid {
  private readonly cells = new Map<string, Vec2[]>();
  constructor(private readonly spacing: number, points: readonly Vec2[]) {
    for (const p of points) this.add(p);
  }
  private key(ix: number, iy: number): string {
    return `${ix},${iy}`;
  }
  add(p: Vec2): void {
    const k = this.key(Math.floor(p.x / this.spacing), Math.floor(p.y / this.spacing));
    let list = this.cells.get(k);
    if (!list) this.cells.set(k, (list = []));
    list.push(p);
  }
  fits(p: Vec2): boolean {
    const ix = Math.floor(p.x / this.spacing);
    const iy = Math.floor(p.y / this.spacing);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const list = this.cells.get(this.key(ix + dx, iy + dy));
        if (list?.some((q) => distance(p, q) < this.spacing)) return false;
      }
    }
    return true;
  }
}

function newTree(position: Vec2, options: PlantOptions, random: Random): NewTree {
  const kind = options.kind === 'mixed' ? (random() < 0.5 ? 'broadleaf' : 'conifer') : options.kind;
  const height = options.height * (1 - HEIGHT_JITTER + 2 * HEIGHT_JITTER * random());
  return { position, kind, height: Math.round(height * 10) / 10 };
}

/** Lanza dardos con `sample` y planta donde quepa. */
function scatter(site: PlantingSite, options: PlantOptions, attempts: number, sample: () => Vec2 | null, random: Random): NewTree[] {
  const grid = new SpacingGrid(options.spacing, site.occupied);
  const out: NewTree[] = [];
  for (let i = 0; i < attempts; i++) {
    const p = sample();
    if (!p || !grid.fits(p) || !site.isFree(p)) continue;
    grid.add(p);
    out.push(newTree(p, options, random));
  }
  return out;
}

/** Árboles nuevos dentro de un círculo (pincel), respetando los que ya hay. */
export function scatterInCircle(site: PlantingSite, center: Vec2, radius: number, options: PlantOptions, random: Random): NewTree[] {
  const slots = (Math.PI * radius * radius) / (options.spacing * options.spacing);
  const attempts = Math.min(MAX_CIRCLE_ATTEMPTS, Math.ceil(Math.max(1, slots) * ATTEMPTS_PER_SLOT));
  const sample = (): Vec2 => {
    const r = radius * Math.sqrt(random());
    const a = random() * Math.PI * 2;
    return { x: center.x + r * Math.cos(a), y: center.y + r * Math.sin(a) };
  };
  return scatter(site, options, attempts, sample, random);
}

/** Árboles nuevos en una franja de `width` metros junto al borde del área. */
export function scatterBelt(site: PlantingSite, width: number, options: PlantOptions, random: Random): NewTree[] {
  const xs = site.area.map((p) => p.x);
  const ys = site.area.map((p) => p.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  let perimeter = 0;
  site.area.forEach((p, i) => (perimeter += distance(p, site.area[(i + 1) % site.area.length])));
  const slots = (perimeter * width) / (options.spacing * options.spacing);
  // Dardos en el recuadro: los que caen lejos del borde se descartan, así que hacen falta más.
  const boxRatio = ((x1 - x0) * (y1 - y0)) / Math.max(1, perimeter * width);
  const attempts = Math.min(MAX_BELT_ATTEMPTS, Math.ceil(Math.max(1, slots) * ATTEMPTS_PER_SLOT * Math.max(1, boxRatio)));
  const sample = (): Vec2 | null => {
    const p = { x: x0 + random() * (x1 - x0), y: y0 + random() * (y1 - y0) };
    const edge = nearestOnPolyline(site.area, p, true);
    return edge && edge.distance <= width ? p : null;
  };
  return scatter(site, options, attempts, sample, random);
}

/** Ids de los árboles con el tronco dentro del círculo (goma). */
export function treesWithin(trees: ReadonlyArray<{ readonly id: string; readonly position: Vec2 }>, center: Vec2, radius: number): string[] {
  return trees.filter((t) => distance(t.position, center) <= radius).map((t) => t.id);
}

/** Holgura del tronco al comprobar si un árbol ha quedado sobre la pista (m). */
const TRUNK_ON_TRACK_M = 0.3;

/**
 * Muros y árboles que pisan la pista: un muro dibujado encima, o árboles plantados antes de mover
 * el trazado. Para avisar al exportar.
 */
export function sceneryOnTrack(scene: Scene): { walls: number; trees: number } {
  if (!scene.track) return { walls: 0, trees: 0 };
  const clearance = trackClearance(scene.track);
  const walls = scene.tyreWalls.filter((w) => tyreStacks(w.points, w.closed, w.style).some((s) => clearance(s.position) < TYRE_OUTER_RADIUS_M)).length;
  const trees = scene.trees.filter((t) => clearance(t.position) < TRUNK_ON_TRACK_M).length;
  return { walls, trees };
}
