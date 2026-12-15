import { useEffect, useState } from 'react';
import { circuitCheckWarnings } from '../../domain/presets/circuit';
import { fetchSatelliteTexture } from '../../export/satellite';
import { buildTrackFiles, exportWarnings, trackIdFromName, validateForExport, type TrackFiles } from '../../export/trackPackage';
import { useEditorStore } from '../../state/editorStore';
import { useProjectStore } from '../../state/projectStore';
import { CloseIcon, ExportIcon } from '../icons';
import { presetById } from '../../domain/presets/presets';
import { cutCircuitPassages, downloadZip, fetchAcStatus, installTrack, type AcStatus, type PassagesResult } from './exportService';
import { fetchCircuitStatus, fetchPresetManifest, loadCircuitEnvironment, loadPresetEnvironment, requirementText } from './presetService';
import { useScene } from './sceneContext';
import { useCircuitCheck } from './useCircuitSurfaces';

type Status = { kind: 'idle' } | { kind: 'busy'; text: string } | { kind: 'done'; text: string } | { kind: 'error'; text: string };

export function ExportDialog() {
  const project = useProjectStore((s) => s.project);
  const scene = useScene();
  const setEditor = useEditorStore((s) => s.set);
  const [satellite, setSatellite] = useState(true);
  const [perimeterWalls, setPerimeterWalls] = useState(true);
  const [ac, setAc] = useState<AcStatus | null>(null);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });

  const preset = presetById(project.preset);
  const [presetSize, setPresetSize] = useState<number | null>(null);
  const [circuitInstalled, setCircuitInstalled] = useState<boolean | null>(null);
  const circuitCheck = useCircuitCheck();

  useEffect(() => {
    fetchAcStatus().then(setAc);
  }, []);
  useEffect(() => {
    if (preset?.kind === 'scene') fetchPresetManifest(preset.id).then((m) => setPresetSize(m.kn5Bytes)).catch(() => setPresetSize(null));
    if (preset?.kind === 'circuit') fetchCircuitStatus(preset).then(setCircuitInstalled);
  }, [preset]);

  const trackId = trackIdFromName(project.name);
  const errors = validateForExport(project, scene);
  if (preset?.kind === 'circuit' && circuitInstalled === false) errors.push(`Falta el circuito en Assetto Corsa. ${requirementText(preset)}`);
  const warnings = scene ? [...exportWarnings(project, scene), ...(circuitCheck ? circuitCheckWarnings(circuitCheck) : [])] : [];
  const busy = status.kind === 'busy';
  const circuitPassages = preset?.kind === 'circuit' && (scene?.passages.length ?? 0) > 0;
  if (circuitPassages) warnings.push('Las zonas de paso solo se aplican con «Instalar en Assetto Corsa»: el ZIP carga el circuito sin cambios.');

  const zones = scene?.passages.map((z) => z.polygon) ?? [];

  /** Pista lista para instalar o comprimir; en un circuito, con los kn5 que recortan las zonas de paso. */
  async function build(target: 'install' | 'zip'): Promise<{ files: TrackFiles; passages: PassagesResult | null }> {
    if (preset?.kind === 'circuit' && scene) {
      setStatus({ kind: 'busy', text: `Leyendo el circuito «${preset.name}» de la instalación de AC…` });
      const circuit = await loadCircuitEnvironment(preset, scene);
      // Las copias recortadas se escriben en la carpeta de la pista instalada (no caben en el ZIP).
      let passages: PassagesResult | null = null;
      if (zones.length && target === 'install') {
        setStatus({ kind: 'busy', text: 'Quitando las barreras del circuito en las zonas de paso…' });
        passages = await cutCircuitPassages(preset, zones);
      }
      setStatus({ kind: 'busy', text: 'Generando el trazado sobre el suelo del circuito…' });
      await new Promise((r) => setTimeout(r, 30));
      const files = buildTrackFiles(project, { trackId, perimeterWalls, satellite: null, circuit: { ...circuit, passageCuts: passages?.cuts } });
      return { files, passages };
    }
    if (preset?.kind === 'scene') {
      setStatus({ kind: 'busy', text: `Descargando el escenario 3D «${preset.name}»…` });
      const environment = await loadPresetEnvironment(preset.id);
      setStatus({ kind: 'busy', text: 'Generando el trazado sobre el relieve…' });
      await new Promise((r) => setTimeout(r, 30));
      return { files: buildTrackFiles(project, { trackId, perimeterWalls, satellite: null, preset: environment }), passages: null };
    }
    let sat = null;
    if (satellite && scene) {
      setStatus({ kind: 'busy', text: 'Descargando imagen satélite…' });
      try {
        sat = await fetchSatelliteTexture(scene);
      } catch (e) {
        console.warn(e);
        setStatus({ kind: 'busy', text: 'No se pudo descargar la imagen satélite; se usará textura de suelo.' });
      }
    }
    setStatus({ kind: 'busy', text: 'Generando geometría y kn5…' });
    await new Promise((r) => setTimeout(r, 30)); // deja pintar el estado antes del cálculo
    return { files: buildTrackFiles(project, { trackId, perimeterWalls, satellite: sat }), passages: null };
  }

  async function run(target: 'install' | 'zip'): Promise<void> {
    try {
      const { files, passages } = await build(target);
      if (target === 'zip') {
        downloadZip(files, trackId);
        const note = circuitPassages ? ' Las zonas de paso solo se aplican con «Instalar en Assetto Corsa».' : '';
        setStatus({ kind: 'done', text: `Descargado ${trackId}.zip: descomprímelo en assettocorsa/content/tracks.${note}` });
      } else {
        setStatus({ kind: 'busy', text: 'Instalando en Assetto Corsa…' });
        const path = await installTrack(files, trackId);
        if (passages?.cuts.length && preset?.kind === 'circuit') {
          setStatus({ kind: 'busy', text: 'Copiando los modelos del circuito sin las barreras…' });
          await cutCircuitPassages(preset, zones, trackId);
        }
        setStatus({ kind: 'done', text: `Instalado en ${path}. Búscalo en AC o Content Manager como «${project.name}».${passagesSummary(passages)}` });
      }
    } catch (e) {
      setStatus({ kind: 'error', text: (e as Error).message });
    }
  }

  return (
    <div className="dialog-backdrop" onClick={() => !busy && setEditor({ exportOpen: false })}>
      <section className="dialog" role="dialog" aria-label="Exportar a Assetto Corsa" onClick={(e) => e.stopPropagation()}>
        <header className="dialog-header">
          <ExportIcon size={20} />
          <h2>Exportar a Assetto Corsa</h2>
          <button className="btn btn-icon btn-sm" onClick={() => setEditor({ exportOpen: false })} disabled={busy} title="Cerrar">
            <CloseIcon size={14} />
          </button>
        </header>

        <div className="stack">
          <div className="field">
            <span className="field-label">Carpeta de la pista</span>
            <code className="code">content/tracks/{trackId}</code>
          </div>
          {preset?.kind === 'circuit' ? (
            <div className="field">
              <span className="field-label">Circuito de Assetto Corsa</span>
              <p className="panel-text">
                {preset.name}
                <br />
                <span className="muted">
                  La pista carga el circuito instalado (<code>content/tracks/{preset.acTrack}</code>) sin copiarlo: quien la use necesita
                  tenerlo instalado. Conos, líneas y coches se apoyan en su suelo.
                </span>
              </p>
            </div>
          ) : preset ? (
            <div className="field">
              <span className="field-label">Escenario 3D</span>
              <p className="panel-text">
                {preset.name}
                {presetSize !== null && <span className="muted"> · {(presetSize / 1e6).toFixed(1)} MB</span>}
                <br />
                <span className="muted">Modelo de Blender hecho a partir de imágenes del lugar; conos, líneas y coches se apoyan en su suelo.</span>
              </p>
            </div>
          ) : (
            <label className="toggle">
              <span>Imagen satélite como textura del suelo</span>
              <input type="checkbox" checked={satellite} onChange={(e) => setSatellite(e.target.checked)} />
            </label>
          )}
          <label className="toggle">
            <span>Muro invisible en el límite del área</span>
            <input type="checkbox" checked={perimeterWalls} onChange={(e) => setPerimeterWalls(e.target.checked)} />
          </label>

          {errors.length > 0 && (
            <ul className="notice notice-error">
              {errors.map((e) => <li key={e}>{e}</li>)}
            </ul>
          )}
          {warnings.length > 0 && (
            <ul className="notice">
              {warnings.map((w) => <li key={w}>{w}</li>)}
            </ul>
          )}
          {status.kind !== 'idle' && <p className={`notice ${status.kind === 'error' ? 'notice-error' : status.kind === 'done' ? 'notice-ok' : ''}`}>{status.text}</p>}

          <div className="dialog-actions">
            <button className="btn" disabled={busy || errors.length > 0} onClick={() => run('zip')}>
              Descargar ZIP
            </button>
            <button
              className="btn btn-primary"
              disabled={busy || errors.length > 0 || !ac?.found}
              onClick={() => run('install')}
              title={ac?.found ? ac.tracksDir ?? '' : 'No se encontró Assetto Corsa en este equipo'}
            >
              Instalar en Assetto Corsa
            </button>
          </div>
          {ac && !ac.found && <p className="muted panel-text">No se encontró Assetto Corsa; usa «Descargar ZIP» o define ATC_AC_PATH al arrancar la app.</p>}
        </div>
      </section>
    </div>
  );
}

/** Resumen de lo que han quitado las zonas de paso de un circuito. */
function passagesSummary(passages: PassagesResult | null): string {
  if (!passages) return '';
  if (!passages.cuts.length) return ' Las zonas de paso no tocan ninguna barrera del circuito.';
  const mb = passages.cuts.reduce((s, c) => s + c.bytes, 0) / 1e6;
  const triangles = passages.cuts.reduce((s, c) => s + c.triangles, 0);
  const files = passages.cuts.map((c) => c.file).join(', ');
  return ` Zonas de paso: ${triangles} triángulos de barrera quitados; ${files} se cargan desde una copia recortada en la carpeta de la pista (${mb.toFixed(0)} MB).`;
}
