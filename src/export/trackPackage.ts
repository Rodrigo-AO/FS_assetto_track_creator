import { zipSync } from 'fflate';
import { pointInRing } from '../domain/geometry/polygon';
import { nearestOnPolyline } from '../domain/geometry/polyline';
import { buildScene, type Scene } from '../domain/project/scene';
import { mergeSurfacesIni, type CircuitEnvironment } from '../domain/presets/circuit';
import { circuitPresetById } from '../domain/presets/presets';
import { rasterizeRelief } from '../domain/relief/relief';
import { sceneryOnTrack, TREE_WARNING_COUNT } from '../domain/scenery/trees';
import { groundFromTerrain, heightAt, type TerrainGrid } from '../domain/presets/terrain';
import { gateTrackPosition, type LocalGate } from '../domain/track/gates';
import type { TrackProject } from '../domain/project/types';
import { encodePng } from './binary/png';
import { AI_SPLINE_FILE, buildAiSpline, encodeAiSpline } from './ac/aiSpline';
import { cameraFiles } from './ac/cameras';
import { conePenaltyFiles } from './ac/conePenalties';
import { writeKn5 } from './ac/kn5';
import { barrierTest, cutKn5 } from './ac/kn5Cut';
import { readKn5 } from './ac/kn5Reader';
import { deformSceneGround, SCENE_GROUND_PREFIXES } from './ac/sceneGround';
import type { Ground } from './ac/meshes';
import { mapAssets, surfacesIni, uiTrackJson, withConePhysics } from './ac/trackFiles';
import { buildTrackModel, PHYSICS_CONE_PREFIX, sceneGround, type SatelliteTexture, type SceneOptions } from './ac/trackScene';
import { PROJECT_FILE, projectFileJson } from './projectFile';

export { PROJECT_FILE };

export const PIT_COUNT = 4;

/** Escenario 3D de un preset, ya descargado (public/presets/<id>/). */
export interface PresetEnvironment {
  readonly id: string;
  readonly kn5: Uint8Array;
  readonly terrain: TerrainGrid;
  readonly attribution: readonly string[];
}

export interface ExportOptions {
  readonly trackId: string;
  readonly perimeterWalls: boolean;
  readonly satellite: SatelliteTexture | null;
  readonly preset?: PresetEnvironment | null;
  /** Circuito de AC instalado sobre el que se dibuja (preset de tipo circuito). */
  readonly circuit?: CircuitEnvironment | null;
}

export const presetKn5Name = (presetId: string): string => `preset_${presetId}.kn5`;

export interface ModelEntry {
  readonly file: string;
  readonly position?: string;
  readonly rotation?: string;
}

/**
 * Con escenario 3D, AC carga varios modelos: el entorno (kn5 del preset o los del circuito
 * instalado, con rutas `../<circuito>/…`) y la capa de la pista.
 */
export function modelsIni(models: ReadonlyArray<string | ModelEntry>): string {
  return (
    models
      .map((m) => (typeof m === 'string' ? { file: m } : m))
      .map((m, i) => [`[MODEL_${i}]`, `FILE=${m.file}`, `POSITION=${m.position ?? '0,0,0'}`, `ROTATION=${m.rotation ?? '0,0,0'}`].join('\r\n'))
      .join('\r\n\r\n') + '\r\n'
  );
}

export type TrackFiles = Record<string, Uint8Array>;

const text = (s: string): Uint8Array => new TextEncoder().encode(s);

/** Identificador de carpeta válido para AC a partir del nombre visible. */
export function trackIdFromName(name: string): string {
  const slug = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return `atc_${slug || 'circuito'}`;
}

/** Problemas que impiden exportar una pista jugable. */
export function validateForExport(project: TrackProject, scene: Scene | null): string[] {
  const errors: string[] = [];
  if (!scene) return ['Delimita primero el área de trabajo.'];
  if (!project.name.trim()) errors.push('Ponle un nombre al circuito.');
  if (!project.startFinish) errors.push('Coloca la línea de salida/meta: AC necesita saber dónde situar los coches y cronometrar.');
  return errors;
}

/** Distancia máxima entre una línea de cronometraje y el eje para considerar que lo cruza (m). */
const GATE_ON_TRACK_M = 1;

