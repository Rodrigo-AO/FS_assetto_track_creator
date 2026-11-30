/**
 * Cámaras TV de la repetición (`data/cameras.ini`, `cameras_1.ini`…), generadas a lo largo del
 * trazado. Cada cámara cubre un tramo de la vuelta (IN_POINT–OUT_POINT, en la posición normalizada
 * de la línea de IA) y sigue al coche desde fuera de la pista, en el exterior de la curva, con un
 * zoom que va de MAX_FOV (coche cerca) a MIN_FOV (lejos). Formato y valores de referencia: los
 * `cameras*.ini` de Kunos (VERSION=3; el kartódromo de Valencia para cámaras cercanas).
 */
import { pointInRing } from '../../domain/geometry/polygon';
import { add, cross, distance, leftNormal, scale, type Vec2 } from '../../domain/geometry/vec2';
import { pointAt, sampleAt, type TrackGeometry } from '../../domain/track/centerline';
import { splineFraction, type AiSpline } from './aiSpline';
import type { Ground, Vec3 } from './meshes';
import { toAc } from './meshes';

export interface CameraSetSpec {
  readonly file: string;
  readonly name: string;
  /** Longitud de vuelta que cubre cada cámara (m), aproximada. */
  readonly spacing: number;
  /** Altura sobre el suelo (m). */
  readonly height: number;
  /** Distancia desde el borde de la pista (m). */
  readonly offset: number;
  readonly minFov: number;
  readonly maxFov: number;
}

/** Dos juegos, como en los circuitos de Kunos: a pie de pista y elevadas. F3 cambia de juego. */
export const CAMERA_SETS: readonly CameraSetSpec[] = [
  { file: 'data/cameras.ini', name: 'TV 1', spacing: 60, height: 4, offset: 8, minFov: 18, maxFov: 55 },
  { file: 'data/cameras_1.ini', name: 'TV 2', spacing: 130, height: 12, offset: 18, minFov: 12, maxFov: 45 },
];

const MIN_CAMERAS = 3;
const MAX_CAMERAS = 30;
/** Giro neto de un tramo por debajo del cual se considera recto (rad). */
const STRAIGHT_TURN_RAD = (15 * Math.PI) / 180;
/** Altura del punto al que mira la cámara (m): el centro de un coche. */
const TARGET_HEIGHT_M = 0.6;
/** Holgura mínima entre la cámara y el borde de cualquier tramo de la pista (m). */
const CLEARANCE_M = 2;

export interface TvCamera {
  readonly position: Vec3;
  readonly forward: Vec3;
  readonly up: Vec3;
  readonly inPoint: number;
  readonly outPoint: number;
}

const norm3 = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const cross3 = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Giro neto (rad, + a izquierdas) entre dos posiciones del eje. */
function netTurn(track: TrackGeometry, from: number, to: number): number {
  let total = 0;
  let prev = pointAt(track, from).tangent;
  for (let s = from + 1; s <= to; s += 1) {
    const t = pointAt(track, s).tangent;
    total += Math.atan2(cross(prev, t), prev.x * t.x + prev.y * t.y);
    prev = t;
  }
  return total;
}

/** ¿Queda el punto fuera de todos los tramos de la pista, con holgura? */
function clearOfTrack(track: TrackGeometry, p: Vec2): boolean {
  return track.samples.every((m) => distance(m.position, p) >= Math.max(m.widthLeft, m.widthRight) + CLEARANCE_M);
}

/**
 * Sitio de la cámara junto a `s`: en el lado preferido, dentro del área y fuera de la pista; se
 * acerca al borde y, si no cabe, prueba el otro lado.
 */
function cameraSpot(track: TrackGeometry, area: readonly Vec2[], s: number, preferLeft: boolean, offset: number): Vec2 {
  const { position, tangent } = pointAt(track, s);
  const m = sampleAt(track, s);
  const left = leftNormal(tangent);
  const candidates: Vec2[] = [];
  for (const side of preferLeft ? [1, -1] : [-1, 1]) {
    const edge = side > 0 ? m.widthLeft : m.widthRight;
    for (const k of [1, 0.75, 0.5, 0.25, 0]) candidates.push(add(position, scale(left, side * (edge + CLEARANCE_M + (offset - CLEARANCE_M) * k))));
  }
  return (
    candidates.find((p) => pointInRing(p, area) && clearOfTrack(track, p)) ??
    candidates.find((p) => clearOfTrack(track, p)) ??
    candidates[0]
  );
}

