import { CONE_COLORS, CONE_SPECS } from '../../domain/cones/coneSpecs';
import { leftNormal, scale, sub, type Vec2 } from '../../domain/geometry/vec2';
import type { Scene } from '../../domain/project/scene';
import type { ConeColor, SurfaceType, TrackProject, TreeKind } from '../../domain/project/types';
import { SURFACES } from '../../domain/surfaces/surfaceTypes';
import { pointAt } from '../../domain/track/centerline';
import { gateCenter, gateForward, gateTrackPosition, type LocalGate } from '../../domain/track/gates';
import { encodeDds } from '../binary/dds';
import type { RgbaImage } from '../binary/image';
import type { Kn5Material, Kn5Model, Kn5Node, Kn5Texture } from './kn5';
import { appendCone, appendConeCollider, appendDraped, appendGridDraped, appendGround, appendStripe, appendWall, FLAT_GROUND, MeshData, toAc, type Ground } from './meshes';
import { layoutSurfaces } from './surfaceLayout';
import { appendDirtDecal, appendDirtPhysics, dirtDecalImage } from './dirtMeshes';
import { appendReliefPatch } from './reliefMeshes';
import { rasterizeRelief, reliefAt, reliefTileHasData } from '../../domain/relief/relief';
import { DIRT_MATERIALS, DIRT_SPECS, rasterizeDirt } from '../../domain/dirt/dirt';
import { barkTexture, coneTexture, foliageTexture, rubberTexture, solidTexture, SURFACE_TILE_METERS, surfaceTexture } from './textures';
import { hashString } from '../../domain/scenery/random';
import { TYRE_COLORS, tyreStacks, tyreWallHeight, type TyreColor } from '../../domain/scenery/tyreWalls';
import { appendTree, appendTrunkCollider, appendTyreStack, appendTyreWallCollider } from './sceneryMeshes';

export interface SatelliteTexture {
  readonly image: RgbaImage;
  /** Extensión que cubre la imagen en metros locales. */
  readonly min: Vec2;
  readonly max: Vec2;
}

export interface SceneOptions {
  readonly pitCount: number;
  readonly perimeterWalls: boolean;
  readonly satellite: SatelliteTexture | null;
  /**
   * Escenario 3D de un preset o circuito de AC: aporta el suelo físico y el relieve. El kn5 de la
   * pista solo lleva entonces conos, líneas, muros y dummies apoyados en `ground`, más las zonas
   * dibujadas si `zones` no es false (sobre un circuito no se genera ningún suelo).
   */
  readonly environment?: {
    readonly ground: Ground;
    readonly zones?: boolean;
    /**
     * Escenario 3D: su suelo se deforma con el Desnivelador (`deformSceneGround`) y lo de la pista
     * lo sigue, también hacia abajo. Si no (circuito de AC), el desnivel solo sube, con un parche.
     */
    readonly deformsGround?: boolean;
  } | null;
}

/** Lado de los triángulos del suelo propio donde hay desniveles (m). */
const RELIEF_DRAPE_STEP_M = 0.5;

/** Lado de las casillas en que se agrupan los conos en mallas (m). */
const CONE_TILE_M = 25;

/** Elevación de las zonas dibujadas sobre el suelo de un preset (evita coincidir con él). */
const ZONE_LIFT_M = 0.02;

export interface Pose {
  readonly position: Vec2;
  /** Dirección de avance unitaria. */
  readonly forward: Vec2;
}

const GRID_FIRST_OFFSET_M = 4;
const GRID_SPACING_M = 8;
const HOTLAP_OFFSET_M = 20;
const DUMMY_HEIGHT_M = 0.2;
const WALL_HEIGHT_M = 1.5;

// --------------------------------------------------------------------------- posiciones de salida

/** Parrilla detrás de la línea de salida/meta, siguiendo la pista si existe. */
export function gridPoses(scene: Scene, gate: LocalGate, count: number, firstOffset = GRID_FIRST_OFFSET_M): Pose[] {
  return Array.from({ length: count }, (_, i) => {
    const back = firstOffset + i * GRID_SPACING_M;
    if (scene.track) {
      const m = pointAt(scene.track, gateTrackPosition(scene.track, gate) - back);
      return { position: m.position, forward: m.tangent };
    }
    const forward = gateForward(gate);
    return { position: sub(gateCenter(gate), scale(forward, back)), forward };
  });
}

/** Matriz de dummy de AC: filas izquierda, arriba, avance y posición. */
function dummyMatrix(position: Vec2, forward: Vec2, y: number): number[] {
  const left = leftNormal(forward);
  return [left.x, 0, -left.y, 0, 0, 1, 0, 0, forward.x, 0, -forward.y, 0, position.x, y, -position.y, 1];
}

