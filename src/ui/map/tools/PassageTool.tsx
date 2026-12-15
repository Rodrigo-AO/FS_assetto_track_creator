import { useCallback } from 'react';
import { Polygon } from 'react-leaflet';
import type { LatLng } from '../../../domain/geo/projection';
import { addPassage, removePassage } from '../../../domain/project/actions';
import { useEditorStore } from '../../../state/editorStore';
import { useProjectStore } from '../../../state/projectStore';
import { toL } from '../leafletUtils';
import { usePolygonDraft } from './usePolygonDraft';

export const PASSAGE_COLOR = '#FF4FA3';

/**
 * Zonas de paso en el mapa (rayadas en magenta). Con la herramienta activa y sin un polígono a
 * medias, clic derecho en una zona la quita.
 */
export function PassagesLayer({ editable = false }: { editable?: boolean }) {
  const passages = useProjectStore((s) => s.project.passages);
  const commit = useProjectStore((s) => s.commit);
  return (
    <>
      {passages.map((z) => (
        <Polygon
          // `interactive` solo se aplica al crear la capa: se recrea al cambiar
          key={`${z.id}-${editable}`}
          pane="scenery"
          positions={z.polygon.map(toL)}
          interactive={editable}
          bubblingMouseEvents={false}
          eventHandlers={editable ? { contextmenu: () => commit((p) => removePassage(p, z.id)) } : undefined}
          pathOptions={{ color: PASSAGE_COLOR, weight: 2, dashArray: '6 4', fillColor: PASSAGE_COLOR, fillOpacity: editable ? 0.25 : 0.12 }}
        />
      ))}
    </>
  );
}

export function PassageTool() {
  const commit = useProjectStore((s) => s.commit);
  const notify = useEditorStore((s) => s.notify);
  const onFinish = useCallback(
    (points: LatLng[]) => {
      commit((p) => addPassage(p, points));
      notify('Zona de paso añadida: sus barreras se quitarán al exportar', 'success');
    },
    [commit, notify],
  );
  const { points, preview } = usePolygonDraft(onFinish, PASSAGE_COLOR);
  return (
    <>
      <PassagesLayer editable={points.length === 0} />
      {preview}
    </>
  );
}
