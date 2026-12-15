import { GeoreferencedProjection, LocalProjection, type Projection } from '../geo/projection';
import { circuitPresetById } from '../presets/presets';
import type { Vec2 } from '../geometry/vec2';
import { generateEdgeCones, withoutRemovedCones, type PlacedCone } from '../track/autoCones';
import { buildTrackGeometry, type LocalAnchor, type TrackGeometry } from '../track/centerline';
import { alignGateToTrack, orderSectors, type LocalGate } from '../track/gates';
import type { Gate, TrackAnchor, TrackProject, TreeKind, TyreWallStyle } from './types';
import type { LocalDirtStroke } from '../dirt/dirt';
import type { LocalReliefStroke } from '../relief/relief';

/** Muro de neumáticos en el plano local. */
export interface LocalTyreWall {
  readonly id: string;
  readonly points: readonly Vec2[];
  readonly closed: boolean;
  readonly layers: number;
  readonly style: TyreWallStyle;
}

/** Árbol en el plano local. */
export interface LocalTree {
  readonly id: string;
  readonly position: Vec2;
  readonly kind: TreeKind;
  readonly height: number;
}

export interface SceneSector {
  readonly id: string;
  readonly gate: LocalGate;
}

/**
 * Vista geométrica del proyecto en metros locales. Es la fuente única que usan tanto el
 * mapa (para dibujar) como el exportador, de modo que lo que se ve es lo que se exporta.
 */
export interface Scene {
  readonly projection: Projection;
  readonly area: readonly Vec2[];
  readonly track: TrackGeometry | null;
  readonly cones: readonly PlacedCone[];
  /** Trazos del Brush en el plano local. */
  readonly dirt: readonly LocalDirtStroke[];
  /** Trazos del Desnivelador en el plano local. */
  readonly relief: readonly LocalReliefStroke[];
  readonly autoCones: readonly PlacedCone[];
  /** Líneas orientadas en el sentido de la pista (si existe). */
  readonly startFinish: LocalGate | null;
  /** Líneas pintadas en el plano local. */
  readonly markings: ReadonlyArray<{ readonly points: readonly Vec2[]; readonly width: number }>;
  /** Sectores ordenados por su posición en pista desde la salida/meta. */
  readonly sectors: readonly SceneSector[];
  readonly tyreWalls: readonly LocalTyreWall[];
  readonly trees: readonly LocalTree[];
  /** Zonas de paso en el plano local (en un circuito de AC, su plano: x = X, y = −Z). */
  readonly passages: ReadonlyArray<{ readonly id: string; readonly polygon: readonly Vec2[] }>;
}

export function toLocalGate(projection: Projection, g: Gate): LocalGate {
  return { left: projection.toLocal(g.left), right: projection.toLocal(g.right) };
}

export function toLocalAnchor(projection: Projection, a: TrackAnchor): LocalAnchor {
  return {
    position: projection.toLocal(a.position),
    handleIn: a.handleIn && projection.toLocal(a.handleIn),
    handleOut: a.handleOut && projection.toLocal(a.handleOut),
    widthLeft: a.widthLeft,
    widthRight: a.widthRight,
  };
}

/**
 * Plano local del proyecto. Sobre un circuito de AC es el del propio circuito (georreferenciado);
 * si no, el plano tangente centrado en el área.
 */
export function projectionFor(project: Pick<TrackProject, 'area' | 'preset'>): Projection {
  const circuit = circuitPresetById(project.preset);
  if (circuit) return new GeoreferencedProjection(circuit.georef);
  return LocalProjection.centeredOn(project.area ?? []);
}

export function buildScene(project: TrackProject): Scene | null {
  if (!project.area || project.area.length < 3) return null;
  const projection = projectionFor(project);
  const track = buildTrackGeometry(
    project.track.anchors.map((a) => toLocalAnchor(projection, a)),
    project.track.closed,
  );
  const localGate = (g: Gate): LocalGate => alignGateToTrack(track, toLocalGate(projection, g));
  const startFinish = project.startFinish && localGate(project.startFinish);
  const sectors = project.sectors.map((g) => ({ id: g.id, gate: localGate(g) }));
  const removed = (project.track.removedCones ?? []).map((p) => projection.toLocal(p));
  const autoCones = track && project.track.autoCones ? withoutRemovedCones(generateEdgeCones(track, project.track.coneSpacing, startFinish), removed) : [];
  return {
    projection,
    area: project.area.map((p) => projection.toLocal(p)),
    track,
    cones: project.cones.map((c) => ({ position: projection.toLocal(c.position), color: c.color })),
    relief: (project.relief ?? []).map((r) => ({ direction: r.direction, radius: r.radius, points: r.points.map((p) => projection.toLocal(p)) })),
    dirt: (project.dirt ?? []).map((d) => ({ material: d.material, radius: d.radius, points: d.points.map((p) => projection.toLocal(p)) })),
    markings: (project.markings ?? []).map((m) => ({ points: m.points.map((p) => projection.toLocal(p)), width: m.width })),
    autoCones,
    startFinish,
    sectors: orderSectors(track, startFinish, sectors, (s) => s.gate),
    tyreWalls: (project.tyreWalls ?? []).map((w) => ({ ...w, points: w.points.map((p) => projection.toLocal(p)) })),
    trees: (project.trees ?? []).map((t) => ({ ...t, position: projection.toLocal(t.position) })),
    passages: (project.passages ?? []).map((z) => ({ id: z.id, polygon: z.polygon.map((p) => projection.toLocal(p)) })),
  };
}
