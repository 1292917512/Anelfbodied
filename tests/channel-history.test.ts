import { expect, it } from 'vitest';
import { historyCursor, mergeHistory } from '../src/integrations/anelf/history';

it('keeps overlapping history in order without merging repeated text into an older row', () => {
  const prior = [
    { id: 'history-10', role: 'user', text: '相同内容' },
    { id: 'history-11', role: 'assistant', text: '回答' },
    { id: 'local', role: 'user', text: '相同内容' },
  ];
  const overlap = [{ id: 11, role: 'assistant', content: '回答' }];
  expect(mergeHistory(prior, overlap)).toEqual(prior);
  const result = mergeHistory(prior, [
    ...overlap,
    { id: 12, role: 'user', content: '相同内容' },
    { id: 13, role: 'tool', content: 'private tool result' },
    { id: 14, role: 'assistant', content: '新回答' },
  ]);
  expect(result.map((item) => item.id)).toEqual([
    'history-10',
    'history-11',
    'history-12',
    'history-14',
  ]);
  expect(historyCursor(result)).toBe(14);
  expect(historyCursor([])).toBeUndefined();
});
