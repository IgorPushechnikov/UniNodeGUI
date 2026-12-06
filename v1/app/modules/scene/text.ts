/**
 * Измерение и перенос текста для SVG.
 * В SVG нет автоматического переноса, поэтому ширину считаем на canvas
 * тем же шрифтом, что задан в styles/scene.css.
 */
export const TITLE_FONT = '600 12px "Inter", "Segoe UI", system-ui, sans-serif';
export const LABEL_FONT = '400 9.5px "Inter", "Segoe UI", system-ui, sans-serif';

// DOM-граница: в браузере 2d-контекст canvas всегда доступен.
const context = document.createElement('canvas').getContext('2d')!;
const widthCache = new Map<string, number>();
const wrapCache = new Map<string, string[]>();

export function measureText(text: string, font: string = TITLE_FONT): number {
  const key = `${font}\u0000${text}`;
  const cached = widthCache.get(key);
  if (cached !== undefined) return cached;
  context.font = font;
  const width = context.measureText(text).width;
  widthCache.set(key, width);
  return width;
}

/** Обрезает строку по ширине, добавляя многоточие. */
export function fitText(text: string, maxWidth: number, font: string = LABEL_FONT): string {
  if (measureText(text, font) <= maxWidth) return text;
  let cut = text;
  while (cut.length > 1 && measureText(`${cut}…`, font) > maxWidth) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}…`;
}

export interface WrapOptions {
  font?: string;
  maxLines?: number;
}

/** Перенос по словам; слово длиннее строки режется по символам. */
export function wrapText(text: string, maxWidth: number, options: WrapOptions = {}): string[] {
  const font = options.font ?? TITLE_FONT;
  const maxLines = options.maxLines ?? 3;
  const key = `${font}\u0000${maxWidth}\u0000${maxLines}\u0000${text}`;
  const cached = wrapCache.get(key);
  if (cached) return cached;

  const lines: string[] = [];
  let current = '';
  const flush = () => {
    if (current) {
      lines.push(current);
      current = '';
    }
  };

  for (const word of String(text).split(/\s+/).filter(Boolean)) {
    if (measureText(word, font) > maxWidth) {
      flush();
      let chunk = '';
      for (const char of word) {
        if (chunk && measureText(chunk + char, font) > maxWidth) {
          lines.push(chunk);
          chunk = '';
        }
        chunk += char;
      }
      current = chunk;
      continue;
    }
    const candidate = current ? `${current} ${word}` : word;
    if (measureText(candidate, font) <= maxWidth) {
      current = candidate;
    } else {
      flush();
      current = word;
    }
  }
  flush();

  const result = lines.length === 0 ? [''] : lines;
  if (result.length > maxLines) {
    const kept = result.slice(0, maxLines);
    kept[maxLines - 1] = fitText(result.slice(maxLines - 1).join(' '), maxWidth, font);
    wrapCache.set(key, kept);
    return kept;
  }

  wrapCache.set(key, result);
  return result;
}
