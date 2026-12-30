import type { BehaviorPreset } from '../../behavior/registry';
export const drag: BehaviorPreset = {
  id: 'drag',
  name: '拎起',
  description: '按住并拖动时持续播放',
  priority: 100,
  matches: ({ signals }) => signals.has('drag'),
  feedback: {
    frames: [
      { rotation: -0.7, scaleX: 0.98, scaleY: 1.02 },
      { rotation: 0.7, scaleX: 0.98, scaleY: 1.02 },
      { rotation: -0.7, scaleX: 0.98, scaleY: 1.02 },
    ],
    durationMs: 2100,
    loop: true,
    easing: 'smooth',
  },
};
