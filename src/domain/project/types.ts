import type { LatLng } from '../geo/projection';

export type SurfaceType = 'asphalt' | 'grass' | 'gravel';
export type ConeColor = 'blue' | 'yellow' | 'orange' | 'orangeBig';

export interface Cone {
  readonly id: string;
  readonly position: LatLng;
  readonly color: ConeColor;
}

/** Línea pintada en el suelo, solo visual (p. ej. los círculos del skidpad). */
export interface Marking {
  readonly id: string;
  readonly points: readonly LatLng[];
  /** Ancho de la línea (m). */
  readonly width: number;
}

/** Material que esparce el Brush sobre el circuito. */
export type DirtMaterial = 'sand' | 'gravel';

/** Pasada del Brush: suciedad difuminada a lo largo de un trazo (ver domain/dirt). */
export interface DirtStroke {
  readonly id: string;
  readonly material: DirtMaterial;
  /** Radio del pincel (m). */
  readonly radius: number;
  readonly points: readonly LatLng[];
}

/** Sentido del Desnivelador: sube o baja el suelo. */
export type ReliefDirection = 'raise' | 'lower';

/** Pasada del Desnivelador (ver domain/relief). */
export interface ReliefStroke {
  readonly id: string;
  readonly direction: ReliefDirection;
  /** Radio del pincel (m). */
  readonly radius: number;
  readonly points: readonly LatLng[];
}

/** Pintura de un muro de neumáticos: todo negro, pilas rojas y blancas alternas o todo blanco. */
export type TyreWallStyle = 'black' | 'redWhite' | 'white';

/** Muro de neumáticos apilados a lo largo de una línea (ver domain/scenery/tyreWalls). */
export interface TyreWall {
  readonly id: string;
  readonly points: readonly LatLng[];
  /** La línea vuelve al primer punto (muro que rodea toda la pista). */
  readonly closed: boolean;
  /** Neumáticos por pila (altura del muro). */
  readonly layers: number;
  readonly style: TyreWallStyle;
  /** Generado con «Rodear la pista»: se sustituye al volver a generarlo. */
  readonly auto?: boolean;
}

export type TreeKind = 'broadleaf' | 'conifer';

/** Árbol decorativo; su forma exacta sale de su id (ver domain/scenery/trees). */
export interface Tree {
  readonly id: string;
  readonly position: LatLng;
  readonly kind: TreeKind;
  /** Altura total (m). */
  readonly height: number;
}

/**
 * Zona de paso: dentro del polígono se quitan las barreras del escenario 3D o del circuito de AC
 * en el que se construye la pista (muros, vallas, neumáticos), para poder pasar por ahí.
 */
export interface Passage {
  readonly id: string;
  readonly polygon: readonly LatLng[];
}

export interface SurfaceZone {
  readonly id: string;
  readonly type: SurfaceType;
  readonly polygon: readonly LatLng[];
}

/** Línea de cronometraje; izquierda y derecha según el sentido de la marcha. */
export interface Gate {
  readonly id: string;
  readonly left: LatLng;
  readonly right: LatLng;
}

/**
 * Punto de paso del trazado. Sin manejadores, la curva se suaviza automáticamente
 * (Catmull-Rom); con manejadores, se comporta como un nodo Bézier de un editor de fotos.
 */
export interface TrackAnchor {
  readonly id: string;
  readonly position: LatLng;
  readonly handleIn: LatLng | null;
  readonly handleOut: LatLng | null;
  /** Semiancho a cada lado del eje, en metros. */
  readonly widthLeft: number;
  readonly widthRight: number;
}

export interface TrackLayout {
  readonly anchors: readonly TrackAnchor[];
  readonly closed: boolean;
  readonly symmetric: boolean;
  readonly autoCones: boolean;
  /** Separación entre conos de un mismo lateral, en metros. */
  readonly coneSpacing: number;
  /**
   * Ancho total (m) elegido en el panel: el del primer punto que se trace. Los siguientes heredan
   * el del punto anterior. Falta en proyectos antiguos (entonces DEFAULT_TRACK_WIDTH).
   */
  readonly width?: number;
  /** Distancia del primer coche de la parrilla a la línea de salida (m); si falta, la de la app. */
  readonly startOffset?: number;
  /**
   * Conos automáticos quitados a mano, por su posición: al generarlos se descarta el más cercano a
   * cada una (ver `withoutRemovedCones`). Falta si no se ha quitado ninguno.
   */
  readonly removedCones?: readonly LatLng[];
}

export interface TrackProject {
  readonly version: 1;
  readonly name: string;
  /** Ubicación con escenario 3D (ver domain/presets); fija el área a su polígono. */
  readonly preset: string | null;
  readonly area: readonly LatLng[] | null;
  readonly baseSurface: SurfaceType;
  readonly zones: readonly SurfaceZone[];
  /** Arena y grava pintadas con el Brush. */
  readonly dirt: readonly DirtStroke[];
  /** Desniveles pintados con el Desnivelador. */
  readonly relief: readonly ReliefStroke[];
  readonly cones: readonly Cone[];
  readonly conesCollidable: boolean;
  readonly track: TrackLayout;
  readonly startFinish: Gate | null;
  readonly sectors: readonly Gate[];
  /** Líneas pintadas (las ponen los Track presets). */
  readonly markings: readonly Marking[];
  /** Muros de neumáticos (decoración con colisión). */
  readonly tyreWalls: readonly TyreWall[];
  /** Árboles (decoración con colisión en el tronco). */
  readonly trees: readonly Tree[];
  /** Zonas de paso: quitan las barreras del escenario o circuito de la ubicación. */
  readonly passages: readonly Passage[];
}

export const DEFAULT_TRACK_WIDTH = 3;
export const DEFAULT_CONE_SPACING = 5;

export function createEmptyProject(): TrackProject {
  return {
    version: 1,
    name: 'Nuevo circuito',
    preset: null,
    area: null,
    baseSurface: 'asphalt',
    zones: [],
    dirt: [],
    relief: [],
    cones: [],
    conesCollidable: false,
    track: { anchors: [], closed: true, symmetric: true, autoCones: true, coneSpacing: DEFAULT_CONE_SPACING, width: DEFAULT_TRACK_WIDTH },
    startFinish: null,
    sectors: [],
    markings: [],
    tyreWalls: [],
    trees: [],
    passages: [],
  };
}
