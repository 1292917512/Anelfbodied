import { expect, it } from 'vitest';
import { historyCursor, mergeHistory } from '../src/integrations/anelf/history';
import { displayDelta, maskedToken } from '../src/integrations/anelf/guide';

it('masks direct link credentials in history and every possible SSE split including one-character chunks', () => {
  const secret = 'abm_' + 'A-b_'.repeat(10) + 'ab9';
  const text = 'http://192.168.0.8:46188/agent/' + secret + '/mcp';
  const safe = text.replace(secret, maskedToken);
  for (let split = 0; split <= text.length; split++) {
    const a = displayDelta(text.slice(0, split));
    const b = displayDelta(a.held + text.slice(split));
    expect(a.text + b.text).toBe(safe);
    expect(b.held).toBe('');
  }
  let actual = '',
    held = '';
  for (const char of text) {
    const part = displayDelta(held + char, 'another-control-token-for-tests');
    held = part.held;
    actual += part.text;
    expect(actual).not.toContain('abm_');
  }
  expect(actual).toBe(safe);
  expect(mergeHistory([], [{ id: 8, role: 'assistant', content: text }])[0]?.text).toBe(safe);
});

it('masks echoed local credentials before merging history and at every streaming split', () => {
  const token = 'acac' + '123abcd'.repeat(8);
  for (let split = 0; split <= token.length; split++) {
    const first = displayDelta('返回 ' + token.slice(0, split), token);
    const next = displayDelta(first.held + token.slice(split) + ' / ' + token + ' / ac', token);
    const end = displayDelta(next.held + 'tion', token);
    expect(first.text + next.text + end.text).toBe(
      '返回 ' + maskedToken + ' / ' + maskedToken + ' / action',
    );
    expect(end.held).toBe('');
  }
  const merged = mergeHistory(
    [{ id: 'local', role: 'assistant', text: '已收到 ' + maskedToken }],
    [{ id: 7, role: 'assistant', content: '已收到 ' + token }],
    token,
  );
  expect(merged).toEqual([{ id: 'history-7', role: 'assistant', text: '已收到 ' + maskedToken }]);
});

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