/** Cámaras de un juego: tramos iguales desde el inicio de la línea de IA, cámara en el centro de cada uno. */
export function tvCameras(track: TrackGeometry, spline: AiSpline, area: readonly Vec2[], ground: Ground, spec: CameraSetSpec): TvCamera[] {
  const count = Math.min(MAX_CAMERAS, Math.max(MIN_CAMERAS, Math.round(track.length / spec.spacing)));
  const span = track.length / count;
  const origin = spline.closed ? spline.start : 0;
  return Array.from({ length: count }, (_, i) => {
    const from = origin + i * span;
    const mid = from + span / 2;
    const turn = netTurn(track, from, from + span);
    // Fuera de la curva (gira a la izquierda → cámara a la derecha); en recta, alternando.
    const preferLeft = Math.abs(turn) < STRAIGHT_TURN_RAD ? i % 2 === 0 : turn < 0;
    const spot = cameraSpot(track, area, mid, preferLeft, spec.offset);
    const target = pointAt(track, mid).position;
    const position = toAc(spot, ground(spot) + spec.height);
    const aim = toAc(target, ground(target) + TARGET_HEIGHT_M);
    const forward = norm3([aim[0] - position[0], aim[1] - position[1], aim[2] - position[2]]);
    const right = norm3(cross3(forward, [0, 1, 0]));
    const up = cross3(right, forward);
    const last = i === count - 1;
    return {
      position,
      forward,
      up,
      inPoint: i === 0 ? 0 : splineFraction(spline, from),
      // El último tramo llega a 1: en un trazado abierto cubre también el cierre de la línea.
      outPoint: last ? 1 : splineFraction(spline, from + span),
    };
  });
}

const fmt = (v: number): string => String(Math.round(v * 1e5) / 1e5 + 0);
const vec3 = (v: Vec3): string => v.map(fmt).join(' ,');

/** Contenido de un `cameras*.ini`. */
export function camerasIni(spec: CameraSetSpec, cameras: readonly TvCamera[]): string {
  const header = ['[HEADER]', 'VERSION=3', `CAMERA_COUNT=${cameras.length}`, `SET_NAME=${spec.name}`];
  const blocks = cameras.map((c, i) => [
    `[CAMERA_${i}]`, `NAME=${i + 1}`, `POSITION=${vec3(c.position)}`, `FORWARD=${vec3(c.forward)}`, `UP=${vec3(c.up)}`,
    `MIN_FOV=${spec.minFov}`, `MAX_FOV=${spec.maxFov}`, `IN_POINT=${fmt(c.inPoint)}`, `OUT_POINT=${fmt(c.outPoint)}`,
    'SHADOW_SPLIT0=5', 'SHADOW_SPLIT1=30', 'SHADOW_SPLIT2=200', 'NEAR_PLANE=0.3', 'FAR_PLANE=5000',
    'MIN_EXPOSURE=0', 'MAX_EXPOSURE=10000', 'DOF_FACTOR=10', 'DOF_RANGE=10000', 'DOF_FOCUS=0', 'DOF_MANUAL=0',
    'SPLINE=', 'SPLINE_ROTATION=0', 'FOV_GAMMA=0.5', 'SPLINE_ANIMATION_LENGTH=15', 'IS_FIXED=0',
  ]);
  return [header, ...blocks].map((b) => b.join('\r\n')).join('\r\n\r\n') + '\r\n';
}

/** Todos los juegos de cámaras TV: ruta → contenido. */
export function cameraFiles(track: TrackGeometry, spline: AiSpline, area: readonly Vec2[], ground: Ground): Record<string, string> {
  return Object.fromEntries(CAMERA_SETS.map((spec) => [spec.file, camerasIni(spec, tvCameras(track, spline, area, ground, spec))]));
}
