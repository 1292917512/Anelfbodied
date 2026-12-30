import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { PetEngine, type PetState } from './engine';
import {
  bubblePlacement,
  defaultPlacement,
  fullModelBounds,
  normalizePet,
  petAnchor,
  petDisplaySize,
  visibleModelBounds,
  type Bounds,
} from '../../shared/geometry';
import type { CompanionState, CompanionUpdate, PanelView } from '../../contracts/client';
import { mergeCompanionUpdate } from '../../shared/appearance-update';
import { usePetGestures } from './usePetGestures';
import { useDragTilt } from './useDragTilt';
import { usePointerRegions } from './usePointerRegions';
import { useBehavior } from './useBehavior';
import { observeState } from '../observe-state';
import { PetBubble } from './PetBubble';
import { PetWheel } from './wheel/PetWheel';
import { wheelPosition } from './wheel/layout';
import { SkinSprite } from '../components/SkinSprite';
import { ModelView } from '../components/ModelView';
import type { ModelSession } from '../../model/session';

export function Pet() {
  const [state, setState] = useState<PetState>({
    ...defaultPlacement(),
    face: 'neutral',
    text: '',
    question: '',
    options: [],
    moving: false,
    performing: false,
  });
  const [companion, setCompanion] = useState<CompanionState>({
    status: 'offline',
    detail: '',
    draft: '',
    busy: false,
    active: false,
  });
  const [typing, setTyping] = useState(false);
  const [wheel, setWheel] = useState(false);
  const wheelOrigin = useRef<Bounds | undefined>(undefined);
  const [controlBounds, setControlBounds] = useState<Bounds>(fullModelBounds);
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState('');
  const [size, setSize] = useState({ width: innerWidth, height: innerHeight });
  const engine = useRef<PetEngine | null>(null);
  const model = useRef<ModelSession | undefined>(undefined);
  const lookLayer = useRef<HTMLSpanElement>(null);
  const pointer = usePointerRegions(() => model.current?.hitMask(), companion.visible !== false);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [scalePreview, setScalePreview] = useState<number | null>(null);
  const scale = scalePreview ?? companion.appearance?.scale ?? 1;
  const skin = companion.appearance?.skin;
  const { diameter } = petDisplaySize(size, scale);
  const placementContext = useRef({ size, scale });
  placementContext.current = { size, scale };
  const behavior = useBehavior(
    skin,
    [
      ...(dragging ? ['drag'] : []),
      ...(state.moving ? ['move'] : []),
      ...(!state.performing && (state.text || state.question || companion.draft) ? ['talk'] : []),
      state.face,
    ],
    state.performing,
    pointer.bounds,
    [size.width, size.height, scale].join('/'),
    companion.visible !== false,
  );
  const close = () => {
    setTyping(false);
    setWheel(false);
    window.embodied.focusPet(false);
  };
  const measureControls = () => {
    const bounds = pointer.bounds();
    setControlBounds(bounds);
    return bounds;
  };
  const talk = () => {
    setWheel(false);
    setNotice('');
    if (engine.current?.state.question) {
      window.embodied.focusPet(true);
      pointer.anchor.current
        ?.querySelector<HTMLTextAreaElement>('.bubble-answer textarea')
        ?.focus();
      return;
    }
    if (typing) close();
    else {
      measureControls();
      setTyping(true);
    }
  };
  const touch = () => {
    behavior.trigger('touch');
    window.embodied.interaction('touch');
  };
  const toggleWheel = () => {
    if (wheel) close();
    else {
      const bounds = measureControls();
      const current = engine.current?.state ?? state;
      wheelOrigin.current = visibleModelBounds(
        petAnchor(size, current, scale, current.bounds),
        diameter,
        bounds,
      );
      setTyping(false);
      setWheel(true);
    }
  };
  const gestures = usePetGestures({
    hitTest: pointer.hitTest,
    look: (x, y) => {
      if (behavior.reduced || state.performing) return;
      const eyes = model.current?.look(x, y);
      if (lookLayer.current)
        lookLayer.current.style.rotate = eyes || x === 0 ? '' : (x * 2).toFixed(2) + 'deg';
    },
    bounds: pointer.bounds,
    menu: (feedback = true) => {
      if (feedback && !wheel) behavior.trigger('touch');
      toggleWheel();
    },
    touch,
    talk,
    dragging: (active, cancelled) => {
      if (active && engine.current) {
        const { x, y, bounds } = engine.current.state;
        window.embodied.position({ x, y, bounds });
      }
      window.embodied.interaction(active ? 'drag' : cancelled ? 'drag_cancelled' : 'drop');
      setDragging(active);
      if (active) {
        behavior.clear();
        setTyping(false);
        setWheel(false);
      } else if (!cancelled) behavior.trigger('drop');
    },
    move: (placement) => {
      setControlBounds(placement.bounds);
      engine.current?.move(placement);
    },
  });
  useEffect(() => {
    const preference = matchMedia('(prefers-reduced-motion: reduce)');
    const runtime = new PetEngine(
      setState,
      (id, result) => window.embodied.answer(id, result),
      (action, signal) =>
        model.current?.execute(action, signal) ??
        Promise.resolve({ outcome: 'failed', detail: 'Model is loading' }),
      () => preference.matches,
    );
    engine.current = runtime;
    const resize = () => setSize({ width: innerWidth, height: innerHeight });
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing && !event.defaultPrevented) close();
    };
    const blur = () => {
      setTyping(false);
      setWheel(false);
    };
    window.addEventListener('resize', resize);
    window.addEventListener('keydown', escape);
    window.addEventListener('blur', blur);
    const off = window.embodied.onOrder((order) => {
      if (order.type === 'execute') {
        const bounds = pointer.bounds();
        setControlBounds(bounds);
        if (order.action.action === 'move') {
          const { size, scale } = placementContext.current;
          const anchor = petAnchor(size, runtime.state, scale, runtime.state.bounds);
          runtime.place(normalizePet(size, anchor, scale, bounds));
        }
      }
      runtime.dispatch(order);
    });
    const offResponse = window.embodied.onResponse(({ id, answer }) => {
      if (answer === null) runtime.decline(id);
      else runtime.answer(id, answer);
    });
    const offState = observeState<CompanionState, CompanionUpdate>(
      window.embodied.companion,
      (change) => {
        const offCompanion = window.embodied.onCompanion(change);
        const offDraft = window.embodied.onDraft((draft) => change({ draft }));
        return () => {
          offCompanion();
          offDraft();
        };
      },
      setCompanion,
      () => setNotice('桌宠状态未加载，请重新打开应用'),
      mergeCompanionUpdate,
    );
    const offPreview = window.embodied.onScalePreview(setScalePreview);
    window.embodied.ready();
    return () => {
      window.removeEventListener('resize', resize);
      window.removeEventListener('keydown', escape);
      window.removeEventListener('blur', blur);
      clearTimeout(noticeTimer.current);
      off();
      offState();
      offResponse();
      offPreview();
      runtime.dispose();
    };
  }, []);
  useEffect(() => {
    const visible = companion.visible !== false;
    model.current?.setVisible(visible);
    if (!visible) {
      setTyping(false);
      setWheel(false);
    }
  }, [companion.visible]);
  useEffect(() => {
    model.current?.setVolume(companion.volume ?? 1);
  }, [companion.volume]);
  useEffect(() => {
    model.current?.look(0, 0);
    if (lookLayer.current) lookLayer.current.style.rotate = '';
  }, [behavior.reduced, state.performing, companion.appearance?.revision]);
  useLayoutEffect(() => {
    setControlBounds(fullModelBounds);
    const runtime = engine.current;
    if (runtime) runtime.place({ x: runtime.state.x, y: runtime.state.y, bounds: fullModelBounds });
  }, [companion.appearance?.revision]);
  useLayoutEffect(() => {
    if (companion.placement) {
      setControlBounds(companion.placement.bounds);
      engine.current?.place(companion.placement);
    }
  }, [companion.placement]);
  useEffect(() => {
    if (companion.busy) setControlBounds(pointer.bounds());
  }, [companion.busy]);
  useEffect(() => {
    if (!companion.placement) return;
    const timer = setTimeout(
      () => window.embodied.position({ x: state.x, y: state.y, bounds: state.bounds }),
      100,
    );
    return () => clearTimeout(timer);
  }, [state.x, state.y, state.bounds, companion.placement]);
  const { x, y } = petAnchor(size, state, scale, state.bounds);
  const visible = visibleModelBounds({ x, y }, diameter, controlBounds);
  const tilt = useDragTilt(behavior.tilt, gestures.drag, x, diameter, visible);
  const [occupied, setOccupied] = useState<Bounds>();
  useLayoutEffect(() => {
    const bubble = wheel && pointer.anchor.current?.querySelector<HTMLElement>('.pet-bubble');
    if (!bubble) {
      setOccupied(undefined);
      return;
    }
    const measure = () => {
      const { x, y, width, height } = bubble.getBoundingClientRect();
      setOccupied({ x, y, width, height });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(bubble);
    measure();
    return () => observer.disconnect();
  }, [wheel, state.question, state.text, companion.busy, companion.turnError, size, scale, x, y]);
  const openPanel = (view: PanelView, replyId?: string) => {
    const bounds = measureControls();
    close();
    const current = engine.current?.state ?? state;
    const anchor = petAnchor(size, current, scale, current.bounds);
    window.embodied.position(normalizePet(size, anchor, scale, bounds));
    window.embodied.showPanel(view, replyId);
  };
  return (
    <div
      className="pet-stage"
      ref={pointer.anchor}
      onPointerDownCapture={(event) => {
        if (wheel && (event.target as Element).closest('.pet-bubble')) setWheel(false);
      }}
    >
      <div
        className="pet-anchor"
        style={{ left: x, top: y, width: diameter, height: diameter }}
        data-behavior={behavior.id}
      >
        <PetBubble
          state={state}
          companion={companion}
          open={typing}
          close={close}
          answer={(id, text) => engine.current?.answer(id, text)}
          decline={(id) => engine.current?.decline(id)}
          connect={() => openPanel('settings')}
          history={(replyId) => openPanel('history', replyId)}
          placement={bubblePlacement(size, visible, { x, y, width: diameter, height: diameter })}
        />
        {notice && (
          <div
            className="pet-touch-note"
            role="status"
            style={{
              top: Math.max(8, visible.y - 40) - y,
              left: Math.max(92, Math.min(size.width - 92, visible.x + visible.width / 2)) - x,
            }}
          >
            {notice}
          </div>
        )}
        {behavior.mark && (
          <span
            key={behavior.sequence + behavior.id}
            className="behavior-mark"
            aria-hidden="true"
            style={{
              left: Math.max(5, Math.min(size.width - 32, visible.x + visible.width * 0.9)) - x,
              top: Math.max(5, Math.min(size.height - 30, visible.y + visible.height * 0.04)) - y,
            }}
          >
            {behavior.mark}
          </span>
        )}
        <button
          aria-label="桌宠，单击打开轮盘，双击聊天"
          title="单击轮盘 · 双击聊天 · 拖动移动 · 抚摸头部"
          className={`pet-body ${gestures.pressed ? 'pressed' : ''}`}
          style={{ width: diameter, height: diameter }}
          {...gestures.handlers}
          aria-haspopup="menu"
          aria-expanded={wheel}
        >
          <span className="skin-look" ref={lookLayer}>
            <span className="skin-grip" ref={tilt}>
              <span className="skin-frame" ref={behavior.frame}>
                {skin && companion.appearance ? (
                  <ModelView
                    skin={skin}
                    revision={companion.appearance.revision}
                    behavior={behavior.id}
                    sequence={behavior.sequence}
                    session={(session) => {
                      model.current = session;
                      session?.setVisible(companion.visible !== false);
                      session?.setVolume(companion.volume ?? 1);
                    }}
                    status={(status, detail) =>
                      window.embodied.modelStatus({
                        revision: companion.appearance!.revision,
                        status,
                        detail,
                      })
                    }
                  />
                ) : (
                  <SkinSprite />
                )}
              </span>
            </span>
          </span>
        </button>
      </div>
      {wheel && (
        <PetWheel
          position={wheelPosition(size, wheelOrigin.current ?? visible, occupied)}
          busy={companion.active || companion.busy}
          close={() => {
            setWheel(false);
            window.embodied.focusPet(false);
          }}
          talk={talk}
          touch={touch}
          panel={openPanel}
          stop={() =>
            void window.embodied.stop().catch(() => {
              setNotice('停止未确认，请检查连接');
              clearTimeout(noticeTimer.current);
              noticeTimer.current = setTimeout(() => setNotice(''), 4000);
            })
          }
        />
      )}
    </div>
  );
}
