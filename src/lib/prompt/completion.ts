/** What to suggest at the caret of a prompt editor */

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
}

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
  return null;
}
