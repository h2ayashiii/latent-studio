import { useCallback, useEffect, useMemo, useState } from "react";
import { convertFileSrc, invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  ADDON_LABELS,
  createDefaultParams,
  normalizeAddon,
  normalizeStepModule,
  SAMPLERS,
  SCHEDULERS,
  STEP_MODULE_LABELS,
} from "../defaults";
import type { Addon, GeneratedImage, GenerationParams, InputImage, PromptStyle, ProjectKind, StepModule } from "../types";
import type { ImageRef } from "./comfy/client";

/**
 * Generated images (src-tauri/src/gallery). The gallery is ComfyUI's output folder itself, so the
 * app's own ComfyUI writes each image once and the app does not copy it.
 */

/** The PNG text chunk this app adds to every image it generates (ComfyUI's extra_pnginfo) */
export const METADATA_KEY = "latent-studio";
const METADATA_VERSION = 1;

/** What the Rust side reports for a file in the output folder */
export interface GalleryFile {
  path: string;
  file: string;
  size: number;
  modified: number;
  width: number;
  height: number;
  latentStudio: Record<string, unknown> | null;
  parameters: string | null;
  comfyGraph: boolean;
  comfyTexts: string[];
  /** Settings found in a ComfyUI graph (keys as in GenerationParams) */
  comfyParams?: Record<string, unknown> | null;
  favorite?: boolean;
}

interface GalleryList {
  dir: string;
  /** Folders below the output folder, `/` separated */
  folders: string[];
  images: GalleryFile[];
}

interface StoreResult {
  image: GalleryFile;
  written: boolean;
}

export type GallerySource = "latentStudio" | "parameters" | "comfyui" | "none";

export interface GalleryItem {
  /** Relative path in the output folder, or a session id for images that are not saved */
  id: string;
  /** Relative path in the output folder (`/` separated); null for images only in this session */
  path: string | null;
  /** Absolute path */
  file: string | null;
  url: string;
  width: number;
  height: number;
  size: number | null;
  createdAt: number;
  kind: ProjectKind | null;
  /** Full parameters, from images made by this app */
  params: GenerationParams | null;
  /** The prompts as sent, when wildcards or choices changed them (this app's images) */
  expanded: { prompt: string; negativePrompt: string } | null;
  /** Parameters read from another tool's text (A1111 style), only what it states */
  recalled: Partial<GenerationParams> | null;
  source: GallerySource;
  prompt: string;
  negativePrompt: string;
  model: string;
  seed: number | null;
  favorite: boolean;
}

/** What is written into the PNG: the parameters without the input image's data */
function imageWithoutData(image: InputImage | null) {
  return image
    ? {
        name: image.name,
        width: image.width,
        height: image.height,
        ...(image.outputPath ? { outputPath: image.outputPath } : {}),
      }
    : null;
}

export function metadataFor(
  kind: ProjectKind,
  params: GenerationParams,
  /** The prompts as sent, when wildcards or choices changed them */
  expanded: { prompt: string; negativePrompt: string } | null = null,
): Record<string, unknown> {
  const addons = params.addons.map((a) => ({
    ...a,
    controlNet: { ...a.controlNet, image: imageWithoutData(a.controlNet.image) },
    ipAdapter: { ...a.ipAdapter, image: imageWithoutData(a.ipAdapter.image) },
  }));
  return {
    version: METADATA_VERSION,
    app: "Latent Studio",
    kind,
    params: { ...params, inputImage: imageWithoutData(params.inputImage), addons },
    ...(expanded ? { expanded } : {}),
  };
}

