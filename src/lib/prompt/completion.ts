/** What to suggest at the caret of a prompt editor */

import { formatCount, MIN_TAG_QUERY, searchTags, tagInsertText, type TagDictionaryData, type TagMatch } from "./tags";

export interface CompletionItem {
  label: string;
  detail?: string;
  /** Text that replaces [from, to) */
  insert: string;
}

export interface CompletionContext {
  items: CompletionItem[];
  from: number;
  to: number;
}

export interface CompletionSources {
  loras: string[];
  embeddings: string[];
  /** Wildcard file names ("name" or "folder/name") */
  wildcards?: string[];
  /** Word suggestions from the Tags folder */
  tags?: TagDictionaryData | null;
}

/** Tags that load something outside the prompt: `<kind:name>` */
const TAG_KINDS = [
  { kind: "lora", detail: "LoRA from the models folder" },
  { kind: "embedding", detail: "Embedding from the models folder" },
  { kind: "wildcard", detail: "Random line of a wildcard file" },
];

/** Hard prompt delimiters that always start a new tag word (even without a following space) */
const TAG_BREAKS = new Set([",", "\n", "\r", "|", "{", "}", "<", ">", "[", "]", ":", ";", "\"", "、", "。"]);
/** Any non-letter, non-number, non-underscore, non-whitespace symbol; breaks when followed by whitespace (e.g. ". ") */
const SYMBOL = /[^\p{L}\p{N}_\s]/u;
/** Matches `MAX_TAG_LEN` in `src-tauri/src/tags.rs`; longer strings can never match a tag */
const MAX_TAG_QUERY_LEN = 100;

const MODEL_EXTENSION = /\.(safetensors|ckpt|pt|pth|bin|sft|gguf)$/i;
const MAX_ITEMS = 50;

/** "SDXL\\detail.safetensors" → "SDXL/detail" (what goes into the tag) */
export const loraTagName = (file: string) => file.replace(/\\/g, "/").replace(MODEL_EXTENSION, "");

function rank(names: string[], query: string): string[] {
  const q = query.toLowerCase();
  const scored = names
    .map((name) => {
      const lower = name.toLowerCase();
      const base = lower.split("/").pop()!;
      const score = base.startsWith(q) ? 0 : lower.startsWith(q) ? 1 : lower.includes(q) ? 2 : -1;
      return { name, score };
    })
    .filter((s) => s.score >= 0);
  scored.sort((a, b) => a.score - b.score || a.name.localeCompare(b.name));
  return scored.slice(0, MAX_ITEMS).map((s) => s.name);
}

function isEscaped(text: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i--) backslashes++;
  return backslashes % 2 === 1;
}

/** Start of the prompt word that ends at `caret` on the current line, without leading spaces */
function wordStart(text: string, caret: number, lineStart: number): number {
  let start = caret;
  while (start > lineStart) {
    const c = text[start - 1];
    if (TAG_BREAKS.has(c)) break;
    const escapedParen = (c === "(" || c === ")") && isEscaped(text, start - 1);
    if ((c === "(" || c === ")") && !escapedParen) break;
    if (start < caret && /\s/.test(text[start]) && !escapedParen && SYMBOL.test(c)) break;
    start--;
  }
  while (start < caret && /\s/.test(text[start])) start++;
  return start;
}

export function tagMatchesToCompletion(matches: TagMatch[], from: number, to: number): CompletionContext | null {
  if (matches.length === 0) return null;
  return {
    from,
    to,
    items: matches.map((m) => {
      const insert = tagInsertText(m.tag);
      const count = formatCount(m.count);
      const detail = m.alias ? `${m.alias.replace(/_/g, " ")}${count ? ` · ${count}` : ""}` : count;
      return { label: m.tag.replace(/_/g, " "), detail: detail || undefined, insert };
    }),
  };
}

