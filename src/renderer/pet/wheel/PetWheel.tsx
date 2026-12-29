import { useEffect, useRef } from 'react';
import { Icon } from '../../components/Icon';
import type { WheelPlacement } from './layout';
import type { PanelView } from '../../../contracts/client';
import './wheel.css';

export function PetWheel({
  position,
  busy,
  close,
  talk,
  touch,
  panel,
  stop,
}: {
  position: WheelPlacement;
  busy: boolean;
  close(): void;
  talk(): void;
  touch(): void;
  panel(view: PanelView): void;
  stop(): void;
}) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    window.embodied.focusPet(true);
    root.current
      ?.querySelector<HTMLButtonElement>('[role="menuitem"]')
      ?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const menu = root.current;
    if (menu && !busy && document.activeElement === document.body)
      menu.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus({ preventScroll: true });
  }, [busy]);
  const items = [
    { name: '和桌宠聊天', label: '聊聊', icon: 'chat', run: talk },
    { name: '更换形象', label: '形象', icon: 'skin', run: () => panel('appearance') },
    { name: '连接设置', label: '连接', icon: 'settings', run: () => panel('settings') },
    { name: '停止当前动作', label: '停止', icon: 'stop', run: stop, disabled: !busy },
    { name: '对话记录', label: '记录', icon: 'history', run: () => panel('history') },
    { name: '摸摸桌宠', label: '摸摸', icon: 'touch', run: touch },
  ] as const;
  return (
    <div
      ref={root}
      className="pet-wheel"
      role="menu"
      aria-label="桌宠操作轮盘"
      style={{
        left: position.x,
        top: position.y,
        width: position.diameter,
        height: position.diameter,
      }}
      onKeyDown={(event) => {
        if (event.key === 'Tab') {
          const buttons = [...root.current!.querySelectorAll<HTMLButtonElement>('button:enabled')];
          const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
          event.preventDefault();
          buttons[(index + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length]?.focus();
          return;
        }
        if (!['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'].includes(event.key))
          return;
        event.preventDefault();
        const buttons = [
          ...root.current!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'),
        ];
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next =
          event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? buttons.length - 1
              : (index +
                  (['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : -1) +
                  buttons.length) %
                buttons.length;
        buttons[next]?.focus();
      }}
    >
      <div className="wheel-orbit" aria-hidden="true" />
      {items.map((item, index) => {
        const angle = ((-90 + index * 60) * Math.PI) / 180;
        return (
          <button
            key={item.name}
            role="menuitem"
            aria-label={item.name}
            title={'disabled' in item && item.disabled ? '当前没有进行中的动作' : item.name}
            disabled={'disabled' in item && item.disabled}
            className={'wheel-' + item.icon}
            style={{
              left: 50 + Math.cos(angle) * 34.2 + '%',
              top: 50 + Math.sin(angle) * 34.2 + '%',
              animationDelay: index * 14 + 'ms',
            }}
            onClick={() => {
              item.run();
              if (item.icon !== 'chat') close();
            }}
          >
            <Icon name={item.icon} />
            <span>{item.label}</span>
          </button>
        );
      })}
      <button className="wheel-close" aria-label="收起轮盘" onClick={close} title="收起 · Esc">
        <Icon name="close" />
        <span>收起</span>
      </button>
    </div>
  );
}
