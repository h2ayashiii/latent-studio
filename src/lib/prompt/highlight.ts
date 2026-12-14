/** Splits prompt text into parts for syntax highlighting. Joining the parts gives the text back. */

export type TokenKind = "text" | "comment" | "lora" | "embedding" | "weight" | "paren" | "wildcard" | "choice";

export interface Token {
  text: string;
  kind: TokenKind;
}

const COMMENT_LINE = /^\s*(#|\/\/)/;
// Order matters: the first alternative that matches at a position wins
const INLINE = new RegExp(
  [
    "(<lora:[^<>\\n]*>)", // 1 LoRA tag
    "(<embedding:[^<>\\n]*>)", // 2 embedding tag
    "(<wildcard:[^<>\\n]*>)", // 3 wildcard tag
    "((?:^|(?<=[\\s(,]))embedding:[^\\s,:()[\\]{}<>]+)", // 4 embedding without a tag
    "(__[\\w\\-./ ]+?__)", // 5 wildcard with underscores
    "(\\{[^{}\\n]*\\|[^{}\\n]*\\})", // 6 choices
    "(:\\s*-?\\d+(?:\\.\\d+)?(?=\\s*\\)))", // 7 weight before a closing parenthesis
    "([()[\\]])", // 8 parentheses
  ].join("|"),
  "g",
);
const KINDS: TokenKind[] = ["lora", "embedding", "wildcard", "embedding", "wildcard", "choice", "weight", "paren"];

export function highlightPrompt(text: string): Token[] {
  const tokens: Token[] = [];
  const push = (part: string, kind: TokenKind) => {
    if (!part) return;
    const last = tokens[tokens.length - 1];
    if (last && last.kind === kind) last.text += part;
    else tokens.push({ text: part, kind });
  };
  const lines = text.split("\n");
  lines.forEach((line, index) => {
    if (COMMENT_LINE.test(line)) {
      push(line, "comment");
    } else {
      let pos = 0;
      for (const match of line.matchAll(INLINE)) {
        push(line.slice(pos, match.index), "text");
        const group = match.slice(1).findIndex((g) => g !== undefined);
        push(match[0], KINDS[group]);
        pos = match.index! + match[0].length;
      }
      push(line.slice(pos), "text");
    }
    if (index < lines.length - 1) push("\n", "text");
  });
  return tokens;
}
