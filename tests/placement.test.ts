import { expect, it } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadPlacement, savePlacement } from '../src/host/placement';
import { defaultPlacement, fullModelBounds } from '../src/shared/geometry';

const file = () => join(mkdtempSync(join(tmpdir(), 'pet-position-')), 'placement.json');

it('restores an explicit placement without applying another model’s silhouette', () => {
  const path = file();
  expect(loadPlacement(path, 'one').point).toEqual(defaultPlacement());
  const point = { x: 0, y: 1, bounds: { x: 0.25, y: 0.1, width: 0.55, height: 0.8 } };
  savePlacement(path, 91, 'one', point);
  expect(loadPlacement(path, 'one')).toEqual({ displayId: 91, point });
  expect(loadPlacement(path, 'two')).toEqual({
    displayId: 91,
    point: { ...point, bounds: fullModelBounds },
  });
});
it('leaves corrupt preferences alone and discards invalid or disjoint geometry', () => {
  const path = file();
  writeFileSync(path, '?');
  expect(loadPlacement(path, 'pet').point).toEqual(defaultPlacement());
  expect(readFileSync(path, 'utf8')).toBe('?');
  savePlacement(path, 7, 'pet', { x: 1, y: 0, bounds: { x: -3, y: 0, width: 0.1, height: 1 } });
  expect(loadPlacement(path, 'pet').point).toEqual({ x: 1, y: 0, bounds: fullModelBounds });
  expect(() => savePlacement(path, 7, 'pet', { ...defaultPlacement(), x: NaN })).toThrow();
  expect(loadPlacement(path, 'pet').point.x).toBe(1);
});
