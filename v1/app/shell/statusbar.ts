import { fmt } from '../lib/dom.ts';
import { budgetReport, LOD_LABEL } from '../modules/budget/budget.ts';
import { depthOf } from '@shared/graph/index';
import type { AppState, Store } from '../state.ts';
import type { SaveStatus } from '../boot/save.ts';

export interface StatusbarElements {
  zoom: HTMLElement;
  lod: HTMLElement;
  edges: HTMLElement;
  nodes: HTMLElement;
  folded: HTMLElement;
  depth: HTMLElement;
  fps: HTMLElement;
  hudZoom: HTMLElement;
  hudLod: HTMLElement;
  hudEdges: HTMLElement;
  hudFps: HTMLElement;
  save?: HTMLElement;
}

export interface StatusbarOptions {
  els: StatusbarElements;
  store: Store<AppState>;
}

export interface Statusbar {
  render(): void;
  setFps(value: number): void;
  setSave(save: SaveStatus): void;
}

/** Нижняя строка и подсказки поверх сцены. */
export function createStatusbar({ els, store }: StatusbarOptions): Statusbar {
  let fps = 0;

  function render(): void {
    const state = store.get();
    const report = budgetReport(state);
    const zoom = `${Math.round(state.camera.k * 100)}%`;
    const lod = LOD_LABEL[state.lod];

    els.zoom.textContent = zoom;
    els.lod.textContent = lod;
    els.edges.textContent = fmt(state.edges.length);
    els.nodes.textContent = fmt(report.rendered);
    els.folded.textContent = fmt(report.folded);
    els.depth.textContent = String(
      state.project && state.level ? depthOf(state.project.levels, state.level.id) : 0
    );
    els.fps.textContent = String(fps);

    els.hudZoom.textContent = zoom;
    els.hudLod.textContent = lod;
    els.hudEdges.textContent = fmt(state.edges.length);
  }

  function setFps(value: number): void {
    fps = value;
    // Тяжесть холста — факт, а не константа: подсветка при просадке кадровой частоты.
    els.fps.classList.toggle('low', fps > 0 && fps < 30);
    els.fps.textContent = String(fps);
    els.hudFps.textContent = `${value} к/с`;
  }

  /** Состояние записи: «нет» до первой правки, дальше «иду», «сохранено», «ошибка». */
  function setSave(save: SaveStatus): void {
    if (!els.save) return;
    const { state, pending, failed } = save;
    els.save.textContent =
      state === 'saving'
        ? `иду${pending > 1 ? ` (${pending})` : ''}`
        : state === 'error'
          ? `ошибка (${failed})`
          : save.savedAt
            ? 'сохранено'
            : 'нет';
    els.save.dataset.state = state;
  }

  return { render, setFps, setSave };
}
