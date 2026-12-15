import * as actions from '../../domain/project/actions';
import type { TyreWallStyle } from '../../domain/project/types';
import {
  plantingSite,
  scatterBelt,
  TREE_DENSITIES,
  TREE_HEIGHT_MAX_M,
  TREE_HEIGHT_MIN_M,
  TREE_KINDS,
  TREE_SPECS,
  TREE_WARNING_COUNT,
  type TreeChoice,
  type TreeDensity,
} from '../../domain/scenery/trees';
import {
  trackSideWalls,
  tyreStacks,
  tyreWallHeight,
  TYRE_WALL_MAX_LAYERS,
  TYRE_WALL_MIN_LAYERS,
  TYRE_WALL_SPECS,
  TYRE_WALL_STYLES,
  wallLength,
} from '../../domain/scenery/tyreWalls';
import { useEditorStore } from '../../state/editorStore';
import { useProjectStore } from '../../state/projectStore';
import { TrashIcon } from '../icons';
import { Field, NumberInput } from './fields';
import { useScene } from './sceneContext';

const fmt = (v: number, digits = 0): string => v.toLocaleString('es-ES', { maximumFractionDigits: digits });

const LAYER_OPTIONS = Array.from({ length: TYRE_WALL_MAX_LAYERS - TYRE_WALL_MIN_LAYERS + 1 }, (_, i) => TYRE_WALL_MIN_LAYERS + i);

function LayersPicker({ value, onPick }: { value: number; onPick: (v: number) => void }) {
  return (
    <div className="segmented">
      {LAYER_OPTIONS.map((n) => (
        <button key={n} aria-pressed={value === n} onClick={() => onPick(n)}>
          {n}
        </button>
      ))}
    </div>
  );
}

function StylePicker({ value, onPick }: { value: TyreWallStyle; onPick: (v: TyreWallStyle) => void }) {
  return (
    <div className="segmented">
      {TYRE_WALL_STYLES.map((s) => (
        <button key={s} aria-pressed={value === s} onClick={() => onPick(s)}>
          <span className={`swatch ${s === 'redWhite' ? 'swatch-red-white' : ''}`} style={{ background: TYRE_WALL_SPECS[s].mapColor }} />
          {TYRE_WALL_SPECS[s].label}
        </button>
      ))}
    </div>
  );
}

export function TyreWallsPanel() {
  const scene = useScene();
  const { tyreWallLayers, tyreWallStyle, tyreWallOffset, selectedTyreWallId, set, notify } = useEditorStore();
  const walls = useProjectStore((s) => s.project.tyreWalls);
  const commit = useProjectStore((s) => s.commit);
  const selected = walls.find((w) => w.id === selectedTyreWallId) ?? null;
  const local = scene?.tyreWalls ?? [];
  const selectedLocal = local.find((w) => w.id === selectedTyreWallId);
  const totalLength = local.reduce((sum, w) => sum + wallLength(w.points, w.closed), 0);
  const totalTyres = local.reduce((sum, w) => sum + tyreStacks(w.points, w.closed, w.style).length * w.layers, 0);
  const autoCount = walls.filter((w) => w.auto).length;

  const surround = (): void => {
    if (!scene?.track) return;
    const fresh = trackSideWalls(scene.track, scene.area, tyreWallOffset);
    if (!fresh.length) {
      notify('No cabe ningún muro a esa distancia de la pista dentro del área', 'error');
      return;
    }
    commit((p) => actions.replaceAutoTyreWalls(p, fresh, { layers: tyreWallLayers, style: tyreWallStyle }));
    set({ selectedTyreWallId: null });
    const metres = fresh.reduce((sum, w) => sum + wallLength(w.points, w.closed), 0);
    notify(`${fresh.length} muros alrededor de la pista (${fmt(metres)} m)`, 'success');
  };

  return (
    <div className="stack">
      {selected && selectedLocal ? (
        <Field label={`Muro elegido · ${fmt(wallLength(selectedLocal.points, selectedLocal.closed), 1)} m${selected.auto ? ' · automático' : ''}`}>
          <LayersPicker value={selected.layers} onPick={(layers) => commit((p) => actions.updateTyreWall(p, selected.id, { layers }))} />
          <StylePicker value={selected.style} onPick={(style) => commit((p) => actions.updateTyreWall(p, selected.id, { style }))} />
          <div className="row">
            <button className="btn btn-sm" onClick={() => set({ selectedTyreWallId: null })}>
              Soltar
            </button>
            <button
              className="btn btn-sm btn-danger"
              onClick={() => {
                commit((p) => actions.removeTyreWall(p, selected.id));
                set({ selectedTyreWallId: null });
              }}
            >
              <TrashIcon size={14} /> Quitar muro
            </button>
          </div>
        </Field>
      ) : (
        <>
          <Field label={`Neumáticos por pila (alto: ${fmt(tyreWallHeight(tyreWallLayers) * 100)} cm)`}>
            <LayersPicker value={tyreWallLayers} onPick={(n) => set({ tyreWallLayers: n })} />
          </Field>
          <Field label="Pintura">
            <StylePicker value={tyreWallStyle} onPick={(s) => set({ tyreWallStyle: s })} />
          </Field>
        </>
      )}
      <Field label="Rodear la pista: distancia al borde (m)">
        <NumberInput value={tyreWallOffset} min={0.5} max={30} step={0.5} onCommit={(v) => set({ tyreWallOffset: v })} />
        <button className="btn btn-sm btn-primary" disabled={!scene?.track} onClick={surround}>
          {autoCount ? 'Volver a rodear la pista' : 'Rodear la pista con neumáticos'}
        </button>
      </Field>
      <p className="muted panel-text">
        Pone un muro a cada lado de la pista a esa distancia de los conos, salvo donde no cabe (horquillas, rectas muy juntas) o sale del área.
        {autoCount > 0 && ' Volver a rodearla sustituye solo los muros automáticos; si cambias el trazado, vuelve a generarlos.'}
      </p>
      <p className="muted panel-text">
        {walls.length
          ? `${walls.length} muros · ${fmt(totalLength)} m · ${fmt(totalTyres)} neumáticos.`
          : 'Sin muros todavía.'}{' '}
        En AC son sólidos: el coche choca con la cara de los neumáticos.
      </p>
      <button
        className="btn btn-sm btn-danger"
        disabled={!walls.length}
        onClick={() => {
          commit(actions.clearTyreWalls);
          set({ selectedTyreWallId: null });
        }}
      >
        <TrashIcon size={14} /> Quitar todos los muros ({walls.length})
      </button>
    </div>
  );
}

