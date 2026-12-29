import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { ComposerEdit } from '../contracts/client';

/** A shared but ephemeral draft, scoped to a conversation or a single question. */
function useDraft(key: string | undefined, active: boolean, kind: 'message' | 'answer') {
  const [edit, setEdit] = useState<ComposerEdit>();
  const local = useRef<ComposerEdit | undefined>(undefined);
  const pending = useRef('');
  const current = useRef('');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flush = useCallback(() => {
    clearTimeout(timer.current);
    if (local.current) window.embodied.editMessage(local.current, kind);
    local.current = undefined;
  }, [kind]);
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
    }, kind);
    return () => {
      flush();
      off();
      current.current = '';
    };
  }, [key, active, flush, kind]);

  const text = edit && edit.conversationKey === key ? edit.text : '';
  return {
    text,
    flush,
    editId: edit?.editId,
    current,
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
  };
}

export function useAnswerComposer(id: string) {
  const { text, flush, change } = useDraft(id, true, 'answer');
  return { text, flush, change };
}

export function useMessageComposer(key: string | undefined, active: boolean) {
  const { text, flush, change, editId, current } = useDraft(key, active, 'message');
  return {
    text,
    flush,
    change,
    async submit(revision?: string) {
      if (!editId || !text.trim()) return false;
      flush();
      const cleared = await window.embodied.send(text, revision, editId);
      return cleared && current.current === editId;
    },
  };
}
