/**
 * Prompt syntax handled before the text goes to ComfyUI:
 *
 * - `<lora:NAME>`, `<lora:NAME:WEIGHT>`, `<lora:NAME:MODEL_WEIGHT:CLIP_WEIGHT>`
 *   are taken out of the text and become LoraLoader nodes.
 * - Lines starting with `#` or `//` are comments and are dropped.
 * - `<embedding:NAME>` and `<embedding:NAME:WEIGHT>` become ComfyUI's `embedding:NAME` (and
 *   `(embedding:NAME:WEIGHT)`), with the spaces ComfyUI needs around it. The bare form still works.
 * - `(word:1.2)` weights are ComfyUI's own syntax and pass through.
 * - `<wildcard:NAME>` is expanded before this (see wildcards.ts).
 */

export interface LoraRef {
  /** As written, e.g. "SDXL/detail" or "detail.safetensors" */
  name: string;
  modelStrength: number;
  clipStrength: number;
}

export interface PromptIssue {
  severity: "error" | "warning";
  message: string;
}

export interface ParsedPrompt {
  /** Text for CLIPTextEncode: comments and LoRA tags removed */
  text: string;
  loras: LoraRef[];
  /** Names after `embedding:` */
  embeddings: string[];
  issues: PromptIssue[];
}

const LORA_TAG = /<lora:([^<>]*)>/gi;
const EMBEDDING_TAG = /<embedding:([^:<>\n]*)(?::([^<>\n]*))?>/gi;
const COMMENT_LINE = /^\s*(#|\/\/)/;
const EMBEDDING = /(^|[^\w])embedding:([^\s,:()[\]{}<>]+)/gi;
const DEFAULT_STRENGTH = 1;

function parseStrength(raw: string | undefined, fallback: number): number | null {
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw.trim());
  return Number.isFinite(value) ? value : null;
}

/** Tidies separators left behind where tags were removed: "a, , b ," → "a, b" */
function tidyLine(line: string): string {
  return line
    .replace(/[ \t]+/g, " ")
    .replace(/\s*,(\s*,)+/g, ",")
    .replace(/\s+,/g, ",")
    .replace(/^[\s,]+|[\s,]+$/g, "");
}

export function parsePrompt(raw: string): ParsedPrompt {
  const loras: LoraRef[] = [];
  const issues: PromptIssue[] = [];
  const lines: string[] = [];

  for (let line of raw.split(/\r?\n/)) {
    if (COMMENT_LINE.test(line)) continue;
    const hadEmbeddingTag = /<embedding:/i.test(line);
    if (hadEmbeddingTag) {
      line = line.replace(EMBEDDING_TAG, (tag, name: string, weight: string | undefined) => {
        const trimmedName = name.trim();
        if (!trimmedName) {
          issues.push({ severity: "error", message: `Embedding tag without a name: ${tag}` });
          return " ";
        }
        if (weight === undefined) return ` embedding:${trimmedName} `;
        const strength = parseStrength(weight, DEFAULT_STRENGTH);
        if (strength === null) {
          issues.push({ severity: "error", message: `Invalid weight in ${tag}` });
          return " ";
        }
        return ` (embedding:${trimmedName}:${strength}) `;
      });
    }
    const hadTag = LORA_TAG.test(line) || hadEmbeddingTag;
    LORA_TAG.lastIndex = 0;
    const rest = line.replace(LORA_TAG, (tag, body: string) => {
      const [name, model, clip, ...extra] = body.split(":");
      const trimmedName = (name ?? "").trim();
      if (!trimmedName) {
        issues.push({ severity: "error", message: `LoRA tag without a name: ${tag}` });
        return " ";
      }
      if (extra.length > 0) {
        issues.push({ severity: "error", message: `Too many values in ${tag}` });
        return " ";
      }
      const modelStrength = parseStrength(model, DEFAULT_STRENGTH);
      const clipStrength = parseStrength(clip, modelStrength ?? DEFAULT_STRENGTH);
      if (modelStrength === null || clipStrength === null) {
        issues.push({ severity: "error", message: `Invalid weight in ${tag}` });
        return " ";
      }
      loras.push({ name: trimmedName, modelStrength, clipStrength });
      return " ";
    });
    let tidied = hadTag ? tidyLine(rest) : rest;
    // "<embedding:a>,b" must not end up as "embedding:a,b": keep a space after the name
    if (hadEmbeddingTag) tidied = tidied.replace(/(embedding:[^\s,:()<>]+),(?=\S)/gi, "$1, ");
    // A line that held only tags disappears instead of leaving an empty line
    if (hadTag && tidied === "") continue;
    lines.push(tidied);
  }

  const seen = new Set<string>();
  for (const lora of loras) {
    const key = lora.name.toLowerCase();
    if (seen.has(key)) issues.push({ severity: "warning", message: `LoRA used more than once: ${lora.name}` });
    seen.add(key);
  }

  const text = lines.join("\n").trim();
  const embeddings: string[] = [];
  for (const match of text.matchAll(EMBEDDING)) {
    const before = match[1];
    // ComfyUI only recognizes "embedding:" after whitespace, at the start, or at the start of a (weighted) group
    if (before !== "" && !/[\s(]/.test(before)) {
      issues.push({
        severity: "warning",
        message: `"embedding:${match[2]}" needs a space before it to be recognized`,
      });
    }
    embeddings.push(match[2]);
  }

  return { text, loras, embeddings, issues };
}

const MODEL_EXTENSION = /\.(safetensors|ckpt|pt|pth|bin|sft|gguf)$/i;

/** "SDXL\\detail.safetensors" → "sdxl/detail" */
function normalizeName(name: string): string {
  return name.replace(/\\/g, "/").replace(MODEL_EXTENSION, "").toLowerCase();
}

const baseName = (name: string) => normalizeName(name).split("/").pop()!;

export type ResolveResult = { file: string } | { error: string };

/**
 * Finds the file a name refers to: an exact match, then the same path without the
 * extension, then a unique file name in any folder.
 */
export function resolveModelName(name: string, available: string[], kind = "LoRA"): ResolveResult {
  if (available.includes(name)) return { file: name };
  const wanted = normalizeName(name);
  const byPath = available.filter((file) => normalizeName(file) === wanted);
  if (byPath.length === 1) return { file: byPath[0] };

  if (!wanted.includes("/")) {
    const byBase = available.filter((file) => baseName(file) === wanted);
    if (byBase.length === 1) return { file: byBase[0] };
    if (byBase.length > 1) {
      return { error: `${kind} name "${name}" matches several files: ${byBase.join(", ")}. Add the folder.` };
    }
  }
  return { error: `${kind} not found: ${name}` };
}

/** Embedding names from ComfyUI have no extension; compare the same way */
export function embeddingExists(name: string, available: string[]): boolean {
  const wanted = normalizeName(name);
  return available.some((e) => normalizeName(e) === wanted || baseName(e) === wanted);
}
