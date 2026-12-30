export type ReplyPart =
  | { kind: 'text' | 'strong' | 'inline' | 'heading'; text: string }
  | { kind: 'code'; text: string; language: string };

// Only tokenize a small, text-only subset. Never generate HTML or load links from a reply.
// Fall back to the original message if it would create an excessive number of DOM nodes.
const maxParts = 128;

export function replyParts(source: string): ReplyPart[] | undefined {
  if (!/[`*#~]/.test(source)) return;
  const parts: ReplyPart[] = [];
  const plain = (text: string) => {
    if (text) parts.push({ kind: 'text', text });
  };
  const prose = (text: string) => {
    const tokens =
      /^#{1,6}[ \t]+(\S[^\n\r]*)|(?<![\\`])`([^`\r\n]+)`(?!`)|(?<![\\*])\*\*([^*\r\n]+)\*\*(?!\*)/gm;
    let offset = 0;
    for (const token of text.matchAll(tokens)) {
      if (parts.length >= maxParts) return;
      plain(text.slice(offset, token.index));
      const [, title, code, strong] = token;
      if (title) parts.push({ kind: 'heading', text: title });
      else if (code) parts.push({ kind: 'inline', text: code });
      else if (strong) parts.push({ kind: 'strong', text: strong });
      offset = token.index + token[0].length;
    }
    plain(text.slice(offset));
  };
  let offset = 0;
  let open: { fence: string; language: string; from: number; start: number } | undefined;
  for (const line of source.matchAll(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)/gm)) {
    const fence = line[1]!;
    const info = line[2]!.trim();
    const end = line.index + line[0].length;
    const next = end + (source.startsWith('\r\n', end) ? 2 : end < source.length ? 1 : 0);
    if (!open) {
      if (fence[0] === '`' && info.includes('`')) continue;
      open = {
        fence,
        from: line.index,
        language: info.split(/\s/, 1)[0]!.slice(0, 32),
        start: next,
      };
    } else if (!info && fence.startsWith(open.fence)) {
      prose(source.slice(offset, open.from).replace(/\r?\n$/, ''));
      const text = source.slice(open.start, line.index).replace(/\r?\n$/, '');
      parts.push({ kind: 'code', text, language: open.language });
      offset = next;
      open = undefined;
    }
    if (parts.length >= maxParts) return;
  }
  prose(source.slice(offset, open?.from));
  if (open) plain(source.slice(open.from));
  if (parts.length < maxParts && parts.some((part) => part.kind !== 'text')) return parts;
}
