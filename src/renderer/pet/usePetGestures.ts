import { useEffect, useRef, useState } from 'react';
import type { PointerEvent, MouseEvent, KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { Bounds, PetPlacement } from '../../shared/geometry';

interface Callbacks {
  hitTest(x: number, y: number): boolean;
  menu(feedback?: boolean): void;
  touch(): void;
  talk(): void;
  dragging(active: boolean, cancelled: boolean): void;
  move(placement: PetPlacement): void;
  look(x: number, y: number): void;
  bounds(): Bounds;
}
export function usePetGestures(callbacks: Callbacks) {
  const [pressed, setPressed] = useState(false);
  const hoverBounds = useRef<Bounds | undefined>(undefined);
  const drag = useRef<{
    x: number;
    y: number;
    offsetX: number;
    offsetY: number;
    moved: boolean;
    releaseCapture(): void;
  } | null>(null);
  const moved = useRef(false);
  const nativeDrag = useRef(false);
  const click = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stroke = useRef({ x: 0, y: 0, time: 0, distance: 0, cooldown: 0 });
  const current = useRef(callbacks);
  current.current = callbacks;
  const resetHover = () => {
    current.current.look(0, 0);
    hoverBounds.current = undefined;
    stroke.current.distance = 0;
    stroke.current.time = 0;
  };
  const release = (cancelled: boolean) => {
    if (!drag.current) return;
    const { moved: dragging, releaseCapture } = drag.current;
    drag.current = null;
    setPressed(false);
    if (cancelled) {
      nativeDrag.current = false;
      releaseCapture();
      moved.current = true;
      clearTimeout(click.current);
    }
    window.embodied.capturePet(false);
    window.embodied.dragPet(null);
    if (dragging) current.current.dragging(false, cancelled);
  };
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      clearTimeout(click.current);
      if (drag.current) {
        event.preventDefault();
        release(true);
      }
    };
    const blur = () => {
      clearTimeout(click.current);
      resetHover();
      release(true);
    };
    const off = window.embodied.onPetDrag((point) => {
      if (point && nativeDrag.current) current.current.move(point);
      else if (!point) {
        nativeDrag.current = false;
        release(true);
      }
    });
    window.addEventListener('blur', blur);
    window.addEventListener('keydown', escape);
    return () => {
      clearTimeout(click.current);
      window.removeEventListener('blur', blur);
      window.removeEventListener('keydown', escape);
      window.embodied.capturePet(false);
      window.embodied.dragPet(null);
      off();
    };
  }, []);
  return {
    pressed,
    drag,
    handlers: {
      onContextMenu(event: MouseEvent<HTMLButtonElement>) {
        event.preventDefault();
        clearTimeout(click.current);
        if (drag.current) return;
        if (current.current.hitTest(event.clientX, event.clientY)) current.current.menu(false);
      },
      onKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
          event.preventDefault();
          clearTimeout(click.current);
          current.current.menu(false);
        }
      },
      onPointerDown(event: PointerEvent<HTMLButtonElement>) {
        if (event.button !== 0 || !event.isPrimary) return;
        if (!current.current.hitTest(event.clientX, event.clientY)) {
          event.preventDefault();
          return;
        }
        clearTimeout(click.current);
        resetHover();
        window.embodied.capturePet(true);
        setPressed(true);
        moved.current = false;
        event.currentTarget.setPointerCapture(event.pointerId);
        const { currentTarget: target, pointerId } = event;
        const rect = event.currentTarget.parentElement!.getBoundingClientRect();
        drag.current = {
          x: event.clientX,
          y: event.clientY,
          offsetX: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
          offsetY: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
          moved: false,
          releaseCapture() {
            if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
          },
        };
      },
      onPointerMove(event: PointerEvent<HTMLButtonElement>) {
        if (!event.isPrimary) return;
        if (!drag.current && !current.current.hitTest(event.clientX, event.clientY)) {
          resetHover();
          return;
        }
        if (!drag.current) {
          const rect = event.currentTarget.getBoundingClientRect();
          const now = performance.now(),
            previous = stroke.current;
          if (!hoverBounds.current || now - previous.time > 180)
            hoverBounds.current = current.current.bounds();
          const bounds = hoverBounds.current;
          const width = Math.max(1, bounds.width * rect.width);
          const height = Math.max(1, bounds.height * rect.height);
          const x = (event.clientX - rect.left - rect.width * bounds.x) / width;
          const y = (event.clientY - rect.top - rect.height * bounds.y) / height;
          current.current.look(
            Math.min(1, Math.max(-1, 2 * x - 1)),
            Math.min(1, Math.max(-1, 0.8 - 2 * y)),
          );
          const distance = Math.hypot(event.clientX - previous.x, event.clientY - previous.y);
          const nearHead = y < 0.6;
          previous.distance =
            nearHead && now - previous.time < 180
              ? previous.distance + Math.min(distance, width * 0.15)
              : 0;
          Object.assign(previous, { x: event.clientX, y: event.clientY, time: now });
          if (previous.distance > Math.max(36, width * 0.8) && now > previous.cooldown) {
            previous.distance = 0;
            previous.cooldown = now + 2200;
            current.current.touch();
          }
          return;
        }
        window.embodied.capturePet(true);
        if (
          !drag.current.moved &&
          Math.hypot(event.clientX - drag.current.x, event.clientY - drag.current.y) > 5
        ) {
          drag.current.moved = true;
          moved.current = true;
          clearTimeout(click.current);
          current.current.dragging(true, false);
          nativeDrag.current = true;
          window.embodied.dragPet({
            grab: { x: drag.current.offsetX, y: drag.current.offsetY },
            bounds: current.current.bounds(),
          });
        }
      },
      onPointerUp(event: PointerEvent<HTMLButtonElement>) {
        if (event.button === 0) release(false);
      },
      onPointerCancel() {
        release(true);
      },
      onLostPointerCapture() {
        if (drag.current) release(true);
      },
      onPointerLeave() {
        resetHover();
      },
      onClick(event: MouseEvent<HTMLButtonElement>) {
        if (event.detail !== 0 && !current.current.hitTest(event.clientX, event.clientY)) return;
        if (moved.current && event.detail !== 0) return;
        clearTimeout(click.current);
        if (event.detail === 0) current.current.menu();
        else if (event.detail === 1) click.current = setTimeout(() => current.current.menu(), 280);
      },
      onDoubleClick(event: MouseEvent<HTMLButtonElement>) {
        clearTimeout(click.current);
        if (!moved.current && current.current.hitTest(event.clientX, event.clientY))
          current.current.talk();
      },
    },
  };
}
