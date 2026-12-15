/**
 * Circuito desde un .mat del simulador de tiempo por vuelta: carga el archivo, lo convierte
 * (domain/matTrack) y lo ofrece como un Track preset más, que se coloca y gira en el mapa.
 */
import { useMemo } from 'react';
import { MatFileError } from '../../domain/matTrack/matFile';
import { centerlineFromMat, DEFAULT_MAT_OPTIONS, trackFromCenterline, type MatTrackOptions } from '../../domain/matTrack/matTrack';
import { TRACK_PRESETS, trackPresetById, type TrackPreset } from '../../domain/trackPresets/trackPresets';
import { useEditorStore, type MatTrackImport } from '../../state/editorStore';

/** Id del Track preset del .mat cargado. */
export const MAT_TRACK_ID = 'mat-file';

const baseName = (fileName: string): string => fileName.replace(/\.mat$/i, '');

/** Track preset del .mat cargado (null si no hay o no se pudo convertir). */
export function matTrackPreset(mat: MatTrackImport | null): TrackPreset | null {
  if (!mat || !mat.result.ok) return null;
  return {
    id: MAT_TRACK_ID,
    name: baseName(mat.fileName),
    description: `Circuito del simulador (${mat.fileName}).`,
    layout: mat.result.layout,
    home: null,
  };
}

/** Track preset elegido en el panel: uno de la app o el del .mat. */
export function useSelectedTrackPreset(): TrackPreset {
  const id = useEditorStore((s) => s.trackPresetId);
  const mat = useEditorStore((s) => s.matTrack);
  // Memorizado: el mismo objeto mientras no cambie el .mat (las capas recalculan su contorno con él).
  return useMemo(() => (id === MAT_TRACK_ID ? matTrackPreset(mat) : trackPresetById(id)) ?? TRACK_PRESETS[0], [id, mat]);
}

/** Lee y convierte el .mat elegido; lo deja seleccionado para colocarlo. */
export async function loadMatTrack(file: File): Promise<void> {
  const { set, notify, matTrack } = useEditorStore.getState();
  let centerline;
  try {
    centerline = centerlineFromMat(new Uint8Array(await file.arrayBuffer()));
  } catch (e) {
    notify(`${file.name}: ${e instanceof MatFileError ? e.message : 'no se pudo leer el archivo.'}`, 'error');
    return;
  }
  // Se conservan las opciones elegidas para el .mat anterior.
  const options = matTrack?.options ?? DEFAULT_MAT_OPTIONS;
  const result = trackFromCenterline(centerline, options);
  set({ matTrack: { fileName: file.name, centerline, options, result } });
  if (!result.ok) {
    notify(`${file.name}: ${result.error}`, 'error');
    return;
  }
  set({ trackPresetId: MAT_TRACK_ID, trackPresetPlacing: true, trackPresetRotation: 0 });
  notify(`«${baseName(file.name)}» leído: haz clic en el mapa para colocarlo`, 'success');
}

/** Cambia una opción y vuelve a convertir el circuito. */
export function updateMatOptions(patch: Partial<MatTrackOptions>): void {
  const { matTrack, set } = useEditorStore.getState();
  if (!matTrack) return;
  const options = { ...matTrack.options, ...patch };
  set({ matTrack: { ...matTrack, options, result: trackFromCenterline(matTrack.centerline, options) } });
}
