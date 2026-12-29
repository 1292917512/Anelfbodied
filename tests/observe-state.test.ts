import { describe, it, expect, vi } from 'vitest';
import { observeState } from '../src/renderer/observe-state';

type State = { messages: string[]; busy: boolean; detail?: string; model: string };
function setup() {
  let resolve!: (state: State) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<State>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  const initial = { promise, resolve, reject };
  const publish = vi.fn<(snapshot: State) => void>();
  const fail = vi.fn();
  const off = vi.fn();
  let update!: (patch: Partial<State>) => void;
  const dispose = observeState<State>(
    () => initial.promise,
    (callback) => {
      update = callback;
      return off;
    },
    publish,
    fail,
  );
  return { initial, publish, fail, off, dispose, update };
}
describe('window state', () => {
  it('keeps changes that arrived while reading and retains untouched model and transcript data', async () => {
    const { initial, publish, update, dispose, off } = setup();
    const messages = ['one'];
    update({ busy: true, model: 'new' });
    update({ busy: false, detail: undefined });
    expect(publish).not.toHaveBeenCalled();
    initial.resolve({ messages, busy: true, model: 'old', detail: 'obsolete' });
    await initial.promise;
    expect(publish).toHaveBeenLastCalledWith({
      messages,
      busy: false,
      model: 'new',
      detail: undefined,
    });
    update({ busy: true });
    expect(publish.mock.calls[1]![0].messages).toBe(messages);
    expect(publish.mock.calls[0]![0].busy).toBe(false);
    dispose();
    expect(off).toHaveBeenCalledOnce();
    update({ detail: 'after unload' });
    expect(publish).toHaveBeenCalledTimes(2);
  });
  it('ignores late bootstrap errors after window teardown', async () => {
    const { initial, dispose, publish, fail } = setup();
    dispose();
    initial.reject(new Error('window unloaded'));
    await initial.promise.catch(() => {});
    expect(publish).not.toHaveBeenCalled();
    expect(fail).not.toHaveBeenCalled();
  });
});
