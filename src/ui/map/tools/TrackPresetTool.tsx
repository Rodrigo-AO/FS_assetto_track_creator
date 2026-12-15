import { useMemo, useState } from 'react';
import { CircleMarker, Polyline, useMapEvents } from 'react-leaflet';
import { CONE_SPECS } from '../../../domain/cones/coneSpecs';
import type { LatLng } from '../../../domain/geo/projection';
import { areaAround } from '../../../domain/matTrack/matTrack';
import { presetById } from '../../../domain/presets/presets';
import { applyTrackPreset, placer, presetFits, presetOutline } from '../../../domain/trackPresets/trackPresets';
import { useEditorStore } from '../../../state/editorStore';
import { useProjectStore } from '../../../state/projectStore';
import { MAT_TRACK_ID, useSelectedTrackPreset } from '../../editor/matTrackService';
import { useScene } from '../../editor/sceneContext';
import { fromL, startsOnMarker, toL } from '../leafletUtils';

const MAX_GHOST_CONES = 200;

/**
 * Fantasma del Track preset elegido bajo el cursor; un clic lo coloca (rojo si no cabe en el área).
 * El circuito de un .mat crea el área a su alrededor si no la hay, o la amplía si no cabe (ámbar).
 */
export function TrackPresetTool() {
  const scene = useScene();
  const { trackPresetRotation, trackPresetPlacing, spacePan, fitRequest, set, notify } = useEditorStore();
  const area = useProjectStore((s) => s.project.area);
  const sitePreset = useProjectStore((s) => s.project.preset);
  const commit = useProjectStore((s) => s.commit);
  const [cursor, setCursor] = useState<LatLng | null>(null);
  const preset = useSelectedTrackPreset();
  const outline = useMemo(() => presetOutline(preset.layout), [preset]);
  const isMat = preset.id === MAT_TRACK_ID;
  // El área de un escenario 3D es fija; la del mapa libre o de un circuito de AC, no.
  const areaEditable = presetById(sitePreset)?.kind !== 'scene';
  const active = trackPresetPlacing && (scene !== null || (isMat && area === null));

  useMapEvents({
    mousemove: (e) => active && setCursor(fromL(e.latlng)),
    mouseout: () => setCursor(null),
    click: (e) => {
      if (!active || spacePan || startsOnMarker(e)) return;
      const placement = { center: fromL(e.latlng), rotationDeg: trackPresetRotation };
      let newArea: LatLng[] | null = null;
      if (!area) {
        newArea = areaAround(preset.layout, placement);
      } else if (!presetFits(preset.layout, placement, area)) {
        if (!isMat || !areaEditable) return notify(`«${preset.name}» no cabe ahí: muévelo o gíralo para que quede dentro del área`, 'error');
        if (!window.confirm(`«${preset.name}» no cabe en el área actual. ¿Sustituir el área por un rectángulo alrededor del circuito? (puedes deshacerlo)`)) return;
        newArea = areaAround(preset.layout, placement);
      }
      const { track, cones } = useProjectStore.getState().project;
      if (!newArea && (track.anchors.length || cones.length) && !window.confirm(`Se sustituirán el trazado, los conos y las líneas actuales por «${preset.name}» (puedes deshacerlo). ¿Continuar?`)) return;
      commit((p) => applyTrackPreset(newArea ? { ...p, area: newArea } : p, preset, placement));
      set({ trackPresetPlacing: false, ...(newArea ? { fitRequest: fitRequest + 1 } : {}) });
      notify(`«${preset.name}» colocado${newArea ? ', con el área a su alrededor' : ''}`, 'success');
    },
  });

  if (!active || !cursor) return null;
  const placement = { center: cursor, rotationDeg: trackPresetRotation };
  const at = placer(placement);
  const fits = !area || presetFits(preset.layout, placement, area);
  const color = fits ? '#4BB8E8' : isMat && areaEditable ? '#FF9F0A' : '#FF3B30';
  return (
    <>
      {[outline.left, outline.right].map((edge, i) => (
        <Polyline key={i} pane="drafts" positions={edge.map((p) => toL(at(p)))} interactive={false} pathOptions={{ color, weight: 1.5, dashArray: '4 4' }} />
      ))}
      {/* Con muchos conos (circuitos largos de un .mat) el fantasma solo lleva los bordes, para que siga al ratón con fluidez. */}
      {preset.layout.cones.length <= MAX_GHOST_CONES && preset.layout.cones.map((c, i) => (
        <CircleMarker key={i} pane="drafts" center={toL(at(c.p))} radius={2} interactive={false} pathOptions={{ stroke: false, fillColor: CONE_SPECS[c.color].mapColor, fillOpacity: 1 }} />
      ))}
    </>
  );
}