function savedImage(value: unknown): InputImage | null {
  return isRecord(value) && typeof value.name === "string" ? ({ ...value, url: "" } as InputImage) : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parameters from this app's metadata, filled with defaults for anything missing or malformed */
export function paramsFromMetadata(
  meta: Record<string, unknown>,
): { kind: ProjectKind; params: GenerationParams } | null {
  const kind: ProjectKind = meta.kind === "imageToImage" ? "imageToImage" : "textToImage";
  if (!isRecord(meta.params)) return null;
  const defaults = createDefaultParams(kind);
  const params = { ...defaults } as unknown as Record<string, unknown>;
  for (const [key, fallback] of Object.entries(defaults)) {
    const value = meta.params[key];
    if (value === undefined) continue;
    if (Array.isArray(fallback) ? Array.isArray(value) : typeof value === typeof fallback || fallback === null) {
      params[key] = value;
    }
  }
  params.inputImage = savedImage(meta.params.inputImage);
  const addonTypes = Object.keys(ADDON_LABELS);
  const stepTypes = Object.keys(STEP_MODULE_LABELS);
  params.addons = (params.addons as unknown[])
    .filter((a): a is Addon => isRecord(a) && addonTypes.includes(a.type as string))
    .map((a) => {
      const addon = normalizeAddon(a);
      addon.controlNet.image = savedImage(addon.controlNet.image);
      addon.ipAdapter.image = savedImage(addon.ipAdapter.image);
      return addon;
    });
  params.modules = (params.modules as unknown[])
    .filter((m): m is StepModule => isRecord(m) && stepTypes.includes(m.type as string))
    .map(normalizeStepModule);
  params.styles = (params.styles as unknown[]).filter(
    (st): st is PromptStyle => isRecord(st) && typeof st.prompt === "string" && typeof st.negativePrompt === "string",
  );
  return { kind, params: params as unknown as GenerationParams };
}

const SAMPLER_ALIASES: Record<string, string> = {
  ...Object.fromEntries(
    SAMPLERS.flatMap((s) => [
      [s.label.toLowerCase(), s.value],
      [s.value, s.value],
    ]),
  ),
  // A1111's own names
  "euler a": "euler_ancestral",
  "dpm2": "dpm_2",
  "dpm2 a": "dpm_2_ancestral",
};
const SCHEDULER_ALIASES: Record<string, string> = Object.fromEntries(
  SCHEDULERS.flatMap((s) => [
    [s.label.toLowerCase(), s.value],
    [s.value, s.value],
  ]),
);

/** `Steps: 20, Sampler: DPM++ 2M Karras, Size: 512x768, ...` (values may be quoted) */
function parseSettingsLine(line: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /\s*([\w][\w \-/]*?):\s*("(?:\\.|[^"\\])*"|[^,]*)(?:,|$)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(line)) !== null) {
    if (match[0] === "") break;
    let value = match[2].trim();
    if (value.startsWith('"')) {
      try {
        value = JSON.parse(value) as string;
      } catch {
        value = value.slice(1, -1);
      }
    }
    out[match[1].trim().toLowerCase()] = value;
  }
  return out;
}

/** Reads A1111 / Forge style parameters text. Returns only what the text states. */
export function parseParametersText(text: string): Partial<GenerationParams> {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let settingsIndex = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/^\s*Steps:\s*\d+/.test(lines[i])) {
      settingsIndex = i;
      break;
    }
  }
  const body = settingsIndex >= 0 ? lines.slice(0, settingsIndex) : lines;
  const negIndex = body.findIndex((l) => l.startsWith("Negative prompt:"));
  const prompt = (negIndex >= 0 ? body.slice(0, negIndex) : body).join("\n").trim();
  const negativePrompt =
    negIndex >= 0
      ? [body[negIndex].slice("Negative prompt:".length), ...body.slice(negIndex + 1)].join("\n").trim()
      : "";

  const result: Partial<GenerationParams> = { prompt, negativePrompt };
  if (settingsIndex < 0) return result;
  const s = parseSettingsLine(lines[settingsIndex]);
  const num = (key: string) => {
    const n = Number(s[key]);
    return s[key] !== undefined && Number.isFinite(n) ? n : undefined;
  };
  const steps = num("steps");
  if (steps !== undefined) result.steps = steps;
  const cfg = num("cfg scale");
  if (cfg !== undefined) result.cfg = cfg;
  const seed = num("seed");
  if (seed !== undefined) result.seed = seed;
  const clipSkip = num("clip skip");
  if (clipSkip !== undefined) result.clipSkip = clipSkip;
  const denoise = num("denoising strength");
  if (denoise !== undefined) result.denoise = denoise;
  const size = /^(\d+)x(\d+)$/.exec(s.size ?? "");
  if (size) {
    result.width = Number(size[1]);
    result.height = Number(size[2]);
  }
  if (s.model) result.model = s.model;

  let sampler = (s.sampler ?? "").toLowerCase();
  for (const [suffix, scheduler] of [
    [" karras", "karras"],
    [" exponential", "exponential"],
  ] as const) {
    if (sampler.endsWith(suffix)) {
      sampler = sampler.slice(0, -suffix.length);
      result.scheduler = scheduler;
    }
  }
  if (SAMPLER_ALIASES[sampler]) result.sampler = SAMPLER_ALIASES[sampler];
  const schedule = SCHEDULER_ALIASES[(s["schedule type"] ?? s.scheduler ?? "").toLowerCase()];
  if (schedule) result.scheduler = schedule;
  return result;
}