const dummy = (name: string, pose: Pose, ground: Ground): Kn5Node => ({
  name,
  matrix: dummyMatrix(pose.position, pose.forward, ground(pose.position) + DUMMY_HEIGHT_M),
  children: [],
});

function timingDummies(index: number, gate: LocalGate, ground: Ground): Kn5Node[] {
  const forward = gateForward(gate);
  return [
    dummy(`AC_TIME_${index}_L`, { position: gate.left, forward }, ground),
    dummy(`AC_TIME_${index}_R`, { position: gate.right, forward }, ground),
  ];
}

// --------------------------------------------------------------------------- materiales

type Light = Readonly<{ ambient: number; diffuse: number }>;

/** Suelos generados por la app (texturas oscuras, calibradas con estos valores). */
const SURFACE_LIGHT: Light = { ambient: 0.4, diffuse: 0.45 };
/**
 * Asfalto, algo más oscuro que los demás suelos. Medido en AC con parches sobre la recta de
 * Montmeló (misma luz y exposición): con 0,4 / 0,45 igualaba al asfalto de Kunos visto desde arriba;
 * con 0,3 / 0,3 queda un 20–25 % más oscuro. Casi todo el brillo lo pone el término difuso: el
 * especular 0,05 y el ambiente apenas cuentan. El de Kunos (ksMultilayer_fresnel_nm) se oscurece
 * además en rasante al reflejar el cielo; este es solo difuso.
 */
const ASPHALT_LIGHT: Light = { ambient: 0.3, diffuse: 0.3 };
const SURFACE_LIGHTS: Readonly<Record<SurfaceType, Light>> = { asphalt: ASPHALT_LIGHT, grass: SURFACE_LIGHT, gravel: SURFACE_LIGHT };
/** Conos: valores de Kunos para objetos; con los de suelo el naranja se veía amarillo in-game. */
const CONE_LIGHT = { ambient: 0.3, diffuse: 0.25 };
/** Neumáticos y árboles: los mismos valores de objeto que los conos. */
const OBJECT_LIGHT = CONE_LIGHT;

class MaterialLibrary {
  readonly textures: Kn5Texture[] = [];
  readonly materials: Kn5Material[] = [];
  private readonly index = new Map<string, number>();

  /** Material ksPerPixel con una textura difusa; devuelve su índice. */
  diffuse(name: string, image: () => RgbaImage, specular = 0.05, light: Light = SURFACE_LIGHT): number {
    const existing = this.index.get(name);
    if (existing !== undefined) return existing;
    const texture = `${name.toLowerCase()}.dds`;
    this.textures.push({ name: texture, data: encodeDds(image()) });
    this.materials.push({
      name,
      shader: 'ksPerPixel',
      properties: [
        { name: 'ksAmbient', a: light.ambient }, { name: 'ksDiffuse', a: light.diffuse }, { name: 'ksSpecular', a: specular },
        { name: 'ksSpecularEXP', a: 20 }, { name: 'ksEmissive', a: 0 }, { name: 'ksAlphaRef', a: 0 },
      ],
      textures: [['txDiffuse', 0, texture]],
    });
    this.index.set(name, this.materials.length - 1);
    return this.materials.length - 1;
  }

  /** Material de un suelo de la app (asfalto, césped, grava). */
  surface(type: SurfaceType): number {
    return this.diffuse(`ATC_${type.toUpperCase()}`, () => surfaceTexture(type), 0.05, SURFACE_LIGHTS[type]);
  }

  /**
   * Calca semitransparente sobre el suelo, como las manchas de los circuitos de Kunos: ksPerPixel
   * con mezcla alfa (blend 1) y profundidad de solo lectura (depthMode 1).
   */
  decal(name: string, image: RgbaImage): number {
    const index = this.diffuse(name, () => image, 0.02, CONE_LIGHT);
    this.materials[index] = { ...this.materials[index], blend: 1, depthMode: 1 };
    return index;
  }
}

// --------------------------------------------------------------------------- escena

function meshNodes(prefix: string, mesh: MeshData, material: number, physics: boolean, renderable = true): Kn5Node[] {
  if (mesh.isEmpty) return [];
  return mesh
    .toKn5Meshes(material, { castShadows: renderable && !physics, renderable })
    .map((m, i) => ({ name: `${prefix}_${i}`, mesh: m, children: [] }));
}

