import type { BehaviorPreset } from '../../behavior/registry';
import type { Bounds } from '../../shared/geometry';

type Pose = NonNullable<BehaviorPreset['feedback']>['frames'][number];
export function fitPose(pose: Pose, visible: Bounds, viewport: Bounds): Pose {
  const radians = ((pose.rotation ?? 0) * Math.PI) / 180,
    cos = Math.cos(radians),
    sin = Math.sin(radians);
  const corners = [visible.x, visible.x + visible.width].flatMap((x) =>
    [visible.y, visible.y + visible.height].map((y) => {
      const dx = (x - 0.5) * (pose.scaleX ?? 1),
        dy = (y - 0.8) * (pose.scaleY ?? 1);
      return { x: 0.5 + dx * cos - dy * sin, y: 0.8 + dx * sin + dy * cos };
    }),
  );
  const span = (axis: 'x' | 'y') =>
    Math.max(...corners.map((p) => p[axis])) - Math.min(...corners.map((p) => p[axis]));
  const factor = Math.min(1, viewport.width / span('x'), viewport.height / span('y'));
  const shift = (axis: 'x' | 'y') => {
    const pivot = axis === 'x' ? 0.5 : 0.8;
    const coords = corners.map((p) => pivot + (p[axis] - pivot) * factor);
    const low = viewport[axis] - Math.min(...coords);
    const high =
      viewport[axis] + (axis === 'x' ? viewport.width : viewport.height) - Math.max(...coords);
    return Math.max(low, Math.min(high, pose[axis] ?? 0));
  };
  return {
    ...pose,
    x: shift('x'),
    y: shift('y'),
    scaleX: (pose.scaleX ?? 1) * factor,
    scaleY: (pose.scaleY ?? 1) * factor,
  };
}

/** Blends DOM feedback from the current pose and owns all animation callbacks. */
export class BehaviorFeedback {
  private animation?: Animation;
  constructor(private readonly element: HTMLElement) {}

  play(feedback?: BehaviorPreset['feedback'], reducedMotion = false, measure?: () => Bounds): void {
    if (reducedMotion) {
      this.dispose();
      return;
    }
    const pose = getComputedStyle(this.element).transform;
    this.dispose();
    if (!feedback && pose === 'none') return;
    if (feedback && measure) {
      const host = this.element.closest('.pet-anchor')?.getBoundingClientRect();
      if (host?.width && host.height) {
        const visible = measure();
        const viewport = {
          x: -host.left / host.width,
          y: -host.top / host.height,
          width: innerWidth / host.width,
          height: innerHeight / host.height,
        };
        feedback = {
          ...feedback,
          frames: feedback.frames.map((pose) => fitPose(pose, visible, viewport)),
        };
      }
    }
    this.element.style.transform = pose;
    const easing =
      feedback?.easing === 'linear'
        ? 'linear'
        : feedback?.easing === 'out'
          ? 'ease-out'
          : 'ease-in-out';
    // Per-segment easing slows to a stop at each change of direction. Applying
    // easing to the whole loop instead makes its midpoint the fastest part.
    const frames: Keyframe[] = feedback?.frames.map((frame, index) => ({
      offset: frame.offset,
      easing: index > 0 && easing === 'ease-out' ? 'ease-in-out' : easing,
      transform: `translate(${(frame.x ?? 0) * 100}%, ${(frame.y ?? 0) * 100}%) rotate(${frame.rotation ?? 0}deg) scale(${frame.scaleX ?? 1}, ${frame.scaleY ?? 1})`,
    })) ?? [{ transform: 'none' }];
    if (feedback && !feedback.loop) {
      this.animation = this.element.animate(
        frames.length === 1
          ? [
              { transform: pose, easing },
              { ...frames[0], offset: 1 },
            ]
          : [{ ...frames[0], transform: pose }, ...frames.slice(1)],
        { duration: feedback.durationMs, fill: 'forwards' },
      );
      return;
    }
    const transition = this.element.animate(
      [{ transform: pose }, { transform: frames[0]!.transform }],
      {
        duration: 140,
        easing: 'ease-out',
        fill: 'forwards',
      },
    );
    this.animation = transition;
    transition.onfinish = () => {
      if (this.animation !== transition) return;
      transition.cancel();
      this.element.style.transform = '';
      this.animation = feedback
        ? this.element.animate(frames, {
            duration: feedback.durationMs,
            iterations: Infinity,
          })
        : undefined;
    };
  }

  dispose(): void {
    if (this.animation) this.animation.onfinish = null;
    this.animation?.cancel();
    this.animation = undefined;
    this.element.style.transform = '';
  }
}
