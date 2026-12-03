import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { normaliseStyle, type TitleStyle } from '../edit/titles.ts';

/** Your own title templates, kept for every project. A broken file just means none yet. */
export function readTitleStyles(file: string): TitleStyle[] {
  if (!existsSync(file)) return [];
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    return Array.isArray(raw) ? raw.map(normaliseStyle).filter(s => s.name.trim()) : [];
  } catch {
    return [];
  }
}

/** Saves a template, replacing one of the same name. */
export function saveTitleStyle(file: string, style: TitleStyle): TitleStyle[] {
  const named = normaliseStyle({ ...style, name: style.name.trim() || 'My title' });
  const styles = [...readTitleStyles(file).filter(s => s.name !== named.name), named];
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(styles, null, 2));
  return styles;
}

export function deleteTitleStyle(file: string, name: string): TitleStyle[] {
  const styles = readTitleStyles(file).filter(s => s.name !== name);
  writeFileSync(file, JSON.stringify(styles, null, 2));
  return styles;
}
