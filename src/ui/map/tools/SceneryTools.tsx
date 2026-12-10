import { useCallback, useEffect } from 'react';
import { Marker } from 'react-leaflet';
import type { LatLng } from '../../../domain/geo/projection';
import * as actions from '../../../domain/project/actions';
import type { TyreWall } from '../../../domain/project/types';
import { plantingSite, scatterInCircle, TREE_DENSITIES, TREE_SPECS, treesWithin } from '../../../domain/scenery/trees';
import { useEditorStore } from '../../../state/editorStore';
import { useProjectStore } from '../../../state/projectStore';
import { isInsideArea, useScene } from '../../editor/sceneContext';
import { fromL, ICONS, stopContextMenu, toL } from '../leafletUtils';
import { StrokeTool } from './BrushTool';
import { usePolygonDraft } from './usePolygonDraft';

const DRAFT_COLOR = '#FF9F0A';

/** Puntos del muro elegido: arrastrar para moverlos, clic derecho para quitarlos. */
function WallVertices({ wall }: { wall: TyreWall }) {
  const { checkpoint, preview, commit } = useProjectStore();
  return (
    <>
      {wall.points.map((v, i) => (
        <Marker
          key={i}
          position={toL(v)}
          icon={ICONS.vertex}
          draggable
          eventHandlers={{
            dragstart: checkpoint,
            drag: (e) => preview((p) => actions.moveTyreWallVertex(p, wall.id, i, fromL(e.target.getLatLng()))),
            contextmenu: (e) => {
              stopContextMenu(e);
              commit((p) => actions.removeTyreWallVertex(p, wall.id, i));
            },
          }}
        />
      ))}
    </>
  );
}

/** Muros de neumáticos: se dibujan por clics como una línea; clic en uno para elegirlo y editarlo. */
export function TyreWallTool() {
  const scene = useScene()!;
  const { tyreWallLayers, tyreWallStyle, selectedTyreWallId, set, notify } = useEditorStore();
  const commit = useProjectStore((s) => s.commit);
  const selected = useProjectStore((s) => s.project.tyreWalls.find((w) => w.id === selectedTyreWallId) ?? null);

  const finish = useCallback(
    (points: LatLng[]) => {
      const id = actions.newId();
      commit((p) => actions.addTyreWall(p, points, { layers: tyreWallLayers, style: tyreWallStyle }, id));
      set({ selectedTyreWallId: id });
    },
    [commit, set, tyreWallLayers, tyreWallStyle],
  );
  const accept = useCallback(
    (p: LatLng): boolean => {
      if (isInsideArea(scene, p)) return true;
      notify('Los muros van dentro del área', 'error');
      return false;
    },
    [scene, notify],
  );
  const { points, preview } = usePolygonDraft(finish, DRAFT_COLOR, { open: true, accept });

  // Supr o Retroceso (sin muro a medias) quita el muro elegido; Esc lo suelta.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.target instanceof HTMLInputElement || !selectedTyreWallId) return;
      if (e.key === 'Escape') set({ selectedTyreWallId: null });
      else if (e.key === 'Delete' || (e.key === 'Backspace' && points.length === 0)) {
        commit((p) => actions.removeTyreWall(p, selectedTyreWallId));
        set({ selectedTyreWallId: null });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedTyreWallId, points.length, commit, set]);

  return (
    <>
      {preview}
      {selected && <WallVertices wall={selected} />}
    </>
  );
}

/** Árboles: el pincel planta (o tala) a la densidad elegida por donde pasa. */
export function TreeTool() {
  const scene = useScene()!;
  const { treeMode, treeKind, treeHeight, treeDensity, treeBrushSize, treeClearance } = useEditorStore();
  const preview = useProjectStore((s) => s.preview);
  const radius = treeBrushSize / 2;
  const dab = (at: LatLng): void => {
    const center = scene.projection.toLocal(at);
    // Los árboles salen del proyecto más reciente: entre dos renders puede haber varios toques.
    preview((proj) => {
      const trees = proj.trees.map((t) => ({ id: t.id, position: scene.projection.toLocal(t.position) }));
      if (treeMode === 'erase') return actions.removeTrees(proj, treesWithin(trees, center, radius));
      const site = { ...plantingSite(scene, treeClearance), occupied: trees.map((t) => t.position) };
      const options = { kind: treeKind, height: treeHeight, spacing: TREE_DENSITIES[treeDensity].spacing };
      return actions.addTrees(proj, scatterInCircle(site, center, radius, options, Math.random));
    });
  };
  const color = treeMode === 'erase' ? '#FF3B30' : TREE_SPECS[treeKind === 'conifer' ? 'conifer' : 'broadleaf'].mapColor;
  return <StrokeTool radius={radius} color={color} onPaint={() => undefined} onDab={dab} />;
}
