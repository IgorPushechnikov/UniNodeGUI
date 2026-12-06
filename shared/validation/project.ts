import type { Issue, IssueSeverity } from './level.ts';
import type { Project } from '../types/domain.ts';

function issue(code: string, severity: IssueSeverity, message: string, extra: Record<string, unknown> = {}): Issue {
  return { code, severity, message, ...extra };
}

/** Проверка манифеста проекта: идентификаторы, родители, циклы. */
export function validateProject(project: Project): Issue[] {
  const issues: Issue[] = [];
  const ids = new Set<string>();
  const roots: string[] = [];

  for (const level of project.levels) {
    if (ids.has(level.id)) {
      issues.push(issue('level.duplicate', 'error', `Уровень ${level.id} объявлен дважды`, { level: level.id }));
    }
    ids.add(level.id);
    if (!level.parent) roots.push(level.id);
  }

  if (!ids.has(project.rootLevel)) {
    issues.push(issue('root.missing', 'error', `Корневой уровень ${project.rootLevel} отсутствует в манифесте`));
  }
  if (roots.length !== 1) {
    issues.push(issue('root.count', 'warn', `Корневых уровней ${roots.length}, ожидался один`));
  }

  for (const level of project.levels) {
    if (!level.parent) continue;
    if (level.parent === level.id) {
      issues.push(issue('level.self.parent', 'error', `Уровень ${level.id} назначен родителем самому себе`, { level: level.id }));
      continue;
    }
    if (!ids.has(level.parent)) {
      issues.push(issue('level.parent.missing', 'error', `Родитель ${level.parent} уровня ${level.id} не найден`, { level: level.id }));
    }
  }

  for (const level of project.levels) {
    const seen = new Set([level.id]);
    let current = level;
    while (current.parent) {
      if (seen.has(current.parent)) {
        issues.push(issue('level.cycle', 'error', `Цикл в родителях уровня ${level.id}`, { level: level.id }));
        break;
      }
      seen.add(current.parent);
      const next = project.levels.find((item) => item.id === current.parent);
      if (!next) break;
      current = next;
    }
  }

  return issues;
}
