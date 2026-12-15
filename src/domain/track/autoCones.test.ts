import { describe, expect, it } from 'vitest';
import { ovalProject } from '../../test/fixtures';
import { distance, vec } from '../geometry/vec2';
import * as actions from '../project/actions';
import { buildScene } from '../project/scene';
import { REMOVED_CONE_MATCH_M, withoutRemovedCones } from './autoCones';

describe('quitar conos automáticos uno a uno', () => {
  it('anula solo el más cercano a cada posición, y nada si no hay ninguno cerca', () => {
    const cones = [
      { position: vec(0, 0), color: 'blue' as const },
      { position: vec(0.3, 0), color: 'blue' as const },
      { position: vec(5, 0), color: 'yellow' as const },
    ];
    expect(withoutRemovedCones(cones, [vec(0.25, 0)]).map((c) => c.position.x)).toEqual([0, 5]);
    expect(withoutRemovedCones(cones, [vec(0.25, 0), vec(0.25, 0)]).map((c) => c.position.x)).toEqual([5]);
    expect(withoutRemovedCones(cones, [vec(2.5, 0)])).toHaveLength(3);
    expect(REMOVED_CONE_MATCH_M).toBeLessThan(1);
  });

  it('en el proyecto: se quita, se deshace con Restaurar y vuelve al cambiar la separación', () => {
    const project = ovalProject();
    const scene = buildScene(project)!;
    const target = scene.autoCones[10];
    let p = actions.removeAutoCone(project, scene.projection.toLatLng(target.position));
    const after = buildScene(p)!.autoCones;
    expect(after).toHaveLength(scene.autoCones.length - 1);
    expect(after.some((c) => distance(c.position, target.position) < 1e-6)).toBe(false);
    expect(actions.restoreAutoCones(p).track.removedCones).toBeUndefined();
    expect(buildScene(actions.restoreAutoCones(p))!.autoCones).toHaveLength(scene.autoCones.length);
    // Otra separación mueve todos los conos: lo quitado deja de valer.
    p = actions.setTrackOptions(p, { coneSpacing: 4 });
    expect(p.track.removedCones).toBeUndefined();
    // Misma separación: se conserva.
    const same = actions.setTrackOptions(actions.removeAutoCone(project, scene.projection.toLatLng(target.position)), { coneSpacing: project.track.coneSpacing });
    expect(same.track.removedCones).toHaveLength(1);
    expect(actions.clearTrack(same).track.removedCones).toBeUndefined();
  });
});
