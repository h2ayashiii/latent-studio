const pad2 = (n: number) => String(n).padStart(2, "0");
const dateText = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

/** Variables of the folder format (the Rust side checks the same list) */
export const FOLDER_VARIABLES = [
  { name: "date", description: "Date", example: "2026-12-11" },
  { name: "year", description: "Year", example: "2026" },
  { name: "month", description: "Month", example: "12" },
  { name: "day", description: "Day", example: "11" },
] as const;

export const DEFAULT_FOLDER_FORMAT = "Output";

/** Folder for new images below the output folder, in local time: `Output/{date}` → `Output/2026-12-10` */
export function formatFolder(format: string, date: Date): string {
  const vars: Record<string, string> = {
    date: dateText(date),
    year: String(date.getFullYear()),
    month: pad2(date.getMonth() + 1),
    day: pad2(date.getDate()),
  };
  return format
    .trim()
    .replace(/\{(\w+)\}/g, (all, name: string) => vars[name] ?? all)
    .split("/")
    .map((part) => part.trim().replace(/[<>:"\\|?*\u0000-\u001f]/g, "_"))
    .join("/");
}

/** ComfyUI's filename_prefix for new images: `Output/img` */
export function filenamePrefix(date = new Date(), folderFormat = DEFAULT_FOLDER_FORMAT): string {
  return `${formatFolder(folderFormat, date)}/img`;
}

export function checkFolderFormat(format: string): string | null {
  const parts = format.trim().split("/");
  if (parts.some((p) => !p.trim() || p.trim() === "." || p.trim() === "..")) {
    return "Each folder of the folder format needs a name";
  }
  if (format.includes("\\")) return "Separate folders with /";
  return checkBraces(format, FOLDER_VARIABLES.map((v) => v.name), "{date}");
}

/** Variables of the file name format of saved images (the Rust side checks the same list) */
export const NAME_VARIABLES = [
  { name: "seed", description: "Seed", example: "124825529" },
  { name: "model_hash", description: "Model hash (first 10 characters of the SHA256, as A1111's AutoV2)", example: "b899d188a1" },
  { name: "date", description: "Date", example: "2026-12-11" },
  { name: "time", description: "Time (hours-minutes-seconds)", example: "14-03-27" },
  { name: "prompt", description: "Start of the prompt (40 characters, without LoRA tags)", example: "a cat in a garden" },
  { name: "model", description: "Checkpoint file name without the folder and extension", example: "juggernautXL_v9" },
  { name: "width", description: "Width of the image", example: "832" },
  { name: "height", description: "Height of the image", example: "1216" },
] as const;

export const DEFAULT_NAME_FORMAT = "{date}_{time}_{seed}";

export interface NameValues {
  seed: number;
  /** Null when the model's hash is unknown */
  modelHash: string | null;
  date: Date;
  prompt?: string;
  model?: string;
  width?: number;
  height?: number;
}

function checkBraces(format: string, names: readonly string[], example: string): string | null {
  let rest = format.trim();
  for (;;) {
    const open = rest.indexOf("{");
    const close = rest.indexOf("}");
    if (open < 0 && close < 0) return null;
    if (open < 0 || close < open) return `Braces must enclose a variable, like ${example}`;
    const name = rest.slice(open + 1, close);
    if (!names.includes(name)) return `Unknown variable {${name}}`;
    rest = rest.slice(close + 1);
  }
}

/** Problem with a format, or null when it is fine */
export function checkNameFormat(format: string): string | null {
  if (!format.trim()) return "The format is empty";
  return checkBraces(format, NAME_VARIABLES.map((v) => v.name), "{seed}");
}

const PROMPT_NAME_CHARS = 40;

/** The start of a prompt for a file name: no comments, LoRA tags, weights or line breaks */
export function promptForName(prompt: string): string {
  const text = prompt
    .split(/\r?\n/)
    .filter((l) => !/^\s*(#|\/\/)/.test(l))
    .join(" ")
    .replace(/<[^<>]*>/g, " ")
    .replace(/:\s*-?\d+(\.\d+)?\s*\)/g, ")")
    .replace(/[()[\]{}]/g, "")
    .replace(/[\s,]+/g, " ")
    .trim();
  return Array.from(text).slice(0, PROMPT_NAME_CHARS).join("").trim();
}

/** Fills in a file name format. The Rust side replaces characters that file names cannot hold. */
export function formatFileName(format: string, values: NameValues): string {
  const d = values.date;
  const vars: Record<string, string> = {
    seed: String(values.seed),
    model_hash: values.modelHash ?? "unknown",
    date: dateText(d),
    time: `${pad2(d.getHours())}-${pad2(d.getMinutes())}-${pad2(d.getSeconds())}`,
    prompt: promptForName(values.prompt ?? "") || "no-prompt",
    model: (values.model ?? "").replace(/\\/g, "/").split("/").pop()!.replace(/\.[^.]+$/, "") || "unknown",
    width: values.width !== undefined ? String(values.width) : "0",
    height: values.height !== undefined ? String(values.height) : "0",
  };
  return format.trim().replace(/\{(\w+)\}/g, (all, name: string) => vars[name] ?? all);
}