function absolutePath(dir: string, path: string): string {
  const sep = dir.includes("\\") ? "\\" : "/";
  return `${dir.replace(/[\\/]+$/, "")}${sep}${path.split("/").join(sep)}`;
}

/** Converts what Rust reports into a gallery item */
export function itemFromFile(file: GalleryFile, dir: string | null = null): GalleryItem {
  const base: GalleryItem = {
    id: file.path,
    path: file.path,
    file: file.file,
    url: isTauri() ? convertFileSrc(file.file) : file.file,
    width: file.width,
    height: file.height,
    size: file.size,
    createdAt: file.modified,
    kind: null,
    params: null,
    expanded: null,
    recalled: null,
    source: "none",
    prompt: file.comfyTexts[0] ?? "",
    negativePrompt: file.comfyTexts[1] ?? "",
    model: "",
    seed: null,
    favorite: !!file.favorite,
  };
  const ours = file.latentStudio ? paramsFromMetadata(file.latentStudio) : null;
  if (ours) {
    const { kind, params } = ours;
    // Input images that are in the output folder can be used again; others are not stored
    const reopen = (image: InputImage | null) =>
      image?.outputPath && dir && isTauri()
        ? { ...image, url: convertFileSrc(absolutePath(dir, image.outputPath)) }
        : null;
    params.inputImage = reopen(params.inputImage);
    for (const addon of params.addons) {
      addon.controlNet.image = reopen(addon.controlNet.image);
      addon.ipAdapter.image = reopen(addon.ipAdapter.image);
    }
    const meta = file.latentStudio!;
    const expanded =
      isRecord(meta.expanded) && typeof meta.expanded.prompt === "string" && typeof meta.expanded.negativePrompt === "string"
        ? { prompt: meta.expanded.prompt, negativePrompt: meta.expanded.negativePrompt }
        : null;
    return {
      ...base,
      kind,
      params,
      expanded,
      source: "latentStudio",
      prompt: expanded?.prompt ?? params.prompt,
      negativePrompt: expanded?.negativePrompt ?? params.negativePrompt,
      model: params.model,
      seed: params.seed,
    };
  }
  if (file.parameters) {
    const recalled = parseParametersText(file.parameters);
    return {
      ...base,
      recalled,
      source: "parameters",
      prompt: recalled.prompt ?? "",
      negativePrompt: recalled.negativePrompt ?? "",
      model: recalled.model ?? "",
      seed: recalled.seed ?? null,
    };
  }
  if (file.comfyGraph) {
    const recalled = file.comfyParams ? paramsFromGraph(file.comfyParams) : null;
    return {
      ...base,
      recalled: recalled && Object.keys(recalled).length > 0 ? recalled : null,
      source: "comfyui",
      prompt: recalled?.prompt ?? base.prompt,
      negativePrompt: recalled?.negativePrompt ?? base.negativePrompt,
      model: recalled?.model ?? "",
      seed: recalled?.seed ?? null,
    };
  }
  return { ...base, source: "none" };
}

/** What a ComfyUI graph states, as the Rust side found it; values of the wrong type are dropped */
export function paramsFromGraph(found: Record<string, unknown>): Partial<GenerationParams> {
  const out: Record<string, unknown> = {};
  for (const key of ["prompt", "negativePrompt", "model"] as const) {
    if (typeof found[key] === "string") out[key] = found[key];
  }
  for (const key of ["steps", "cfg", "seed", "denoise", "width", "height"] as const) {
    if (typeof found[key] === "number" && Number.isFinite(found[key])) out[key] = found[key];
  }
  if (typeof found.sampler === "string" && SAMPLERS.some((s) => s.value === found.sampler)) out.sampler = found.sampler;
  if (typeof found.scheduler === "string" && SCHEDULERS.some((s) => s.value === found.scheduler)) {
    out.scheduler = found.scheduler;
  }
  return out as Partial<GenerationParams>;
}

