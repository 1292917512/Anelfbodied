import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type InputHTMLAttributes,
} from 'react';

/** Preview pointer gestures without writing preferences. Keyboard steps commit immediately. */
export function useSliderPreview(
  saved: number,
  min: number,
  max: number,
  preview: (value: number | null) => void,
  commit: (value: number) => void,
  draft?: (value: number) => void,
) {
  const [pending, setPending] = useState<number>();
  const sliding = useRef<number | null>(null);
  const cancelledDrag = useRef(false);
  const current = pending ?? saved;
  const reset = useRef(preview);
  reset.current = preview;
  // A write from another controller supersedes an in-progress, unsaved pointer preview.
  useLayoutEffect(() => {
    if (sliding.current === null) return;
    sliding.current = null;
    cancelledDrag.current = true;
    setPending(undefined);
    reset.current(null);
  }, [saved]);
  useEffect(
    () => () => {
      if (sliding.current !== null) reset.current(null);
    },
    [],
  );
  const finish = (cancelled = false) => {
    const value = sliding.current;
    if (value === null) return;
    sliding.current = null;
    setPending(undefined);
    draft?.(cancelled ? saved : value);
    if (!cancelled && value !== saved) commit(value);
    preview(null);
  };
  const range: InputHTMLAttributes<HTMLInputElement> = {
    className: 'live-range',
    type: 'range',
    min,
    max,
    step: 1,
    value: current,
    'aria-valuetext': current + '%',
    style: { '--scale-progress': ((current - min) / (max - min)) * 100 + '%' } as CSSProperties,
    onPointerDown(event) {
      if (!event.isPrimary || event.button !== 0) return;
      cancelledDrag.current = false;
      sliding.current = current;
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onChange(event) {
      if (cancelledDrag.current) return;
      const next = Number(event.target.value);
      draft?.(next);
      if (sliding.current === null) return commit(next);
      sliding.current = next;
      setPending(next);
      preview(next);
    },
    onPointerUp() {
      cancelledDrag.current = false;
      finish();
    },
    onLostPointerCapture() {
      cancelledDrag.current = false;
      finish();
    },
    onPointerCancel: () => finish(true),
    onBlur: () => finish(),
    onKeyDown(event) {
      if (event.key === 'Escape' && sliding.current !== null) {
        event.preventDefault();
        cancelledDrag.current = true;
        finish(true);
      }
    },
  };
  return { range, current };
}
