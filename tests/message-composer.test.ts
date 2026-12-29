import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { IpcMainEvent, WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { messageComposer } from '../src/host/message-composer';

function renderer() {
  const contents = Object.assign(new EventEmitter(), { send: vi.fn(), mainFrame: {} });
  return {
    contents: contents as unknown as WebContents,
    event: { sender: contents, senderFrame: contents.mainFrame } as unknown as IpcMainEvent,
    sent: contents.send,
  };
}

function setup() {
  const pet = renderer(),
    panel = renderer();
  let scope = randomUUID();
  const draft = messageComposer([pet.contents, panel.contents], () => scope);
  const edit = (text = '还没发送') => ({ conversationKey: scope, editId: randomUUID(), text });
  const change = () => {
    scope = randomUUID();
    draft.resetTarget();
  };
  return { draft, pet, panel, edit, change };
}

it('keeps question text private to its live question and rejects stale or oversized drafts', () => {
  const panel = renderer(),
    pet = renderer();
  let scope: string | undefined;
  const answers = messageComposer([panel.contents, pet.contents], () => scope, 'answer');
  answers.watch(panel.event, true);
  expect(panel.sent).not.toHaveBeenCalled();
  scope = randomUUID();
  const edit = { conversationKey: scope, editId: randomUUID(), text: '本次的回答' };
  answers.edit(pet.event, { ...edit, text: 'x'.repeat(4001) });
  expect(panel.sent).not.toHaveBeenCalled();
  answers.edit(pet.event, edit);
  expect(panel.sent).toHaveBeenLastCalledWith('app:answer-composer', edit);
  scope = undefined;
  answers.resetTarget();
  answers.watch(pet.event, true);
  expect(pet.sent).not.toHaveBeenCalled();
  scope = randomUUID();
  answers.edit(panel.event, edit);
  expect(panel.sent).toHaveBeenCalledTimes(1);
});

describe('local conversation draft', () => {
  it('only shares with active editors and restores their state after a reload', () => {
    const { draft, pet, panel, edit } = setup();
    draft.watch(pet.event, true);
    const first = edit();
    draft.edit(pet.event, first);
    expect(pet.sent).toHaveBeenLastCalledWith('app:composer', first);
    expect(panel.sent).not.toHaveBeenCalled();
    draft.watch(panel.event, true);
    expect(panel.sent).toHaveBeenLastCalledWith('app:composer', first);
    panel.contents.emit('did-start-loading');
    const second = edit('新内容');
    draft.edit(pet.event, second);
    expect(panel.sent).toHaveBeenCalledTimes(1);
    draft.watch(panel.event, true);
    expect(panel.sent).toHaveBeenLastCalledWith('app:composer', second);
    draft.watch(panel.event, false);
    draft.edit(pet.event, edit(''));
    expect(panel.sent).toHaveBeenCalledTimes(2);
  });

  it('ignores stale targets, other frames and oversize edits', async () => {
    const { draft, pet, panel, edit, change } = setup();
    const stale = edit();
    draft.edit(pet.event, stale);
    change();
    draft.watch(panel.event, true);
    draft.edit(pet.event, stale);
    draft.edit(renderer().event, edit());
    draft.edit({ ...pet.event, senderFrame: null }, edit());
    draft.edit(pet.event, edit('很'.repeat(16001)));
    expect(panel.sent).not.toHaveBeenCalled();
    const send = vi.fn();
    await expect(draft.submit(stale.editId, stale.text, send)).rejects.toThrow('草稿');
    expect(send).not.toHaveBeenCalled();
  });

  it('does not clear a later identical edit or a draft whose submission failed', async () => {
    const { draft, pet, panel, edit } = setup();
    draft.watch(panel.event, true);
    const first = edit(),
      second = edit();
    draft.edit(pet.event, first);
    await draft.submit(first.editId, first.text, async () => {
      draft.edit(panel.event, second);
      return true;
    });
    expect(panel.sent).toHaveBeenLastCalledWith('app:composer', second);
    await expect(
      draft.submit(second.editId, second.text, async () => {
        throw Error('offline');
      }),
    ).rejects.toThrow('offline');
    expect(panel.sent).toHaveBeenLastCalledWith('app:composer', second);
    expect(await draft.submit(second.editId, second.text, async () => false)).toBe(false);
    expect(panel.sent).toHaveBeenLastCalledWith('app:composer', second);
    expect(await draft.submit(second.editId, second.text, async () => true)).toBe(true);
    expect(panel.sent).toHaveBeenLastCalledWith('app:composer', { ...second, text: '' });
  });
});
