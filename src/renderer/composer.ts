import type { KeyboardEvent } from 'react';

/** Let the input method commit its candidate before treating Enter as Send. */
export function submitOnEnter(event: KeyboardEvent<HTMLTextAreaElement>, submit: () => void) {
  if (
    event.key !== 'Enter' ||
    event.shiftKey ||
    event.nativeEvent.isComposing ||
    event.keyCode === 229
  )
    return;
  event.preventDefault();
  if (!event.repeat) submit();
}
