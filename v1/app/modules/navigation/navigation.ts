import { clear, fmt, htmlEl } from '../../lib/dom.ts';
import { pathToLevel } from '@shared/graph/index';
import type { LevelRef } from '@shared/types/domain.ts';

/** Хлебные крошки: путь от корня до текущего уровня. */
export function renderCrumbs(
  container: HTMLElement,
  levels: LevelRef[] | null | undefined,
  currentId: string | null,
  onNavigate: (id: string) => void
): void {
  clear(container);
  if (!levels || !currentId) return;

  const path = pathToLevel(levels, currentId);
  path.forEach((level, index) => {
    if (index > 0) container.append(htmlEl('span', { class: 'sep' }, '›'));
    const crumb = htmlEl(
      'button',
      { class: `crumb${index === path.length - 1 ? ' last' : ''}`, type: 'button', title: level.id },
      htmlEl('span', {}, level.name),
      htmlEl('span', { class: 'cnt' }, fmt(level.atoms))
    );
    crumb.addEventListener('click', () => onNavigate(level.id));
    container.append(crumb);
  });
}
