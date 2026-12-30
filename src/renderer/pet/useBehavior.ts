import { useEffect, useRef, useState } from 'react';
import { behaviors } from '../../composition/behaviors';
import type { Skin } from '../../model/schema';
import { BehaviorFeedback } from './feedback';
import type { Bounds } from '../../shared/geometry';

/** Adapts behavior signals to model bindings and optional DOM feedback. */
export function useBehavior(
  skin: Skin | undefined,
  signals: string[],
  performing: boolean,
  measure: () => Bounds,
  layout: string,
  visible: boolean,
) {
  const [pulse, setPulse] = useState({ id: '', sequence: 0 });
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const frame = useRef<HTMLSpanElement>(null);
  const player = useRef<BehaviorFeedback | undefined>(undefined);
  const [reduced, setReduced] = useState(
    () => matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  useEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduced(media.matches);
    media.addEventListener('change', update);
    update();
    return () => media.removeEventListener('change', update);
  }, []);
  const behavior = behaviors.resolve({ signals: new Set([...signals, pulse.id]) });
  const bound = skin?.bindings[behavior?.id ?? 'idle'];
  const action = skin?.actions.find((action) => action.name === bound);
  const feedback = behavior?.feedback;
  const suppressed = performing || bound === '' || (action && action.kind !== 'pose');
  useEffect(() => {
    if (!visible || !frame.current) {
      player.current?.dispose();
      return;
    }
    player.current ??= new BehaviorFeedback(frame.current);
    player.current.play(
      suppressed ? undefined : feedback,
      reduced,
      behavior?.id === 'drag' || behavior?.id === 'move' ? undefined : measure,
    );
  }, [feedback, suppressed, pulse.sequence, reduced, layout, visible]);
  useEffect(() => () => player.current?.dispose(), []);
  useEffect(() => {
    setPulse({ id: '', sequence: 0 });
    return () => clearTimeout(timer.current);
  }, [skin?.id, visible]);
  return {
    frame,
    reduced,
    tilt: visible && !reduced && !suppressed && behavior?.id === 'drag',
    id: behavior?.id ?? 'idle',
    mark: !performing && bound !== '' ? feedback?.mark : undefined,
    sequence: behavior?.id === pulse.id ? pulse.sequence : 0,
    clear() {
      clearTimeout(timer.current);
      setPulse((previous) => ({ ...previous, id: '' }));
    },
    trigger(id: string) {
      const preset = behaviors.get(id);
      if (!preset) return;
      clearTimeout(timer.current);
      const action = skin?.actions.find((entry) => entry.name === skin.bindings[id]);
      setPulse((previous) => ({ id, sequence: previous.sequence + 1 }));
      const duration =
        action && action.kind !== 'pose'
          ? (action.durationMs ?? 1000)
          : (preset.feedback?.durationMs ?? 1000);
      timer.current = setTimeout(
        () => setPulse((previous) => ({ ...previous, id: '' })),
        Math.min(120000, Math.max(100, duration)),
      );
    },
  };
}
