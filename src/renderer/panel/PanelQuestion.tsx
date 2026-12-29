import { useRef, useState } from 'react';
import type { PendingQuestion } from '../../contracts/client';
import { Icon } from '../components/Icon';
import { Question, Countdown } from '../pet/Question';

export function PanelQuestion({
  question,
  run,
}: {
  question: PendingQuestion;
  run: (task: () => Promise<unknown>) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [prompt] = useState(() => ({
    id: question.id,
    deadline: performance.now() + Math.max(0, question.expiresAt - Date.now()),
  }));
  const respond = (id: string, answer: string | null) =>
    run(() => window.embodied.respond({ id, answer }));
  const back = () => dialog.current?.close();
  return (
    <>
      <button
        className="pending-question"
        aria-haspopup="dialog"
        aria-label="在面板回答提问"
        onClick={() => {
          const node = dialog.current;
          if (!node) return;
          node.showModal();
          node
            .querySelector<HTMLElement>('.question-confirm button, textarea')
            ?.focus({ preventScroll: true });
        }}
      >
        <Icon name="chat" />
        <span role="status">桌宠在等你回答</span>
        <Countdown deadline={prompt.deadline} />
        去回答 <Icon name="right" />
      </button>
      <dialog
        ref={dialog}
        className="question-dialog"
        aria-label="回答提问"
        onClick={(event) => {
          if (event.target === event.currentTarget) back();
        }}
      >
        <div className="pet-bubble">
          <Question
            prompt={prompt}
            question={question.question}
            options={question.options}
            answer={respond}
            decline={(id) => respond(id, null)}
            back={back}
          />
        </div>
      </dialog>
    </>
  );
}
