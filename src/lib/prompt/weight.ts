/**
 * Adjusts the emphasis weight inside the innermost unescaped `(...)` group around the caret.
 *
 * `({word}:0.9)` -> `({word})` -> `({word}:1.1)` -> `({word}:1.2)` ...
 * A weight of 1.0 omits `:1` and keeps only the parentheses.
 */

export interface WeightAdjustResult {
  text: string;
  cursor: number;
}

const WEIGHT_SUFFIX = /^([\s\S]+):(-?\d+(?:\.\d+)?)$/;

function isEscaped(text: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i--) backslashes++;
  return backslashes % 2 === 1;
}

/** Finds the innermost unescaped `(...)` pair that contains `cursor` (between `(` and `)` inclusive of edges inside). */
function findEnclosingParens(text: string, cursor: number): { open: number; close: number } | null {
  const stack: number[] = [];
  let best: { open: number; close: number } | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if ((ch === "(" || ch === ")") && isEscaped(text, i)) continue;
    if (ch === "(") {
      stack.push(i);
    } else if (ch === ")" && stack.length > 0) {
      const open = stack.pop()!;
      if (open < cursor && cursor <= i) {
        if (!best || i - open < best.close - best.open) {
          best = { open, close: i };
        }
      }
    }
  }
  return best;
}

/**
 * Steps the weight of the `(...)` emphasis group enclosing `cursor` by `delta * 0.1`.
 * Returns `null` when the caret is not inside a matching `(...)` pair.
 */
export function adjustEmphasisWeight(
  text: string,
  cursor: number,
  delta: 1 | -1,
): WeightAdjustResult | null {
  const parens = findEnclosingParens(text, cursor);
  if (!parens) return null;

  const content = text.slice(parens.open + 1, parens.close);
  if (content.length === 0) return null;

  const match = WEIGHT_SUFFIX.exec(content);
  let body = content;
  let weight = 1;
  if (match) {
    const parsed = Number(match[2]);
    if (Number.isFinite(parsed)) {
      body = match[1];
      weight = parsed;
    }
  }

  const nextTenths = Math.max(0, Math.round(weight * 10) + delta);
  const nextContent = nextTenths === 10 ? body : `${body}:${(nextTenths / 10).toFixed(1)}`;
  if (nextContent === content) return { text, cursor };

  const nextText = text.slice(0, parens.open + 1) + nextContent + text.slice(parens.close);
  const nextClose = parens.open + 1 + nextContent.length;
  const nextCursor = Math.min(cursor, nextClose);
  return { text: nextText, cursor: nextCursor };
}
