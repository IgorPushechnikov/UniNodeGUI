import { fmt } from '../lib/dom.js';
import { budgetReport, LOD_LABEL } from '../modules/budget/budget.js';
import { depthOf } from '@shared/graph/index.js';

/** Нижняя строка и подсказки поверх сцены. */
export function createStatusbar({ els, store }) {
  let fps = 0;

  function render() {
    const state = store.get();
    const report = budgetReport(state);
    const zoom = `${Math.round(state.camera.k * 100)}%`;
    const lod = LOD_LABEL[state.lod];

    els.zoom.textContent = zoom;
    els.lod.textContent = lod;
    els.edges.textContent = fmt(state.edges.length);
    els.budget.textContent = `${report.percent}%`;
    els.folded.textContent = fmt(report.folded);
    els.depth.textContent = state.project && state.level ? depthOf(state.project.levels, state.level.id) : 0;
    els.fps.textContent = fps;

    els.hudZoom.textContent = zoom;
    els.hudLod.textContent = lod;
    els.hudEdges.textContent = fmt(state.edges.length);
  }

  function setFps(value) {
    fps = value;
    els.fps.textContent = value;
    els.hudFps.textContent = `${value} к/с`;
  }

  /** Состояние записи: «нет» до первой правки, дальше «иду», «сохранено», «ошибка». */
  function setSave(save) {
    if (!els.save) return;
    const { state, pending, failed } = save;
    els.save.textContent =
      state === 'saving' ? `иду${pending > 1 ? ` (${pending})` : ''}` : state === 'error' ? `ошибка (${failed})` : save.savedAt ? 'сохранено' : 'нет';
    els.save.dataset.state = state;
  }

  return { render, setFps, setSave };
}