/** Avisos que no bloquean la exportación. */
export function exportWarnings(project: TrackProject, scene: Scene): string[] {
  const warnings: string[] = [];
  const { track } = scene;
  if (!track) warnings.push('No hay trazado: se exportará solo el suelo, los conos y las líneas.');
  if (track && !track.closed) warnings.push('El trazado está abierto: AC lo cronometrará como un circuito de vueltas.');
  if (track && track.samples.some((m) => !pointInRing(m.position, scene.area))) {
    warnings.push('Parte del trazado sale del área: esa parte no tendrá asfalto.');
  }
  const offTrack = (g: LocalGate): boolean =>
    !!track && track.samples.every((m) => (nearestOnPolyline([g.left, g.right], m.position, false)?.distance ?? 0) > GATE_ON_TRACK_M);
  if (scene.startFinish && offTrack(scene.startFinish)) warnings.push('La salida/meta no está sobre el trazado actual: vuelve a colocarla.');
  if (scene.sectors.some((s) => offTrack(s.gate))) warnings.push('Algún sector no está sobre el trazado actual.');
  if (project.sectors.length === 0) warnings.push('Sin sectores: AC mostrará solo el tiempo por vuelta.');
  const onTrack = sceneryOnTrack(scene);
  if (onTrack.walls) warnings.push(`${onTrack.walls === 1 ? 'Un muro de neumáticos pisa' : `${onTrack.walls} muros de neumáticos pisan`} la pista: el coche chocará con ellos.`);
  if (onTrack.trees) warnings.push(`${onTrack.trees === 1 ? 'Un árbol ha quedado' : `${onTrack.trees} árboles han quedado`} sobre la pista (¿has movido el trazado?): tálalos con la herramienta Árboles.`);
  if (project.trees.length > TREE_WARNING_COUNT) {
    warnings.push(`Hay ${project.trees.length} árboles: con tantos, AC puede ir lento en equipos modestos.`);
  }
  if (circuitPresetById(project.preset) && project.relief.some((r) => r.direction === 'lower')) {
    warnings.push('Sobre un circuito de AC el Desnivelador solo puede subir el suelo: lo que baje del suelo original se ignora.');
  }
  return warnings;
}

/** Con conos derribables, `surfaces.ini` les da su masa real (activa la física extendida de CSP). */
const withConesIfCollidable = (project: TrackProject, ini: string): string =>
  project.conesCollidable ? withConePhysics(ini, PHYSICS_CONE_PREFIX) : ini;

/**
 * kn5 del escenario con el Desnivelador aplicado a su suelo y sin las barreras de las zonas de paso
 * (el original si no hay ni lo uno ni lo otro). El kn5 del escenario está en el plano local.
 */
export function presetKn5(preset: Pick<PresetEnvironment, 'kn5' | 'terrain'>, scene: Scene): Uint8Array {
  const kn5 = scene.relief.length ? writeKn5(deformSceneGround(readKn5(preset.kn5), rasterizeRelief(scene.relief))) : preset.kn5;
  if (!scene.passages.length) return kn5;
  const keys = SCENE_GROUND_PREFIXES.map((k) => k.replace(/^\d+/, ''));
  const isBarrier = barrierTest(keys, (x, y) => heightAt(preset.terrain, { x, y }));
  return cutKn5(kn5, scene.passages.map((z) => z.polygon), isBarrier)?.data ?? kn5;
}

/** models.ini de la pista sobre un circuito: los kn5 recortados por zonas de paso van en su carpeta. */
function circuitModels(circuit: CircuitEnvironment, trackKn5: string): ModelEntry[] {
  const cut = new Map((circuit.passageCuts ?? []).map((c) => [c.file, c.replacement]));
  return [{ file: trackKn5 }, ...circuit.models.map((m) => ({ ...m, file: cut.get(m.file) ?? `../${circuit.acTrack}/${m.file}` }))];
}

/**
 * Línea de IA y cámaras TV, generadas desde el eje (sin trazado no hay ninguna de las dos). En un
 * circuito cerrado la línea empieza en la salida/meta: la posición normalizada 0 de AC (y con ella
 * el delta frente a la mejor vuelta) coincide así con el inicio de la vuelta cronometrada.
 */
