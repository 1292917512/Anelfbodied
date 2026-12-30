import type { RefObject } from 'react';
import type { PanelView } from '../../contracts/client';
import { Icon } from '../components/Icon';

export const pages = [
  {
    id: 'history',
    icon: 'chat',
    short: '对话',
    label: '对话记录',
    tip: 'Enter 发送，Shift+Enter 换行',
  },
  {
    id: 'receipts',
    icon: 'history',
    short: '回执',
    label: '执行回执',
    tip: '查看进度，单独停止一组动作',
  },
  {
    id: 'settings',
    icon: 'settings',
    short: '连接',
    label: '连接设置',
    tip: '连接 Anelf 频道或复制 MCP 配置',
  },
  {
    id: 'appearance',
    icon: 'skin',
    short: '形象',
    label: '更换形象',
    tip: '调大小、换模型、自定义动作',
  },
] as const;

export function PanelGuide({
  dialog,
  navigate,
}: {
  dialog: RefObject<HTMLDialogElement | null>;
  navigate(view: PanelView): void;
}) {
  return (
    <dialog
      ref={dialog}
      className="panel-guide"
      aria-labelledby="guide-heading"
      onKeyDown={(event) => {
        if (event.key === 'F1' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          if (!event.repeat) dialog.current?.close();
        }
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) dialog.current?.close();
      }}
    >
      <div className="guide-body">
        <header>
          <h2 id="guide-heading">操作指南</h2>
          <button
            className="icon-button"
            aria-label="关闭操作指南"
            title="关闭 · Esc"
            onClick={() => dialog.current?.close()}
          >
            <Icon name="close" />
          </button>
        </header>
        <div className="detail-scroll">
          <div className="guide-gestures">
            <p>
              <b>单击</b>桌宠打开轮盘，<b>双击</b>在它身边聊天。
            </p>
            <p>按住拖动可跨屏移动，来回摸头会有回应。</p>
            <p>找不到桌宠时，从系统托盘重置位置。</p>
          </div>
          {pages.map(({ id, icon, short, tip }, i) => (
            <button key={id} className="guide-link" onClick={() => navigate(id)}>
              <Icon name={icon} />
              <span>
                <strong>{short}</strong>
                <small>{tip}</small>
              </span>
              <kbd>Ctrl+{i + 1}</kbd>
              <Icon name="right" />
            </button>
          ))}
          <p className="guide-keys">
            <kbd>Ctrl+F</kbd> 搜索对话或回执 <kbd>Esc</kbd> 返回
          </p>
        </div>
      </div>
    </dialog>
  );
}
