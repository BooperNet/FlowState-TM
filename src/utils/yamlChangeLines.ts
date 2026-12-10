import { COLLECTIONS, changeKey, type Collection } from '@shared/assistant/diff';

const MODEL_KEYS = new Set(['name', 'description', 'participants']);

/**
 * Map each YAML line (0-based) to the change key of the entry it belongs to,
 * for the generated layout: top-level sections, entries starting `  - ref: x`.
 * Only lines of entries in `keys` are returned.
 */
export function yamlChangeLines<T>(text: string, marks: ReadonlyMap<string, T>): Map<number, T> {
  const result = new Map<number, T>();
  if (marks.size === 0) return result;

  const lines = text.split('\n');
  let section: string | null = null;
  let current: T | undefined;
  let span: number[] = [];

  const flush = () => {
    if (current !== undefined) {
      // Blank lines between entries aren't part of either.
      while (span.length && !lines[span[span.length - 1]].trim()) span.pop();
      for (const i of span) result.set(i, current);
    }
    current = undefined;
    span = [];
  };

  lines.forEach((line, i) => {
    const top = /^([A-Za-z_]+):/.exec(line);
    if (top) {
      flush();
      section = top[1];
      if (MODEL_KEYS.has(section)) {
        current = marks.get(changeKey('model', ''));
        span = [i];
      }
      return;
    }
    if (section && (COLLECTIONS as readonly string[]).includes(section)) {
      const entry = /^ {2}- ref: ['"]?(.+?)['"]?\s*$/.exec(line);
      if (entry) {
        flush();
        current = marks.get(changeKey(section as Collection, entry[1]));
        span = [i];
        return;
      }
    }
    span.push(i);
  });
  flush();
  return result;
}