/** Prefijo de los conos derribables: AC trata como objeto físico todo nodo `AC_POBJECT_…`. */
export const PHYSICS_CONE_PREFIX = 'AC_POBJECT_ATC_CONE_';
/** Holgura sobre el suelo al colocar un cono derribable (m): cae y se asienta al empezar. */
const PHYSICS_CONE_DROP_M = 0.005;

/**
 * Cono derribable con la estructura de los objetos físicos de Kunos: un nodo `AC_POBJECT_…` en la
 * base del cono, una malla hija con el mismo nombre que AC usa como colisionador (invisible) y la
 * malla visible. Masa: la de AC por defecto para estos objetos (1 kg), la de un cono real.
 */
function physicsCone(cone: { position: Vec2; color: ConeColor }, index: number, baseY: number, material: number, hiddenMaterial: number): Kn5Node {
  const spec = CONE_SPECS[cone.color];
  const name = `${PHYSICS_CONE_PREFIX}${index}`;
  const visual = new MeshData();
  appendCone(visual, { x: 0, y: 0 }, spec, 0);
  const collider = new MeshData();
  appendConeCollider(collider, spec);
  const [x, y, z] = toAc(cone.position, baseY + PHYSICS_CONE_DROP_M);
  return {
    name,
    matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1],
    children: [
      { name, mesh: collider.toKn5Meshes(hiddenMaterial, { castShadows: false, renderable: false })[0], children: [] },
      { name: `ATC_CONE_${index}`, mesh: visual.toKn5Meshes(material, { castShadows: true, renderable: true })[0], children: [] },
    ],
  };
}

function surfaceUv(type: SurfaceType): (v: Vec2) => readonly [number, number] {
  const tile = SURFACE_TILE_METERS[type];
  return (v) => [v.x / tile, -v.y / tile];
}

/**
 * Altura del suelo final: la del escenario (o plano) más el Desnivelador. En mapa libre deforma el
 * propio suelo y en un escenario el suyo (sube y baja); sobre un circuito de AC solo puede subir,
 * con un parche encima de su suelo.
 */
function groundModel(scene: Scene, environment: SceneOptions['environment']) {
  const env = environment ?? null;
  const relief = rasterizeRelief(scene.relief);
  const base: Ground = env?.ground ?? FLAT_GROUND;
  const patchOnly = env !== null && !env.deformsGround;
  const ground: Ground = !relief.size ? base : patchOnly ? (p) => base(p) + Math.max(0, reliefAt(relief, p)) : (p) => base(p) + reliefAt(relief, p);
  return { env, relief, base, patchOnly, ground };
}

/** Altura del suelo sobre la que se apoya todo lo de la pista (conos, líneas, dummies, IA, cámaras). */
export const sceneGround = (scene: Scene, environment: SceneOptions['environment']): Ground => groundModel(scene, environment).ground;

/**
 * Construye el modelo kn5 de la pista. Las mallas físicas siguen la convención de Kunos:
 * un número seguido de la clave de superficie (`1ROAD_…`, `1GRASS_…`, `1WALL_…`).
 */
