import type { WebContents, IpcMainEvent } from 'electron';
import { z } from 'zod';
import type { ComposerEdit } from '../contracts/client';

const editSchema = z
  .object({
    conversationKey: z.uuid(),
    editId: z.uuid(),
    text: z.string().max(16000),
  })
  .strict();

/** In-memory only. Never include unsent text in snapshots, history, context or MCP. */
export function messageComposer(
  windows: WebContents[],
  key: () => string | undefined,
  kind: 'message' | 'answer' = 'message',
) {
  const channel = kind === 'answer' ? 'app:answer-composer' : 'app:composer';
  let draft: ComposerEdit | undefined;
  const watching = new Set<WebContents>();
  for (const contents of windows) {
    const remove = () => watching.delete(contents);
    contents.on('did-start-loading', remove);
    contents.once('destroyed', remove);
  }
  const allowed = ({ sender, senderFrame }: IpcMainEvent) =>
    windows.includes(sender) && senderFrame === sender.mainFrame;
  const publish = (next: ComposerEdit) => {
    draft = next;
    for (const contents of watching) contents.send(channel, next);
  };
  return {
    resetTarget() {
      if (draft?.conversationKey !== key()) draft = undefined;
    },
    watch(event: IpcMainEvent, enabled: unknown) {
      if (!allowed(event)) return;
      if (enabled !== true) {
        watching.delete(event.sender);
        return;
      }
      watching.add(event.sender);
      if (draft && draft.conversationKey === key()) event.sender.send(channel, draft);
    },
    edit(event: IpcMainEvent, input: unknown) {
      if (!allowed(event)) return;
      const parsed = editSchema.safeParse(input);
      if (
        parsed.success &&
        parsed.data.conversationKey === key() &&
        (kind !== 'answer' || parsed.data.text.length <= 4000)
      )
        publish(parsed.data);
    },
    async submit(id: string, text: string, send: () => Promise<boolean>) {
      const submitted = draft;
      if (
        !submitted ||
        submitted.conversationKey !== key() ||
        submitted.editId !== id ||
        submitted.text !== text
      )
        throw new Error('草稿已在另一处更新，请确认内容后再发送');
      if (!(await send())) return false;
      // A new edit can have identical text, especially during a slow acknowledgement.
      if (draft !== submitted || submitted.conversationKey !== key()) return false;
      publish({ ...submitted, text: '' });
      return true;
    },
  };
}
