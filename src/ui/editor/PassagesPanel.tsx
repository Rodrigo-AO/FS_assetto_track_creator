import { clearPassages } from '../../domain/project/actions';
import { presetById } from '../../domain/presets/presets';
import { useProjectStore } from '../../state/projectStore';
import { TrashIcon } from '../icons';

/** Zonas de paso: quitan muros, vallas y neumáticos del escenario o circuito donde haga falta pasar. */
export function PassagesPanel() {
  const count = useProjectStore((s) => s.project.passages.length);
  const preset = presetById(useProjectStore((s) => s.project.preset));
  const commit = useProjectStore((s) => s.commit);
  return (
    <div className="stack">
      <p className="panel-text">
        Dibuja un polígono donde la pista tenga que pasar por encima de una barrera del {preset?.kind === 'circuit' ? 'circuito' : 'escenario'}:
        al exportar se quitan los muros, vallas, neumáticos y árboles que caen dentro, también su colisión. El suelo, los pianos y
        las líneas pintadas se quedan. Los objetos pequeños con el centro dentro se van enteros; el resto se corta justo en el borde.
      </p>
      {preset?.kind === 'circuit' && (
        <p className="muted panel-text">
          El circuito instalado no se toca: los modelos afectados se copian ya recortados en la carpeta de tu pista. Por eso solo se
          aplica con «Instalar en Assetto Corsa», no en el ZIP.
        </p>
      )}
      <p className="muted panel-text">Clic derecho en una zona para quitarla.</p>
      <button className="btn btn-sm btn-danger" disabled={!count} onClick={() => commit(clearPassages)}>
        <TrashIcon size={14} /> Quitar todas las zonas ({count})
      </button>
    </div>
  );
}
