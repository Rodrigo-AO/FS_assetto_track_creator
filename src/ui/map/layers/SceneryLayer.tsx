import { Fragment } from 'react';
import { Circle, Polyline } from 'react-leaflet';
import { crownRadius, TREE_SPECS } from '../../../domain/scenery/trees';
import { TYRE_OUTER_RADIUS_M, TYRE_PITCH_M, TYRE_WALL_SPECS } from '../../../domain/scenery/tyreWalls';
import { useEditorStore } from '../../../state/editorStore';
import { useScene } from '../../editor/sceneContext';
import { localToL } from '../leafletUtils';
import { useMetersPerPixel } from '../useMetersPerPixel';

const SELECTED = '#0A84FF';

/** Muros de neumáticos con su ancho real (mínimo 3 px); con su herramienta, clic para elegir uno. */
export function TyreWallsLayer() {
  const scene = useScene();
  const metersPerPixel = useMetersPerPixel();
  const editable = useEditorStore((s) => s.tool === 'tyreWalls');
  const selected = useEditorStore((s) => s.selectedTyreWallId);
  const set = useEditorStore((s) => s.set);
  if (!scene) return null;
  const weight = Math.max(3, (2 * TYRE_OUTER_RADIUS_M) / metersPerPixel);
  const dash = Math.max(2, TYRE_PITCH_M / metersPerPixel);
  return (
    <>
      {scene.tyreWalls.map((w) => {
        const line = w.points.map((p) => localToL(scene, p));
        if (w.closed && line.length > 2) line.push(line[0]);
        const isSelected = editable && w.id === selected;
        const outline = isSelected ? SELECTED : w.style === 'black' ? '#FFFFFF' : '#1C1C1E';
        const handlers = editable ? { click: () => set({ selectedTyreWallId: w.id }) } : undefined;
        return (
          // `interactive` solo se aplica al crear la capa: se recrea al abrir o cerrar la herramienta.
          <Fragment key={`${w.id}-${editable}`}>
            <Polyline pane="scenery" positions={line} interactive={false} pathOptions={{ color: outline, weight: weight + (isSelected ? 5 : 2), opacity: 0.9 }} />
            <Polyline
              pane="scenery"
              positions={line}
              interactive={editable}
              bubblingMouseEvents={false}
              eventHandlers={handlers}
              pathOptions={{ color: TYRE_WALL_SPECS[w.style].mapColor, weight, opacity: 1, lineCap: 'butt' }}
            />
            {w.style === 'redWhite' && (
              <Polyline pane="scenery" positions={line} interactive={false} pathOptions={{ color: '#F2F2EC', weight, dashArray: `${dash} ${dash}`, lineCap: 'butt' }} />
            )}
          </Fragment>
        );
      })}
    </>
  );
}

/** Copas de los árboles a su tamaño real. */
export function TreesLayer() {
  const scene = useScene();
  if (!scene) return null;
  return (
    <>
      {scene.trees.map((t) => (
        <Circle
          key={t.id}
          pane="scenery"
          center={localToL(scene, t.position)}
          radius={crownRadius(t.kind, t.height)}
          interactive={false}
          pathOptions={{ color: '#1E3A16', weight: 1, fillColor: TREE_SPECS[t.kind].mapColor, fillOpacity: 0.65 }}
        />
      ))}
    </>
  );
}
