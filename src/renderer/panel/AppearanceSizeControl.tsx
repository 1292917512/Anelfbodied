import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { petSize } from '../../shared/pet-size';
import { petDisplaySize, type Size } from '../../shared/geometry';

export function AppearanceSizeControl({
  scale,
  viewport,
  change,
}: {
  scale: number;
  viewport: Size;
  change(scale: number): void;
}) {
  const [preview, setPreview] = useState<number>();
  const sliding = useRef<number | null>(null);
  const cancelledDrag = useRef(false);
  const saved = Math.round(scale * 100);
  const percent = preview ?? saved;
  const [draft, setDraft] = useState(String(saved));
  const inputId = useId();
  const min = petSize.minScale * 100,
    max = petSize.maxScale * 100;
  const { diameter, requested, limited } = petDisplaySize(viewport, percent / 100);
  const value = Number(draft);
  const valid = draft.trim() !== '' && Number.isFinite(value) && value >= min && value <= max;
  useEffect(() => setDraft(String(saved)), [saved]);
  useEffect(
    () => () => {
      if (sliding.current !== null) window.embodied.previewScale(null);
    },
    [],
  );
  const apply = (value: number) => {
    setDraft(String(value));
    if (value !== saved) change(value / 100);
  };
  const finish = (cancelled = false) => {
    const pending = sliding.current;
    if (pending === null) return;
    sliding.current = null;
    setPreview(undefined);
    apply(cancelled ? saved : pending);
    window.embodied.previewScale(null);
  };
  const commit = () => {
    if (valid) apply(Math.round(value));
  };
  return (
    <div className="appearance-size">
      <div className="size-heading">
        <label htmlFor={inputId}>桌宠大小</label>
        <div className="size-value">
          <input
            id={inputId}
            aria-label="桌宠大小百分比"
            type="number"
            inputMode="decimal"
            min={min}
            max={max}
            step="1"
            value={draft}
            aria-invalid={!valid}
            aria-describedby={`${inputId}-help`}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur();
              if (event.key === 'Escape') {
                setDraft(String(percent));
                event.preventDefault();
                event.stopPropagation();
                event.currentTarget.select();
              }
            }}
          />
          <span>%</span>
        </div>
      </div>
      <input
        aria-label="桌宠大小"
        type="range"
        min={min}
        max={max}
        step="1"
        value={percent}
        aria-valuetext={percent + '%'}
        style={{ '--scale-progress': ((percent - min) / (max - min)) * 100 + '%' } as CSSProperties}
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0) return;
          cancelledDrag.current = false;
          sliding.current = percent;
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onChange={(event) => {
          const next = Number(event.target.value);
          if (cancelledDrag.current) return;
          if (sliding.current === null) return apply(next);
          sliding.current = next;
          setPreview(next);
          setDraft(String(next));
          window.embodied.previewScale(next / 100);
        }}
        onPointerUp={() => {
          cancelledDrag.current = false;
          finish();
        }}
        onLostPointerCapture={() => {
          cancelledDrag.current = false;
          finish();
        }}
        onPointerCancel={() => finish(true)}
        onBlur={() => finish()}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && sliding.current !== null) {
            event.preventDefault();
            cancelledDrag.current = true;
            finish(true);
          }
        }}
      />
      <div className="size-presets">
        {[100, 200, 300, 500].map((value) => (
          <button
            key={value}
            aria-label={`设为 ${value}%`}
            aria-pressed={percent === value}
            onClick={() => apply(value)}
          >
            {value}%
          </button>
        ))}
      </div>
      <p id={`${inputId}-help`} className="hint" role="status">
        {!valid
          ? `请输入 ${min}–${max} 之间的数值，按回车应用。`
          : limited
            ? `当前屏幕适配为 ${Math.round(diameter)} 像素，保留 ${Math.round(requested)} 像素的尺寸设置。`
            : `桌面显示区域 ${Math.round(diameter)} × ${Math.round(diameter)} 像素，预览图保持固定大小。`}
      </p>
    </div>
  );
}