/** Word being typed at `caret` when it is not inside `<...>` or a special syntax */
export function getTagWordQuery(text: string, caret: number): { from: number; to: number; query: string } | null {
  const lineStart = text.lastIndexOf("\n", caret - 1) + 1;
  const lineBefore = text.slice(lineStart, caret);
  if (/^\s*(#|\/\/)/.test(lineBefore)) return null;
  if (/<(?:lora|embedding|wildcard):[^<>\n]*$/i.test(lineBefore) || /<[a-z]*$/i.test(lineBefore)) return null;
  if (/(?:^|[\s(])embedding:[^\s,:()<>]*$/i.test(lineBefore)) return null;
  const start = wordStart(text, caret, lineStart);
  const word = text.slice(start, caret);
  if (word.length < MIN_TAG_QUERY || word.length > MAX_TAG_QUERY_LEN || word.startsWith("__") || /^[\d.\s-]+$/.test(word)) {
    return null;
  }
  return { from: start, to: caret, query: word };
}

function tagCompletions(text: string, caret: number, data: TagDictionaryData): CompletionContext | null {
  const q = getTagWordQuery(text, caret);
  if (!q) return null;
  return tagMatchesToCompletion(searchTags(data, q.query), q.from, q.to);
}

export function getCompletions(text: string, caret: number, sources: CompletionSources): CompletionContext | null {
  const before = text.slice(0, caret);

  const lora = /<lora:([^:<>\n]*)$/i.exec(before);
  if (lora) {
    const query = lora[1];
    // Replace up to the end of a name already typed after the caret
    const after = /^[^:<>\s]*/.exec(text.slice(caret))![0];
    const closes = text.slice(caret + after.length).startsWith(">") || text.slice(caret + after.length).startsWith(":");
    const names = rank(sources.loras.map(loraTagName), query);
    return {
      from: caret - query.length,
      to: caret + after.length,
      items: names.map((name) => ({
        label: name.split("/").pop()!,
        detail: name.includes("/") ? name.slice(0, name.lastIndexOf("/")) : undefined,
        insert: closes ? name : `${name}:1>`,
      })),
    };
  }

  const taggedEmbedding = /<embedding:([^:<>\n]*)$/i.exec(before);
  if (taggedEmbedding) {
    const query = taggedEmbedding[1];
    const after = /^[^:<>\s]*/.exec(text.slice(caret))![0];
    const rest = text.slice(caret + after.length);
    const closes = rest.startsWith(">") || rest.startsWith(":");
    const names = rank(sources.embeddings.map((e) => e.replace(/\\/g, "/")), query);
    return {
      from: caret - query.length,
      to: caret + after.length,
      items: names.map((name) => ({ label: name.split("/").pop()!, detail: name.includes("/") ? name.slice(0, name.lastIndexOf("/")) : undefined, insert: closes ? name : `${name}>` })),
    };
  }

  const wildcard = /<wildcard:([^<>\n]*)$/i.exec(before);
  if (wildcard) {
    const query = wildcard[1];
    const after = /^[\w\-./]*/.exec(text.slice(caret))![0];
    const closes = text.slice(caret + after.length).startsWith(">");
    const names = rank(sources.wildcards ?? [], query);
    return {
      from: caret - query.length,
      to: caret + after.length,
      items: names.map((name) => ({ label: name.split("/").pop()!, detail: name.includes("/") ? name.slice(0, name.lastIndexOf("/")) : undefined, insert: closes ? name : `${name}>` })),
    };
  }

  // `<` and the first letters: which kind of tag
  const kind = /<([a-z]*)$/i.exec(before);
  if (kind) {
    const query = kind[1].toLowerCase();
    const after = /^[a-z]*/i.exec(text.slice(caret))![0];
    const hasColon = text.slice(caret + after.length).startsWith(":");
    const items = TAG_KINDS.filter((k) => k.kind.startsWith(query)).map((k) => ({
      label: `<${k.kind}:`,
      detail: k.detail,
      insert: `<${k.kind}${hasColon ? "" : ":"}`,
    }));
    return items.length === 0 ? null : { from: caret - query.length - 1, to: caret + after.length, items };
  }

  const embedding = /(?:^|[\s(])embedding:([^\s,:()<>]*)$/i.exec(before);
  if (embedding) {
    const query = embedding[1];
    const after = /^[^\s,:()<>]*/.exec(text.slice(caret))![0];
    const names = rank(sources.embeddings.map((e) => e.replace(/\\/g, "/")), query);
    return {
      from: caret - query.length,
      to: caret + after.length,
      items: names.map((name) => ({ label: name, insert: name })),
    };
  }
  return sources.tags ? tagCompletions(text, caret, sources.tags) : null;
}