const TREE_CHOICES: ReadonlyArray<{ id: TreeChoice; label: string }> = [
  ...TREE_KINDS.map((k) => ({ id: k, label: TREE_SPECS[k].label })),
  { id: 'mixed', label: 'Mezcla' },
];
const DENSITIES = Object.keys(TREE_DENSITIES) as TreeDensity[];
const TREE_BRUSH_MIN_M = 4;
const TREE_BRUSH_MAX_M = 100;

export function TreesPanel() {
  const scene = useScene();
  const { treeMode, treeKind, treeHeight, treeDensity, treeBrushSize, treeClearance, treeBelt, set, notify } = useEditorStore();
  const count = useProjectStore((s) => s.project.trees.length);
  const commit = useProjectStore((s) => s.commit);

  const plantBelt = (): void => {
    if (!scene) return;
    const options = { kind: treeKind, height: treeHeight, spacing: TREE_DENSITIES[treeDensity].spacing };
    const fresh = scatterBelt(plantingSite(scene, treeClearance), treeBelt, options, Math.random);
    if (!fresh.length) {
      notify('No queda sitio libre junto al borde del área', 'error');
      return;
    }
    commit((p) => actions.addTrees(p, fresh));
    notify(`${fmt(fresh.length)} árboles junto al borde del área`, 'success');
  };

  return (
    <div className="stack">
      <Field label="Modo">
        <div className="segmented">
          <button aria-pressed={treeMode === 'paint'} onClick={() => set({ treeMode: 'paint' })}>Plantar</button>
          <button aria-pressed={treeMode === 'erase'} onClick={() => set({ treeMode: 'erase' })}>Talar</button>
        </div>
      </Field>
      <Field label="Tipo">
        <div className="segmented">
          {TREE_CHOICES.map((c) => (
            <button key={c.id} aria-pressed={treeKind === c.id} onClick={() => set({ treeKind: c.id })}>
              {c.id !== 'mixed' && <span className="swatch" style={{ background: TREE_SPECS[c.id].mapColor }} />}
              {c.label}
            </button>
          ))}
        </div>
      </Field>
      <Field label={`Altura media: ${fmt(treeHeight)} m`}>
        <input
          className="range"
          type="range"
          min={TREE_HEIGHT_MIN_M}
          max={TREE_HEIGHT_MAX_M}
          step={1}
          value={treeHeight}
          onChange={(e) => set({ treeHeight: Number(e.target.value) })}
          aria-label="Altura media de los árboles (m)"
        />
      </Field>
      <Field label="Densidad">
        <div className="segmented">
          {DENSITIES.map((d) => (
            <button key={d} aria-pressed={treeDensity === d} onClick={() => set({ treeDensity: d })} title={`Un árbol cada ${fmt(TREE_DENSITIES[d].spacing, 1)} m como mínimo`}>
              {TREE_DENSITIES[d].label}
            </button>
          ))}
        </div>
      </Field>
      <Field label={`Pincel: ${fmt(treeBrushSize)} m`}>
        <input
          className="range"
          type="range"
          min={TREE_BRUSH_MIN_M}
          max={TREE_BRUSH_MAX_M}
          step={2}
          value={treeBrushSize}
          onChange={(e) => set({ treeBrushSize: Number(e.target.value) })}
          aria-label="Diámetro del pincel de árboles (m)"
        />
      </Field>
      <Field label="Distancia mínima a la pista (m)">
        <NumberInput value={treeClearance} min={0} max={50} step={0.5} onCommit={(v) => set({ treeClearance: v })} />
      </Field>
      <Field label="Franja junto al borde del área (m)">
        <NumberInput value={treeBelt} min={2} max={100} step={1} onCommit={(v) => set({ treeBelt: v })} />
        <button className="btn btn-sm btn-primary" disabled={!scene} onClick={plantBelt}>
          Plantar junto al borde del área
        </button>
      </Field>
      <p className="muted panel-text">
        {count ? `${fmt(count)} árboles.` : 'Sin árboles todavía.'} Nunca se plantan en la pista ni a menos de esa distancia, ni encima de muros o conos. En AC el
        tronco es sólido.
        {count > TREE_WARNING_COUNT && ` Con más de ${fmt(TREE_WARNING_COUNT)} árboles AC puede ir lento.`}
      </p>
      <button className="btn btn-sm btn-danger" disabled={!count} onClick={() => window.confirm(`¿Quitar los ${count} árboles?`) && commit(actions.clearTrees)}>
        <TrashIcon size={14} /> Quitar todos los árboles ({fmt(count)})
      </button>
    </div>
  );
}
