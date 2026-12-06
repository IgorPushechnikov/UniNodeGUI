import type { Camera, Position } from '@shared/types/domain.ts';

/**
 * Перетаскивание пресета из каталога на сцену.
 *
 * Плитка передаёт идентификатор пресета отдельным MIME-типом, сцена
 * переводит точку курсора в мировые координаты и отдаёт её наверх.
 * Обычный текст не принимается: иначе на сцену попадало бы любое перетаскивание.
 */
const PRESET_MIME = 'application/x-uninode-preset';

export interface PresetDropOptions {
  surface: SVGSVGElement;
  viewport: { getCamera(): Camera };
  onDrop: (presetId: string, position: Position) => void;
}

export function createPresetDrop({ surface, viewport, onDrop }: PresetDropOptions): void {
  surface.addEventListener('dragover', (event: DragEvent) => {
    if (!event.dataTransfer?.types?.includes(PRESET_MIME)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  });

  surface.addEventListener('drop', (event: DragEvent) => {
    const presetId = event.dataTransfer?.getData(PRESET_MIME);
    if (!presetId) return;
    event.preventDefault();
    const rect = surface.getBoundingClientRect();
    const camera = viewport.getCamera();
    onDrop(presetId, {
      x: (event.clientX - rect.left - camera.x) / camera.k,
      y: (event.clientY - rect.top - camera.y) / camera.k
    });
  });
}
