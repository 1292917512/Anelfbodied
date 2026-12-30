import { expect, it } from 'vitest';
import { replyParts } from '../src/shared/reply-text';
import { messagePattern } from '../src/renderer/panel/Message';

it('formats a limited set of reply elements and leaves links and HTML as plain text', () => {
  expect(replyParts('## 示例\n用 **粗体** 和 `命令`，<img src="file:local"> [a](b)')).toEqual([
    { kind: 'heading', text: '示例' },
    { kind: 'text', text: '\n用 ' },
    { kind: 'strong', text: '粗体' },
    { kind: 'text', text: ' 和 ' },
    { kind: 'inline', text: '命令' },
    { kind: 'text', text: '，<img src="file:local"> [a](b)' },
  ]);
  expect(replyParts('普通 #号、\\**符号**、双 ``反引号``')).toBeUndefined();
});

it('preserves code byte for byte except for fence delimiters and their line breaks', () => {
  const example = '  `a`\r\n**x**  \r\n```\r\n\t';
  expect(
    replyParts(
      ['说明', '````js filename', example, '````` ', '~~~', '  ', '', '~~~', '结束'].join('\r\n'),
    ),
  ).toEqual([
    { kind: 'text', text: '说明' },
    { kind: 'code', text: example, language: 'js' },
    { kind: 'code', text: '  \r\n', language: '' },
    { kind: 'text', text: '结束' },
  ]);
});

it('does not lose literal content for unmatched, mismatched or excessive delimiters', () => {
  expect(replyParts('```py\n**raw**\n~~~')).toBeUndefined();
  expect(replyParts('**ok**\n~~~\n`raw`\n~~~ tail')).toEqual([
    { kind: 'strong', text: 'ok' },
    { kind: 'text', text: '\n' },
    { kind: 'text', text: '~~~\n`raw`\n~~~ tail' },
  ]);
  expect(replyParts('`a` '.repeat(4000))).toBeUndefined();
  expect(replyParts('`'.repeat(16000))).toBeUndefined();
});

it('searches literally and preserves positions even after Unicode case expansion', () => {
  expect(messagePattern('')).toBeUndefined();
  const pattern = messagePattern('a.$^[*()+?]{}|\\');
  expect(pattern?.exec('İA.$^[*()+?]{}|\\')?.index).toBe(1);
  expect(pattern?.test('arbitrary')).toBe(false);
});
