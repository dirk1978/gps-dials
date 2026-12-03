import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TITLE_TEMPLATES } from '../edit/titles.ts';
import { deleteTitleStyle, readTitleStyles, saveTitleStyle } from './title-styles.ts';

test('saves, replaces and deletes your own title templates', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gps-dials-titles-'));
  const file = join(dir, 'title-styles.json');
  assert.deepEqual(readTitleStyles(file), []);
  saveTitleStyle(file, { ...TITLE_TEMPLATES[0], name: 'Club', accent: '#ff0000' });
  saveTitleStyle(file, { ...TITLE_TEMPLATES[1], name: 'Big' });
  const replaced = saveTitleStyle(file, { ...TITLE_TEMPLATES[0], name: 'Club', accent: '#00ff00' });
  assert.deepEqual(replaced.map(s => [s.name, s.accent]), [['Big', TITLE_TEMPLATES[1].accent], ['Club', '#00ff00']]);
  assert.deepEqual(deleteTitleStyle(file, 'Big').map(s => s.name), ['Club']);
  assert.deepEqual(readTitleStyles(file).map(s => s.name), ['Club']);
  writeFileSync(file, 'not json');
  assert.deepEqual(readTitleStyles(file), []);
  rmSync(dir, { recursive: true });
});
