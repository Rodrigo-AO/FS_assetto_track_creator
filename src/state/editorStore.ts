import { create } from 'zustand';
import type { MatCenterline, MatTrackOptions, MatTrackResult } from '../domain/matTrack/matTrack';
import type { ConeColor, DirtMaterial, ReliefDirection, SurfaceType } from '../domain/project/types';

/** Circuito cargado de un .mat del simulador: datos del archivo, opciones y resultado. */
export interface MatTrackImport {
  readonly fileName: string;
  readonly centerline: MatCenterline;
  readonly options: MatTrackOptions;
  readonly result: MatTrackResult;
}

export type Screen = 'menu' | 'editor';
export type ToolId = 'area' | 'cones' | 'startFinish' | 'sectors' | 'surface' | 'brush' | 'relief' | 'track' | 'trackPresets';
export type MapView = 'satellite' | 'topo';
export type BrushMode = 'paint' | 'erase';
export type AreaMode = 'polygon' | 'rectangle';
export type TrackMode = 'points' | 'bezier' | 'freehand';

export interface Toast {
  readonly id: number;
  readonly text: string;
  readonly kind: 'info' | 'error' | 'success';
}

interface EditorState {
  screen: Screen;
  tool: ToolId | null;
  toolbarCollapsed: boolean;
  areaMode: AreaMode;
  coneColor: ConeColor;
  surfaceBrush: SurfaceType;
  /** Brush de suciedad: material, diámetro (m) y si pinta o borra. */
  brushMaterial: DirtMaterial;
  brushSize: number;
  brushMode: BrushMode;
  /** Desnivelador: sube o baja, y radio (m). */
  reliefDirection: ReliefDirection;
  reliefRadius: number;
  /** Fondo del mapa: satélite (con la capa del circuito si la hay) o vista topográfica a color. */
  mapView: MapView;
  trackMode: TrackMode;
  /** Track preset elegido, giro (grados) y si se está colocando a mano en el mapa. */
  trackPresetId: string;
  trackPresetRotation: number;
  trackPresetPlacing: boolean;
  /** Circuito importado de un .mat (aparece como un Track preset más). */
  matTrack: MatTrackImport | null;
  selectedZoneId: string | null;
  exportOpen: boolean;
  /** Barra espaciadora pulsada: el arrastre mueve el mapa aunque la herramienta lo use. */
  spacePan: boolean;
  /** Se incrementa para pedir al mapa que encuadre el área (p. ej. al elegir un preset). */
  fitRequest: number;
  /** Capa con las superficies del circuito de AC (asfalto, pianos, césped…) sobre el satélite. */
  showCircuitLayer: boolean;
  toast: Toast | null;
  set: (patch: Partial<Omit<EditorState, 'set' | 'notify'>>) => void;
  notify: (text: string, kind?: Toast['kind']) => void;
}

export const useEditorStore = create<EditorState>()((set) => ({
  screen: 'menu',
  tool: null,
  toolbarCollapsed: false,
  areaMode: 'polygon',
  coneColor: 'blue',
  surfaceBrush: 'grass',
  brushMaterial: 'sand',
  brushSize: 2,
  brushMode: 'paint',
  reliefDirection: 'raise',
  reliefRadius: 2,
  mapView: 'satellite',
  trackMode: 'points',
  trackPresetId: 'skidpad',
  trackPresetRotation: 0,
  trackPresetPlacing: true,
  matTrack: null,
  selectedZoneId: null,
  exportOpen: false,
  spacePan: false,
  fitRequest: 0,
  showCircuitLayer: true,
  toast: null,
  set: (patch) => set(patch),
  notify: (text, kind = 'info') => set({ toast: { id: Date.now(), text, kind } }),
}));

/** ¿Se ve la vista topográfica? Solo con el Desnivelador activo, que es donde está su botón. */
export const selectTopo = (s: EditorState): boolean => s.mapView === 'topo' && s.tool === 'relief';