export function buildTrackModel(project: TrackProject, scene: Scene, options: SceneOptions): Kn5Model {
  const lib = new MaterialLibrary();
  const children: Kn5Node[] = [];
  const { env, relief, base, patchOnly, ground } = groundModel(scene, options.environment);
  const refine = relief.size ? { step: RELIEF_DRAPE_STEP_M, where: (p: Vec2) => reliefTileHasData(relief, p) } : undefined;

  const layers = env?.zones === false ? [] : layoutSurfaces(project, scene, env === null);
  for (const layer of layers) {
    const key = SURFACES[layer.type].physics.key;
    const useSatellite = layer.role === 'base' && options.satellite !== null;
    const mesh = new MeshData();
    // Suelo propio plano salvo que haya desniveles: entonces sigue el desnivel, más fino donde lo hay.
    const lay = (uv: (v: Vec2) => readonly [number, number], lift = 0): void =>
      relief.size
        ? appendGridDraped(mesh, layer.area, ground, lift, uv, refine)
        : env
          ? appendDraped(mesh, layer.area, ground, lift, uv)
          : appendGround(mesh, layer.area, 0, uv);
    if (env) {
      lay(surfaceUv(layer.type), ZONE_LIFT_M);
      const material = lib.surface(layer.type);
      children.push(...meshNodes(`1${key}_${layer.role.toUpperCase()}`, mesh, material, true));
    } else if (useSatellite) {
      const { min, max, image } = options.satellite!;
      lay((v) => [(v.x - min.x) / (max.x - min.x), (max.y - v.y) / (max.y - min.y)]);
      children.push(...meshNodes(`1${key}_BASE`, mesh, lib.diffuse('ATC_SATELLITE', () => image), true));
    } else {
      lay(surfaceUv(layer.type));
      const material = lib.surface(layer.type);
      children.push(...meshNodes(`1${key}_${layer.role.toUpperCase()}`, mesh, material, true));
    }
  }

  if (patchOnly && relief.size) {
    const surface = project.baseSurface;
    const patch = new MeshData();
    if (appendReliefPatch(patch, relief, base, surfaceUv(surface))) {
      const material = lib.surface(surface);
      children.push(...meshNodes(`1${SURFACES[surface].physics.key}_RELIEF`, patch, material, true));
    }
  }

  const hiddenMaterial = lib.diffuse('ATC_WHITE', () => solidTexture([255, 255, 255]));

  // Suciedad del Brush: calca visual por casilla y física invisible por nivel de densidad.
  const dirtTiles = [...rasterizeDirt(scene.dirt).values()];
  for (const material of DIRT_MATERIALS) {
    const physics: [MeshData, MeshData, MeshData] = [new MeshData(), new MeshData(), new MeshData()];
    let decals = 0;
    for (const tile of dirtTiles.filter((t) => t.material === material)) {
      const decal = new MeshData();
      if (!appendDirtDecal(decal, tile, ground)) continue;
      const name = `ATC_DIRT_${material.toUpperCase()}_${tile.ix}_${tile.iy}`;
      const index = lib.decal(name, dirtDecalImage(tile));
      decal.toKn5Meshes(index, { castShadows: false, renderable: true }).forEach((mesh, i) =>
        children.push({ name: `DIRT_${material.toUpperCase()}_${decals}_${i}`, mesh, children: [] }),
      );
      decals++;
      appendDirtPhysics(physics, tile, ground);
    }
    physics.forEach((mesh, level) => children.push(...meshNodes(`1${DIRT_SPECS[material].levels[level].key}`, mesh, hiddenMaterial, true, false)));
  }

  const allCones = [...scene.cones, ...scene.autoCones];
  const coneMaterials = Object.fromEntries(
    CONE_COLORS.map((color) => [color, lib.diffuse(`ATC_CONE_${color.toUpperCase()}`, () => coneTexture(CONE_SPECS[color]), 0.2, CONE_LIGHT)]),
  ) as Record<ConeColor, number>;
  if (project.conesCollidable) {
    // Conos derribables: cada cono es un objeto físico de AC (`AC_POBJECT_…`, como los de las
    // pistas de Kunos), que el coche puede tirar y arrastrar.
    allCones.forEach((cone, i) => children.push(physicsCone(cone, i, ground(cone.position), coneMaterials[cone.color], hiddenMaterial)));
  } else {
    // Conos sin colisión, en mallas por casillas de CONE_TILE_M como trocea Kunos sus pistas: con
    // una sola malla de ~50 m por color, AC dejaba a veces de dibujar la azul (la sombra sí salía).
    for (const color of CONE_COLORS) {
      const tiles = new Map<string, MeshData>();
      for (const cone of allCones.filter((c) => c.color === color)) {
        const key = `${Math.floor(cone.position.x / CONE_TILE_M)}_${Math.floor(cone.position.y / CONE_TILE_M)}`;
        if (!tiles.has(key)) tiles.set(key, new MeshData());
        appendCone(tiles.get(key)!, cone.position, CONE_SPECS[color], ground(cone.position));
      }
      [...tiles.values()].forEach((mesh, i) => children.push(...meshNodes(`CONES_${color.toUpperCase()}_${i}`, mesh, coneMaterials[color], false)));
    }
  }
  if (options.perimeterWalls) {
    const walls = new MeshData();
    appendWall(walls, scene.area, WALL_HEIGHT_M, ground);
    children.push(...meshNodes('1WALL_LIMIT', walls, hiddenMaterial, true, false));
  }

  appendScenery(lib, children, scene, ground, hiddenMaterial);

  if (scene.markings.length) {
    const paint = new MeshData();
    for (const m of scene.markings) {
      for (let i = 0; i + 1 < m.points.length; i++) appendStripe(paint, m.points[i], m.points[i + 1], m.width, env ? 0.012 : 0.004, ground);
    }
    children.push(...meshNodes('LINE_MARKINGS', paint, hiddenMaterial, false));
  }

  if (scene.startFinish) {
    const line = new MeshData();
    appendStripe(line, scene.startFinish.left, scene.startFinish.right, 0.3, env ? 0.012 : 0.004, ground);
    children.push(...meshNodes('LINE_START_FINISH', line, hiddenMaterial, false));
    const grid = gridPoses(scene, scene.startFinish, options.pitCount, project.track.startOffset);
    grid.forEach((pose, i) => children.push(dummy(`AC_START_${i}`, pose, ground), dummy(`AC_PIT_${i}`, pose, ground)));
    const [hotlap] = gridPoses(scene, scene.startFinish, 1, HOTLAP_OFFSET_M);
    children.push(dummy('AC_HOTLAP_START_0', hotlap, ground));
    children.push(...timingDummies(0, scene.startFinish, ground));
    scene.sectors.forEach((sector, i) => children.push(...timingDummies(i + 1, sector.gate, ground)));
  }

  return { textures: lib.textures, materials: lib.materials, root: { name: 'ATC_ROOT', children } };
}