function trackLineFiles(scene: Scene, ground: Ground): TrackFiles {
  const { track } = scene;
  if (!track) return {};
  const start = track.closed && scene.startFinish ? gateTrackPosition(track, scene.startFinish) : 0;
  const spline = buildAiSpline(track, start, ground);
  const cameras = Object.entries(cameraFiles(track, spline, scene.area, ground)).map(([path, body]) => [path, text(body)]);
  return { [AI_SPLINE_FILE]: encodeAiSpline(spline), ...Object.fromEntries(cameras) };
}

/** Todos los archivos de la carpeta `content/tracks/<id>` (rutas relativas a esa carpeta). */
export function buildTrackFiles(project: TrackProject, options: ExportOptions): TrackFiles {
  const scene = buildScene(project);
  const errors = validateForExport(project, scene);
  if (errors.length || !scene) throw new Error(errors.join(' '));

  const preset = options.preset ?? null;
  const circuit = options.circuit ?? null;
  const terrain = circuit?.terrain ?? preset?.terrain ?? null;
  // El suelo de un escenario es nuestro y se deforma; el de un circuito de AC, no.
  const environment: SceneOptions['environment'] = terrain
    ? { ground: groundFromTerrain(terrain), zones: circuit === null, deformsGround: circuit === null }
    : null;
  const model = buildTrackModel(project, scene, {
    pitCount: PIT_COUNT,
    perimeterWalls: options.perimeterWalls,
    satellite: terrain ? null : options.satellite,
    environment,
  });
  const maps = mapAssets(scene);
  const widths = scene.track?.samples.map((m) => m.widthLeft + m.widthRight) ?? [0];
  const trackKn5 = `${options.trackId}.kn5`;
  // Sobre un circuito, la capa de la app va primero y sus dummies de salida son los únicos
  // (los kn5 del circuito que traen los suyos no se cargan).
  const environmentFiles: TrackFiles = circuit
    ? { 'models.ini': text(modelsIni(circuitModels(circuit, trackKn5))) }
    : preset
      ? { [presetKn5Name(preset.id)]: presetKn5(preset, scene), 'models.ini': text(modelsIni([presetKn5Name(preset.id), trackKn5])) }
      : {};
  return {
    ...environmentFiles,
    [trackKn5]: writeKn5(model),
    'data/surfaces.ini': text(withConesIfCollidable(project, circuit ? mergeSurfacesIni(circuit.surfacesIni, surfacesIni()) : surfacesIni())),
    'data/map.ini': text(maps.mapIni),
    'map.png': encodePng(maps.mapPng),
    'ui/ui_track.json': text(
      uiTrackJson({
        name: project.name,
        lat: scene.projection.origin.lat,
        lng: scene.projection.origin.lng,
        lengthM: scene.track?.length ?? 0,
        widthM: Math.round(Math.max(...widths) * 10) / 10,
        pitboxes: PIT_COUNT,
        credits: circuit ? [circuit.requirement] : (preset?.attribution ?? []),
      }),
    ),
    'ui/outline.png': encodePng(maps.outline),
    'ui/preview.png': encodePng(maps.preview),
    // Identifica la pista como creada por esta app y permite reabrirla con «Editar circuito».
    [PROJECT_FILE]: text(projectFileJson(project, options.trackId)),
    ...trackLineFiles(scene, sceneGround(scene, environment)),
    // Conos sin colisión: +2 s por cono tocado (script de CSP). Los derribables no lo llevan.
    ...Object.fromEntries(
      Object.entries(project.conesCollidable ? {} : conePenaltyFiles([...scene.cones, ...scene.autoCones])).map(([path, body]) => [path, text(body)]),
    ),
  };
}

/** ZIP con las rutas bajo `prefix/` (vacío para instalar directamente en la carpeta de la pista). */
export function zipTrackFiles(files: TrackFiles, prefix = ''): Uint8Array {
  const entries = Object.fromEntries(Object.entries(files).map(([path, data]) => [prefix ? `${prefix}/${path}` : path, data]));
  return zipSync(entries, { level: 6 });
}
