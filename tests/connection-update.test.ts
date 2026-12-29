import { describe, expect, it } from 'vitest';
import type { ChatLine, ConnectionState } from '../src/contracts/channel';
import type { PanelUpdate, Snapshot } from '../src/contracts/client';
import { connectionUpdate, mergePanelUpdate } from '../src/shared/connection-update';
import { observeState } from '../src/renderer/observe-state';

const line = (id: number): ChatLine => ({
  id: String(id),
  role: id % 2 ? 'user' : 'assistant',
  text: '相同的消息',
});
const state = (messages: ChatLine[]): ConnectionState => ({
  status: 'online',
  busy: false,
  detail: '',
  session: 'current',
  draft: '',
  messages,
});
const panel = (connection: ConnectionState) => ({ connection, visible: true }) as Snapshot;

describe('channel updates for the panel', () => {
  it('keeps the existing rows on status changes, including clearing optional error fields', () => {
    const previous = panel({ ...state([line(1)]), turnError: 'error', context: 'disabled' });
    const patch = connectionUpdate(previous.connection.messages, {
      ...state([line(1)]),
      busy: true,
    });
    expect(patch).not.toHaveProperty('messages');
    const { connection } = mergePanelUpdate(previous, { connection: patch });
    expect(connection.busy).toBe(true);
    expect(connection).not.toHaveProperty('turnError');
    expect(connection).not.toHaveProperty('context');
    expect(connection.messages).toBe(previous.connection.messages);
  });

  it('appends once and drops only the oldest row when the transcript is full', () => {
    const before = Array.from({ length: 100 }, (_, i) => line(i));
    const after = [...before.slice(1), line(100)];
    const update = { connection: connectionUpdate(before, state(after)) };
    expect(update.connection).not.toHaveProperty('messages');
    expect(update.connection.append).toEqual({ line: line(100), count: 100 });
    const next = mergePanelUpdate(panel(state(before)), update);
    expect(next.connection.messages).toEqual(after);
    expect(mergePanelUpdate(next, update).connection.messages).toBe(next.connection.messages);
    expect(before[0]).toEqual(line(0));
  });

  it('replaces rows after edits, reconciliation, history reset and target changes', () => {
    const before = [line(1), line(2), line(3)];
    for (const rows of [
      [],
      [line(1), { ...line(2), text: '新内容' }, line(3)],
      [line(2), line(1), line(3)],
      [line(5), line(6)],
    ]) {
      const patch = connectionUpdate(before, state(rows));
      expect(patch.messages).toEqual(rows);
      expect(
        mergePanelUpdate(panel(state(before)), { connection: patch }).connection.messages,
      ).toEqual(rows);
    }
    expect(connectionUpdate(undefined, state(before)).messages).toEqual(before);
  });

  it('replays different edits in order while a new renderer is reading the initial state', async () => {
    const one = [line(1)],
      two = [...one, line(2)],
      three = [...two, line(3)];
    const snapshot = Promise.resolve(panel(state(one)));
    let latest: Snapshot | undefined;
    const dispose = observeState<Snapshot, PanelUpdate>(
      () => snapshot,
      (update) => {
        update({ connection: connectionUpdate(one, state(two)) });
        update({ connection: connectionUpdate(two, state(three)) });
        update({ visible: false });
        return () => {};
      },
      (value) => {
        latest = value;
      },
      (error) => {
        throw error;
      },
      mergePanelUpdate,
    );
    await snapshot;
    expect(latest?.connection.messages).toEqual(three);
    expect(latest?.visible).toBe(false);
    dispose();
  });
});
