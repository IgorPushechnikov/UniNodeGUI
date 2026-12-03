import { clear, svgEl } from '../../lib/dom.js';
import { boundsOf } from '../layout/bounds.js';
import { nodeBox } from '../scene/geometry.js';

const W = 182;
const H = 118;
const PAD = 6;

/** Мини-карта: узлы уровня и текущая видимая область. */
export function createMinimap({ surface, store, viewport, onNavigate }) {
  let box = null;
  let scale = 1;
  let ox = 0;
  let oy = 0;

  function render() {
    const state = store.get();
    clear(surface);
    box = null;
    if (state.nodes.length === 0) return;

    box = boundsOf(state.nodes);
    scale = Math.min((W - PAD * 2) / box.w, (H - PAD * 2) / box.h);
    ox = (W - box.w * scale) / 2;
    oy = (H - box.h * scale) / 2;

    for (const node of state.nodes) {
      const size = nodeBox(node);
      surface.append(
        svgEl('rect', {
          class: `mmark t-${node.view?.color || node.preset}`,
          x: ox + (node.position.x - box.x) * scale,
          y: oy + (node.position.y - box.y) * scale,
          width: Math.max(2, size.w * scale),
          height: Math.max(2, size.h * scale),
          rx: 1
        })
      );
    }

    const view = viewport.viewRect();
    surface.append(
      svgEl('rect', {
        class: 'mmview',
        x: ox + (view.x - box.x) * scale,
        y: oy + (view.y - box.y) * scale,
        width: Math.max(4, view.w * scale),
        height: Math.max(4, view.h * scale)
      })
    );
  }

  surface.addEventListener('click', (event) => {
    if (!box) return;
    const rect = surface.getBoundingClientRect();
    const px = ((event.clientX - rect.left) / rect.width) * W;
    const py = ((event.clientY - rect.top) / rect.height) * H;
    onNavigate(box.x + (px - ox) / scale, box.y + (py - oy) / scale);
  });

  return { render };
}
