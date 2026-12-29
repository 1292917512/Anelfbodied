import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { ComposerEdit } from '../contracts/client';

/** One outgoing draft for both editors. Streamed replies and answers have their own lifetimes. */
export function useMessageComposer(key: string | undefined, active: boolean) {
  const [edit, setEdit] = useState<ComposerEdit>();
  const local = useRef<ComposerEdit | undefined>(undefined);
  const pending = useRef('');
  const current = useRef('');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flush = useCallback(() => {
    clearTimeout(timer.current);
    if (local.current) window.embodied.editMessage(local.current);
    local.current = undefined;
  }, []);
  useLayoutEffect(() => {
    setEdit(undefined);
    pending.current = '';
    if (!active || !key) return;
    const off = window.embodied.onComposer((next) => {
      if (key !== next.conversationKey || (pending.current && pending.current !== next.editId))
        return;
      pending.current = '';
      current.current = next.editId;
      setEdit(next);
    });
    return () => {
      flush();
      off();
      current.current = '';
    };
  }, [key, active, flush]);

  const text = edit && edit.conversationKey === key ? edit.text : '';
  return {
    text,
    flush,
    change(value: string) {
      if (!key) return;
      const next = { text: value, conversationKey: key, editId: crypto.randomUUID() };
      pending.current = next.editId;
      current.current = next.editId;
      local.current = next;
      setEdit(next);
      clearTimeout(timer.current);
      timer.current = setTimeout(flush, 90);
    },
    async submit(revision?: string) {
      if (!edit || !text.trim()) return false;
      flush();
      const cleared = await window.embodied.send(text, revision, edit.editId);
      return cleared && current.current === edit.editId;
    },
  };
}