// --------------------------------------------------------------------------- escenario decorativo

/** Lado de las casillas en que se agrupan neumáticos y árboles (m): AC descarta las que no ve. */
const SCENERY_TILE_M = 50;

/** Verdes de la copa por tipo; cada árbol toma uno según su id. */
const FOLIAGE_TINTS: Readonly<Record<TreeKind, ReadonlyArray<readonly [number, number, number]>>> = {
  broadleaf: [[66, 100, 40], [82, 112, 46], [56, 86, 34]],
  conifer: [[38, 70, 42], [48, 80, 46]],
};

/** Mallas agrupadas por clave (material y casilla). */
class Buckets {
  private readonly map = new Map<string, { group: string; mesh: MeshData }>();
  get(group: string, p: Vec2): MeshData {
    const key = `${group}|${Math.floor(p.x / SCENERY_TILE_M)}_${Math.floor(p.y / SCENERY_TILE_M)}`;
    let entry = this.map.get(key);
    if (!entry) this.map.set(key, (entry = { group, mesh: new MeshData() }));
    return entry.mesh;
  }
  entries(): Array<{ group: string; mesh: MeshData; index: number }> {
    const counts = new Map<string, number>();
    return [...this.map.values()].map(({ group, mesh }) => {
      const index = counts.get(group) ?? 0;
      counts.set(group, index + 1);
      return { group, mesh, index };
    });
  }
}

/**
 * Muros de neumáticos y árboles: mallas visibles por casillas y colisionadores invisibles
 * (`1WALL_…`, como el muro del perímetro) en la cara de los muros y en los troncos.
 */
function appendScenery(lib: MaterialLibrary, children: Kn5Node[], scene: Scene, ground: Ground, hiddenMaterial: number): void {
  const visuals = new Buckets();
  const colliders = new MeshData();
  for (const wall of scene.tyreWalls) {
    for (const stack of tyreStacks(wall.points, wall.closed, wall.style)) {
      appendTyreStack(visuals.get(`TYRES_${stack.color.toUpperCase()}`, stack.position), stack.position, wall.layers, ground(stack.position));
    }
    appendTyreWallCollider(colliders, wall.points, wall.closed, tyreWallHeight(wall.layers), ground);
  }
  for (const tree of scene.trees) {
    const tints = FOLIAGE_TINTS[tree.kind];
    const tint = (hashString(tree.id) >>> 8) % tints.length;
    const baseY = ground(tree.position);
    appendTree(visuals.get('TREE_TRUNK', tree.position), visuals.get(`TREE_${tree.kind.toUpperCase()}_${tint}`, tree.position), tree, baseY);
    appendTrunkCollider(colliders, tree, baseY);
  }
  const material = (group: string): number => {
    if (group.startsWith('TYRES_')) {
      const color = group.slice('TYRES_'.length).toLowerCase() as TyreColor;
      return lib.diffuse(`ATC_${group}`, () => rubberTexture(TYRE_COLORS[color].rgb), color === 'black' ? 0.08 : 0.15, OBJECT_LIGHT);
    }
    if (group === 'TREE_TRUNK') return lib.diffuse('ATC_TREE_TRUNK', barkTexture, 0.02, OBJECT_LIGHT);
    const [, kind, tint] = group.split('_');
    const rgb = FOLIAGE_TINTS[kind.toLowerCase() as TreeKind][Number(tint)];
    return lib.diffuse(`ATC_${group}`, () => foliageTexture(rgb, 71 + Number(tint)), 0.02, OBJECT_LIGHT);
  };
  for (const { group, mesh, index } of visuals.entries()) children.push(...meshNodes(`${group}_${index}`, mesh, material(group), false));
  children.push(...meshNodes('1WALL_SCENERY', colliders, hiddenMaterial, true, false));
}