/** An image of this session that is not in the output folder (simulated, or saving failed) */
export function itemFromGenerated(image: GeneratedImage): GalleryItem {
  return {
    id: image.id,
    path: null,
    file: null,
    url: image.url,
    width: image.width,
    height: image.height,
    size: null,
    createdAt: image.createdAt,
    kind: image.kind,
    params: image.params,
    expanded: image.expanded ?? null,
    recalled: null,
    source: "latentStudio",
    prompt: image.expanded?.prompt ?? image.params.prompt,
    negativePrompt: image.expanded?.negativePrompt ?? image.params.negativePrompt,
    model: image.params.model,
    seed: image.seed,
    favorite: false,
  };
}

/** Shows a gallery item in the Image Output panel */
export function generatedFromItem(item: GalleryItem, fallback: GenerationParams): GeneratedImage {
  const params = item.params ?? { ...fallback, ...item.recalled };
  return {
    id: `gallery-${item.id}`,
    url: item.url,
    width: item.width,
    height: item.height,
    seed: item.seed ?? params.seed,
    batchIndex: 0,
    kind: item.kind ?? "textToImage",
    createdAt: item.createdAt,
    params,
    galleryPath: item.path ?? undefined,
  };
}

/** The input image to use when an item is sent to image to image */
export function inputImageFromItem(item: GalleryItem): InputImage {
  const name = item.path?.split("/").pop() ?? `seed-${item.seed ?? 0}.png`;
  return {
    name,
    url: item.url,
    width: item.width,
    height: item.height,
    ...(item.path ? { outputPath: item.path } : {}),
  };
}

