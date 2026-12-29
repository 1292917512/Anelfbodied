import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BehaviorRegistry } from '../src/behavior/registry';
import { behaviors } from '../src/composition/behaviors';
import { BehaviorPreferences } from '../src/skins/behavior-settings';
import { ModelSession } from '../src/model/session';
import type { ModelInstance } from '../src/model/renderer';
import type { Skin } from '../src/model/schema';
import { wheelPosition, wheelSize } from '../src/renderer/pet/wheel/layout';
import { fitPose } from '../src/renderer/pet/feedback';
import { regionContains } from '../src/shared/hit-region';

const skin: Skin = {
  id: 'test',
  name: 'Test',
  type: 'other',
  author: '',
  license: '',
  builtin: false,
  model: {},
  actions: [
    { name: 'rest', description: '', kind: 'pose', durationMs: 100 },
    { name: 'wave', description: '', kind: 'motion', durationMs: 1000 },
  ],
  bindings: { idle: 'rest' },
};

describe('behavior extension and preferences', () => {
  it('keeps fallback idle running and delegates normal action blending to the component', async () => {
    const instance = {
      hitMask: () => undefined,
      play: vi.fn<ModelInstance['play']>(async () => {}),
      stop: vi.fn(),
      dispose: vi.fn(),
    };
    const session = new ModelSession(skin, 'stable', vi.fn());
    try {
      await session.attach(instance);
      await session.ambient('drag');
      await session.ambient('drop', true);
      await session.ambient('idle');
      expect(instance.play).toHaveBeenCalledTimes(1);
      session.updateBindings({ idle: 'rest', drag: 'wave', drop: 'wave' });
      await session.ambient('drag');
      await session.ambient('drop', true);
      await session.ambient('idle');
      expect(instance.play.mock.calls.map(([name]) => name)).toEqual([
        'rest',
        'wave',
        'wave',
        'rest',
      ]);
      expect(instance.stop).not.toHaveBeenCalled();
    } finally {
      session.dispose();
    }
  });
  it('resolves drag before touch and lets an injected preset join without core changes', () => {
    expect(behaviors.resolve({ signals: new Set(['drag', 'touch', 'talk']) })?.id).toBe('drag');
    const extension = new BehaviorRegistry([
      {
        id: 'listening',
        name: '倾听',
        description: '',
        priority: 10,
        matches: ({ signals }) => signals.has('listening'),
      },
      { id: 'idle', name: '待机', description: '', priority: 0, matches: () => true },
    ]);
    expect(extension.resolve({ signals: new Set(['listening']) })?.id).toBe('listening');
    expect(extension.resolve({ signals: new Set() })?.id).toBe('idle');
    expect(() => new BehaviorRegistry([behaviors.get('idle')!, behaviors.get('idle')!])).toThrow(
      'duplicate',
    );
  });
  it('persists independent overrides, disables and resets without modifying skin data', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'anelf-behaviors-')), 'behaviors.json');
    const settings = new BehaviorPreferences(file, behaviors);
    settings.update(skin, { skinId: skin.id, patch: { touch: 'wave', drag: '' } });
    const restored = new BehaviorPreferences(file, behaviors);
    expect(restored.resolve(skin).bindings).toEqual({ idle: 'rest', touch: 'wave', drag: '' });
    expect(restored.resolve({ ...skin, id: 'another' }).bindings).toEqual({ idle: 'rest' });
    expect(skin.bindings).toEqual({ idle: 'rest' });
    expect(() => restored.update(skin, { skinId: 'another', patch: { touch: 'wave' } })).toThrow(
      '已切换',
    );
    expect(() => restored.update(skin, { skinId: skin.id, patch: { unknown: 'wave' } })).toThrow(
      '未注册',
    );
    expect(() => restored.update(skin, { skinId: skin.id, patch: { touch: 'missing' } })).toThrow(
      '不可用',
    );
    expect(
      restored.resolve({ ...skin, actions: [skin.actions[0]!] }).bindings.touch,
    ).toBeUndefined();
    restored.update(skin, { skinId: skin.id, patch: { touch: null, drag: null } });
    expect(JSON.parse(readFileSync(file, 'utf8')).skins).toEqual({});
  });
  it('updates ambient mappings without interrupting a running model command', async () => {
    vi.useFakeTimers();
    const instance = {
      hitMask: () => undefined,
      play: vi.fn<ModelInstance['play']>(async () => {}),
      stop: vi.fn(),
      dispose: vi.fn(),
    };
    const session = new ModelSession(skin, 'stable', vi.fn());
    try {
      await session.attach(instance);
      await session.ambient('talk');
      expect(instance.play).toHaveBeenCalledTimes(1);
      const command = session.execute(
        { action: 'perform', name: 'wave', revision: 'stable', durationMs: 1000 },
        new AbortController().signal,
      );
      await vi.advanceTimersByTimeAsync(10);
      session.updateBindings({ idle: 'wave', touch: '' });
      expect(instance.play).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1000);
      expect(await command).toEqual({ outcome: 'completed' });
      expect(instance.play.mock.calls.at(-1)?.[0]).toBe('wave');
      await session.ambient('touch');
      expect(instance.play).toHaveBeenCalledTimes(3);
      expect(instance.dispose).not.toHaveBeenCalled();
    } finally {
      session.dispose();
      vi.useRealTimers();
    }
  });
  it('keeps the menu clear of an active agent question on either side of the pet', () => {
    const viewport = { width: 1280, height: 720 };
    const body = { x: 390, y: 10, width: 500, height: 700 };
    for (const x of [107, 902]) {
      const bubble = { x, y: 14, width: 270, height: 338 };
      const wheel = wheelPosition(viewport, body, bubble);
      expect(
        wheel.x + wheelSize <= x ||
          wheel.x >= x + bubble.width ||
          wheel.y + wheelSize <= bubble.y ||
          wheel.y >= bubble.y + bubble.height,
      ).toBe(true);
    }
  });
  it('keeps transparent wheel corners clickable through to the desktop', () => {
    const wheel = { kind: 'rect' as const, x: 0, y: 0, width: 240, height: 240, radius: 120 };
    expect(regionContains(wheel, 4, 4)).toBe(false);
    expect(regionContains(wheel, 120, 3)).toBe(true);
    expect(regionContains(wheel, 120, 120)).toBe(true);
  });
  it('uses free space above a narrow body and scales down only on very small displays', () => {
    const portrait = wheelPosition(
      { width: 360, height: 640 },
      { x: 110, y: 420, width: 140, height: 140 },
    );
    expect(portrait.diameter).toBe(240);
    expect(portrait.y + portrait.diameter).toBeLessThanOrEqual(408);
    for (const viewport of [
      { width: 200, height: 350 },
      { width: 290, height: 220 },
    ]) {
      const wheel = wheelPosition(viewport, { x: 80, y: 0, width: 200, height: 220 });
      expect(wheel.diameter).toBe(Math.min(viewport.width, viewport.height) - 24);
      expect(wheel.x + wheel.diameter).toBeLessThanOrEqual(viewport.width);
      expect(wheel.y + wheel.diameter).toBeLessThanOrEqual(viewport.height);
    }
  });
  it('constrains the opaque silhouette only at the viewport edge', () => {
    const pose = { x: 0, y: -0.14 };
    const silhouette = { x: 0.1, y: 0.01, width: 0.8, height: 0.96 };
    expect(fitPose(pose, silhouette, { x: -1, y: -1, width: 3, height: 3 }).y).toBe(-0.14);
    expect(fitPose(pose, silhouette, { x: -1, y: 0, width: 3, height: 3 }).y).toBeCloseTo(-0.01);
  });
  it('keeps a fixed-size wheel reachable at every edge and model size', () => {
    for (const viewport of [
      { width: 360, height: 460 },
      { width: 800, height: 600 },
      { width: 3840, height: 2160 },
    ])
      for (const size of [35, 140, 560, 1400])
        for (const x of [0, viewport.width - size])
          for (const y of [0, viewport.height - size]) {
            const position = wheelPosition(viewport, { x, y, width: size, height: size });
            expect(position.x).toBeGreaterThanOrEqual(0);
            expect(position.y).toBeGreaterThanOrEqual(0);
            expect(position.x + wheelSize).toBeLessThanOrEqual(viewport.width);
            expect(position.y + wheelSize).toBeLessThanOrEqual(viewport.height);
          }
  });
});
