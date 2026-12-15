import { useMemo, useRef } from 'react';
import { CONE_SPECS } from '../../domain/cones/coneSpecs';
import { presetById } from '../../domain/presets/presets';
import { applyTrackPresetAtHome, presetOutline, TRACK_PRESETS, type TrackPreset } from '../../domain/trackPresets/trackPresets';
import type { XY } from '../../domain/trackPresets/types';
import { useEditorStore, type MatTrackImport } from '../../state/editorStore';
import { useProjectStore } from '../../state/projectStore';
import { Field, NumberInput } from './fields';
import { loadMatTrack, MAT_TRACK_ID, matTrackPreset, updateMatOptions, useSelectedTrackPreset } from './matTrackService';
import { useScene } from './sceneContext';

/** Miniatura vectorial del circuito: bordes y conos. */
function Thumbnail({ preset }: { preset: TrackPreset }) {
  const view = useMemo(() => {
    const { left, right } = presetOutline(preset.layout);
    const all = [...left, ...right, ...preset.layout.cones.map((c) => c.p)];
    const xs = all.map((p) => p[0]);
    const ys = all.map((p) => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const span = Math.max(x1 - x0, (y1 - y0) * 1.4) * 1.08;
    const path = (pts: readonly XY[]): string => pts.map(([x, y]) => `${x.toFixed(1)},${(-y).toFixed(1)}`).join(' ');
    return { box: `${(x0 + x1) / 2 - span / 2} ${-(y0 + y1) / 2 - span / 2.8} ${span} ${span / 1.4}`, left: path(left), right: path(right), dot: span / 110 };
  }, [preset]);
  return (
    <svg className="track-preset-thumb" viewBox={view.box} aria-hidden="true">
      {[view.left, view.right].map((points, i) => (
        <polyline key={i} points={points} fill="none" stroke="#ffffff" strokeOpacity={0.55} strokeWidth={view.dot * 0.7} />
      ))}
      {preset.layout.cones.map((c, i) => (
        <circle key={i} cx={c.p[0]} cy={-c.p[1]} r={view.dot} fill={CONE_SPECS[c.color].mapColor} />
      ))}
    </svg>
  );
}

const num = (v: number, digits = 1): string => v.toLocaleString('es-ES', { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** Error máximo del ajuste que se puede elegir (m): más error, menos nodos para editar a mano. */
const TOLERANCES: ReadonlyArray<{ value: number; label: string }> = [
  { value: 0.01, label: '1 cm' },
  { value: 0.05, label: '5 cm' },
  { value: 0.1, label: '10 cm' },
];

/** Datos del circuito del .mat, precisión del ajuste, opciones y avisos. */
function MatTrackDetails({ mat }: { mat: MatTrackImport }) {
  const { result, options } = mat;
  if (!result.ok) return <p className="notice notice-error">{result.error}</p>;
  const { info, warnings } = result;
  const width = info.widthRange[0] === info.widthRange[1] || info.widthRange[1] - info.widthRange[0] < 0.005
    ? `${num(info.widthRange[0], 2)} m`
    : `${num(info.widthRange[0], 2)}–${num(info.widthRange[1], 2)} m`;
  return (
    <div className="stack">
      <ul className="mat-track-info">
        <li>
          {info.closed ? 'Circuito cerrado' : 'Trazado abierto (salida y meta separadas)'} · {num(info.trackLength)} m
          {!info.closed && ` + ${info.entry} m de entrada y ${info.exit} m de frenada`}
        </li>
        <li>
          {info.points.toLocaleString('es-ES')} puntos en el archivo → {info.anchors} nodos
        </li>
        <li>
          Desviación máxima del eje: <strong>{num(info.maxDeviation * 100, 2)} cm</strong>
          {info.hasWidths && <> · de los anchos: <strong>{num(info.maxWidthDeviation * 100, 2)} cm</strong></>}
        </li>
        <li>
          Ancho {info.hasWidths ? 'del archivo' : 'por defecto'}: {width}
          {Number.isFinite(info.minRadius) && ` · radio mínimo ${num(info.minRadius, 2)} m`}
        </li>
      </ul>
      {!info.hasWidths && (
        <Field label="Ancho total (m)">
          <NumberInput value={options.defaultWidth} min={1} max={30} step={0.1} onCommit={(v) => updateMatOptions({ defaultWidth: v })} />
        </Field>
      )}
      <Field label="Separación de conos (m)">
        <NumberInput value={options.coneSpacing} min={1} max={20} step={0.5} onCommit={(v) => updateMatOptions({ coneSpacing: v })} />
      </Field>
      <Field label="Precisión del ajuste">
        <div className="segmented">
          {TOLERANCES.map((t) => (
            <button key={t.value} aria-pressed={options.tolerance === t.value} onClick={() => updateMatOptions({ tolerance: t.value })}>
              {t.label}
            </button>
          ))}
        </div>
      </Field>
      {warnings.length > 0 && (
        <ul className="notice">
          {warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Herramienta «Track presets»: circuitos hechos, en su sitio real o donde se coloquen, o desde un .mat. */
export function TrackPresetsPanel() {
  const scene = useScene();
  const { trackPresetRotation, trackPresetPlacing, matTrack, fitRequest, set, notify } = useEditorStore();
  const commit = useProjectStore((s) => s.commit);
  const hasArea = useProjectStore((s) => s.project.area !== null);
  const fileInput = useRef<HTMLInputElement>(null);
  const preset = useSelectedTrackPreset();
  const isMat = preset.id === MAT_TRACK_ID;
  const matPreset = useMemo(() => matTrackPreset(matTrack), [matTrack]);
  const site = preset.home && presetById(preset.home.presetId);
  // El circuito de un .mat se puede colocar sin área: se crea a su alrededor.
  const canPlace = scene !== null || (isMat && !hasArea);

  const loadAtHome = (): void => {
    const { project } = useProjectStore.getState();
    const replaces = project.track.anchors.length > 0 || project.cones.length > 0;
    const moves = project.preset !== site!.id && project.area !== null;
    if ((replaces || moves) && !window.confirm(`Se cargará «${preset.name}» en «${site!.name}»: se sustituyen el área, el trazado, los conos y las líneas actuales (puedes deshacerlo). ¿Continuar?`)) return;
    commit((p) => applyTrackPresetAtHome(p, preset));
    set({ trackPresetPlacing: false, fitRequest: fitRequest + 1 });
    notify(`«${preset.name}» cargado en «${site!.name}»`, 'success');
  };

  const cards = matPreset ? [matPreset, ...TRACK_PRESETS] : TRACK_PRESETS;

  return (
    <div className="stack">
      <button className="btn btn-sm" onClick={() => fileInput.current?.click()}>
        Importar circuito .mat…
      </button>
      <input
        ref={fileInput}
        type="file"
        accept=".mat"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = ''; // permite volver a elegir el mismo archivo
          if (file) void loadMatTrack(file);
        }}
      />
      <div className="track-preset-list">
        {cards.map((t) => (
          <button
            key={t.id}
            className="preset-card"
            aria-pressed={t.id === preset.id}
            onClick={() => set({ trackPresetId: t.id, trackPresetPlacing: t.home === null })}
          >
            <Thumbnail preset={t} />
            <span>
              <strong>{t.name}</strong>
              <small>
                {t.id === MAT_TRACK_ID ? 'Desde .mat · ' : ''}
                {t.layout.cones.length} conos{t.home && ` · ${presetById(t.home.presetId)?.name}`}
              </small>
            </span>
          </button>
        ))}
      </div>
      {isMat && matTrack ? <MatTrackDetails mat={matTrack} /> : <p className="muted panel-text">{preset.description}</p>}
      {!isMat && matTrack && !matTrack.result.ok && <p className="notice notice-error">{matTrack.fileName}: {matTrack.result.error}</p>}
      {site && (
        <button className="btn btn-primary" onClick={loadAtHome}>
          Cargar en «{site.name}»
        </button>
      )}
      <button
        className={`btn btn-sm ${trackPresetPlacing ? 'btn-primary' : ''}`}
        aria-pressed={trackPresetPlacing}
        disabled={!canPlace}
        onClick={() => set({ trackPresetPlacing: !trackPresetPlacing })}
      >
        {trackPresetPlacing ? 'Haz clic en el mapa para colocarlo' : 'Colocar en el mapa'}
      </button>
      {!canPlace && <p className="muted panel-text">Para colocarlo donde quieras, delimita primero un área.</p>}
      {isMat && !hasArea && <p className="muted panel-text">Sin área delimitada, se crea una rectangular alrededor del circuito al colocarlo.</p>}
      {trackPresetPlacing && canPlace && (
        <label className="field">
          <span className="field-label">Giro: {trackPresetRotation}°</span>
          <input
            className="range"
            type="range"
            min={0}
            max={359}
            step={1}
            value={trackPresetRotation}
            onChange={(e) => set({ trackPresetRotation: Number(e.target.value) })}
            aria-label="Giro del circuito (grados)"
          />
        </label>
      )}
      <p className="muted panel-text">Sustituye el trazado, los conos, la salida y los sectores. Después puedes editarlo con el resto de herramientas.</p>
    </div>
  );
}