/** All words must appear in the prompt, negative prompt, model, seed or file path */
export function filterItems(
  items: GalleryItem[],
  query: string,
  source: GallerySource | "all" = "all",
  favoritesOnly = false,
) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((item) => {
    if (source !== "all" && item.source !== source) return false;
    if (favoritesOnly && !item.favorite) return false;
    if (words.length === 0) return true;
    const text = [item.prompt, item.negativePrompt, item.params?.prompt ?? "", item.model, item.seed ?? "", item.path ?? ""]
      .join("\n")
      .toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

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

const thumbnails = new Map<string, Promise<string | null>>();

export function loadGalleryThumbnail(item: GalleryItem): Promise<string | null> {
  if (!item.path || !isTauri()) return Promise.resolve(item.url);
  const key = `${item.path}|${item.size}|${item.createdAt}`;
  let promise = thumbnails.get(key);
  if (!promise) {
    promise = invoke<string>("gallery_thumbnail", { path: item.path }).catch(() => null);
    thumbnails.set(key, promise);
  }
  return promise;
}

/** Bytes of an image in the output folder */
export async function readGalleryImage(path: string): Promise<Uint8Array> {
  const data = await invoke<ArrayBuffer | number[]>("gallery_read", { path });
  return data instanceof ArrayBuffer ? new Uint8Array(data) : Uint8Array.from(data);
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

/**
 * A1111 style parameters text, which this app also writes into its PNGs so other tools (and
 * Civitai) can read the settings. LoRA tags stay in the prompt, as A1111 writes them.
 */
export function a1111Parameters(
  kind: ProjectKind,
  params: GenerationParams,
  prompts: { prompt: string; negativePrompt: string },
  modelHash: string | null,
): string {
  const noComments = (text: string) =>
    text
      .split(/\r?\n/)
      .filter((l) => !/^\s*(#|\/\/)/.test(l))
      .join("\n")
      .trim();
  const quote = (value: string) => (/[,:"\n]/.test(value) ? JSON.stringify(value) : value);
  const sampler = SAMPLERS.find((s) => s.value === params.sampler)?.label ?? params.sampler;
  const scheduler = SCHEDULERS.find((s) => s.value === params.scheduler)?.label ?? params.scheduler;
  const model = params.model.replace(/\\/g, "/").split("/").pop()!.replace(/\.[^.]+$/, "");
  const settings: [string, string | number][] = [
    ["Steps", params.steps],
    ["Sampler", sampler],
    ["Schedule type", scheduler],
    ["CFG scale", params.cfg],
    ["Seed", params.seed],
    ["Size", `${params.width}x${params.height}`],
  ];
  if (modelHash) settings.push(["Model hash", modelHash]);
  if (model) settings.push(["Model", model]);
  if (kind === "imageToImage") settings.push(["Denoising strength", params.denoise]);
  if (params.clipSkip > 1) settings.push(["Clip skip", params.clipSkip]);
  const hires = params.modules.find((m) => m.enabled && m.type === "hiresFix");
  if (hires) {
    if (kind !== "imageToImage") settings.push(["Denoising strength", hires.hiresFix.denoise]);
    settings.push(["Hires upscale", hires.hiresFix.scale]);
    settings.push(["Hires steps", hires.hiresFix.steps]);
    settings.push([
      "Hires upscaler",
      hires.hiresFix.upscaler === "latent" ? `Latent (${hires.hiresFix.latentMethod})` : hires.hiresFix.upscaler,
    ]);
  }
  const refiner = params.modules.find((m) => m.enabled && m.type === "refiner");
  if (refiner?.refiner.model) {
    settings.push(["Refiner", refiner.refiner.model.replace(/\\/g, "/").split("/").pop()!.replace(/\.[^.]+$/, "")]);
    settings.push(["Refiner switch at", refiner.refiner.switchAt]);
  }
  settings.push(["Version", "Latent Studio"]);
  const negative = noComments(prompts.negativePrompt);
  return [
    noComments(prompts.prompt),
    ...(negative ? [`Negative prompt: ${negative}`] : []),
    settings.map(([k, v]) => `${k}: ${quote(String(v))}`).join(", "),
  ].join("\n");
}

export interface GallerySettings {
  fileNameFormat: string;
  folderFormat: string;
}

/** The output folder (ComfyUI's output, which is the gallery) */
export interface OutputInfo {
  path: string;
  defaultPath: string;
  isDefault: boolean;
}

export interface Gallery {
  available: boolean;
  dir: string | null;
  /** Folders below the output folder, `/` separated */
  folders: string[];
  items: GalleryItem[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  /** Saves an image ComfyUI returned; returns null outside the desktop app */
  store: (ref: ImageRef, data: Uint8Array, name?: string, parameters?: string) => Promise<GalleryItem | null>;
  setFavorite: (items: GalleryItem[], favorite: boolean) => Promise<void>;
  /** Renames saved images; returns how many were renamed */
  rename: (renames: { item: GalleryItem; name: string }[]) => Promise<number>;
  settings: GallerySettings;
  saveSettings: (settings: GallerySettings) => Promise<void>;
  /** The output folder; null outside the desktop app */
  output: OutputInfo | null;
  /** Changes the output folder (null: the default) and reads the list again */
  setOutput: (path: string | null) => Promise<OutputInfo>;
  /** Images of this session that are not saved */
  addSession: (images: GeneratedImage[]) => void;
  remove: (items: GalleryItem[]) => Promise<number>;
  /** Moves saved images to a folder below the output folder ("": the output folder); returns how many moved */
  move: (items: GalleryItem[], folder: string) => Promise<number>;
  createFolder: (path: string) => Promise<string>;
}

export function useGallery(): Gallery {
  const available = isTauri();
  const [dir, setDir] = useState<string | null>(null);
  const [folders, setFolders] = useState<string[]>([]);
  const [files, setFiles] = useState<GalleryItem[]>([]);
  const [session, setSession] = useState<GalleryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!available) return;
    setLoading(true);
    try {
      const list = await invoke<GalleryList>("gallery_list");
      setDir(list.dir);
      setFolders(list.folders ?? []);
      setFiles(list.images.map((f) => itemFromFile(f, list.dir)));
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [available]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Files changed in the output folder (another program, a file manager): read the list again
  useEffect(() => {
    if (!available) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = listen("gallery-changed", () => {
      clearTimeout(timer);
      timer = setTimeout(() => void refresh(), 500);
    });
    return () => {
      clearTimeout(timer);
      void stop.then((f) => f());
    };
  }, [available, refresh]);

  const [settings, setSettings] = useState<GallerySettings>({
    fileNameFormat: DEFAULT_NAME_FORMAT,
    folderFormat: DEFAULT_FOLDER_FORMAT,
  });
  useEffect(() => {
    if (available) {
      void invoke<GallerySettings>("gallery_settings")
        .then((s) => setSettings({ fileNameFormat: s.fileNameFormat, folderFormat: s.folderFormat || DEFAULT_FOLDER_FORMAT }))
        .catch(() => undefined);
    }
  }, [available]);
  const saveSettings = useCallback(
    async (next: GallerySettings) => {
      if (available) await invoke<void>("gallery_save_settings", { settings: next });
      setSettings(next);
    },
    [available],
  );

  const [output, setOutputInfo] = useState<OutputInfo | null>(null);
  useEffect(() => {
    if (available) void invoke<OutputInfo>("gallery_output").then(setOutputInfo).catch(() => undefined);
  }, [available]);
  const setOutput = useCallback(
    async (path: string | null) => {
      const info = await invoke<OutputInfo>("gallery_set_output", { path });
      setOutputInfo(info);
      await refresh();
      return info;
    },
    [refresh],
  );

  const store = useCallback(
    async (ref: ImageRef, data: Uint8Array, name?: string, parameters?: string) => {
      if (!available) return null;
      // The parameters text goes first in the body (it can be long); header values must be ASCII
      const text = parameters ? new TextEncoder().encode(parameters) : new Uint8Array();
      const body = new Uint8Array(text.length + data.length);
      body.set(text, 0);
      body.set(data, text.length);
      const result = await invoke<StoreResult>("gallery_store", body, {
        headers: {
          "x-subfolder": encodeURIComponent(ref.subfolder),
          "x-filename": encodeURIComponent(ref.filename),
          ...(name ? { "x-name": encodeURIComponent(name) } : {}),
          ...(text.length ? { "x-parameters-length": String(text.length) } : {}),
        },
      });
      const item = itemFromFile(result.image, dir);
      setFiles((list) => [item, ...list.filter((i) => i.id !== item.id)]);
      return item;
    },
    [available, dir],
  );

  const setFavorite = useCallback(async (list: GalleryItem[], favorite: boolean) => {
    const paths = new Set(list.flatMap((i) => (i.path ? [i.path] : [])));
    if (paths.size === 0) return;
    await invoke<void>("gallery_set_favorite", { paths: [...paths], favorite });
    setFiles((all) => all.map((i) => (i.path && paths.has(i.path) ? { ...i, favorite } : i)));
  }, []);

  const rename = useCallback(
    async (renames: { item: GalleryItem; name: string }[]) => {
      let count = 0;
      for (const { item, name } of renames) {
        if (!item.path) continue;
        const image = await invoke<GalleryFile>("gallery_rename", { path: item.path, name });
        const next = itemFromFile(image, dir);
        setFiles((all) => all.map((i) => (i.path === item.path ? next : i)));
        if (image.path !== item.path) count++;
      }
      return count;
    },
    [dir],
  );

  const addSession = useCallback((images: GeneratedImage[]) => {
    setSession((list) => [...images.map(itemFromGenerated).reverse(), ...list]);
  }, []);

  const remove = useCallback(
    async (items: GalleryItem[]) => {
      const ids = new Set(items.filter((i) => !i.path).map((i) => i.id));
      setSession((list) => list.filter((i) => !ids.has(i.id)));
      const paths = items.flatMap((i) => (i.path ? [i.path] : []));
      if (paths.length === 0) return ids.size;
      const removed = await invoke<string[]>("gallery_delete", { paths });
      const gone = new Set(removed);
      setFiles((list) => list.filter((i) => !i.path || !gone.has(i.path)));
      return ids.size + removed.length;
    },
    [],
  );

  const move = useCallback(
    async (list: GalleryItem[], folder: string) => {
      const paths = list.flatMap((i) => (i.path ? [i.path] : []));
      if (paths.length === 0) return 0;
      const moved = await invoke<GalleryFile[]>("gallery_move", { paths, folder });
      // The watcher reads the list again too; this updates it at once
      await refresh();
      return moved.length;
    },
    [refresh],
  );

  const createFolder = useCallback(
    async (path: string) => {
      const created = await invoke<string>("gallery_create_folder", { path });
      // With its parent folders ("a/b" also makes "a"), as the next listing will have them
      const parts = created.split("/");
      const added = parts.map((_, i) => parts.slice(0, i + 1).join("/"));
      setFolders((list) => [...new Set([...list, ...added])].sort());
      return created;
    },
    [],
  );

  const items = useMemo(
    () => [...session, ...files].sort((a, b) => b.createdAt - a.createdAt),
    [session, files],
  );

  return {
    available,
    dir,
    folders,
    items,
    loading,
    error,
    refresh,
    store,
    setFavorite,
    rename,
    settings,
    saveSettings,
    output,
    setOutput,
    addSession,
    remove,
    move,
    createFolder,
  };
}
