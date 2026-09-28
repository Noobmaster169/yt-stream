export interface Marked {
  before: string;
  hit: string;
  after: string;
}

// A transcript line's prefix in the rendered window (backend/src/pipeline/window.ts renderLine).
const LINE_PREFIX = /^\[\d{2,}:\d{2} [^\]]*\] /gm;

/**
 * Where a quote sits in a text, with only whitespace forgiven on either side, so the drawer
 * marks exactly what the backend's evidence check matched (pipeline/evidence.ts: last occurrence
 * wins). The backend joins line texts without their `[mm:ss S3] ` prefixes, so a prefix counts
 * as whitespace here too, and a quote that runs across two lines is still found.
 */
export function markQuote(text: string, quote: string): Marked | null {
  const needle = quote.replace(/\s+/g, " ").trim();
  if (needle === "") return null;
  const skip = new Uint8Array(text.length);
  for (const match of text.matchAll(LINE_PREFIX)) skip.fill(1, match.index, match.index + match[0].length);
  // Walk the text once, collapsing whitespace runs, and remember where each kept character came from.
  let collapsed = "";
  const origin: number[] = [];
  let pendingSpace = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (skip[i] === 1 || /\s/.test(char)) {
      pendingSpace = collapsed.length > 0;
      continue;
    }
    if (pendingSpace) {
      collapsed += " ";
      origin.push(i - 1);
      pendingSpace = false;
    }
    collapsed += char;
    origin.push(i);
  }
  const at = collapsed.lastIndexOf(needle);
  if (at === -1) return null;
  const start = origin[at]!;
  const end = origin[at + needle.length - 1]! + 1;
  return { before: text.slice(0, start), hit: text.slice(start, end), after: text.slice(end) };
}
