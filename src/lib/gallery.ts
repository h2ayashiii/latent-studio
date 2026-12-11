import { useCallback, useEffect, useMemo, useState } from "react";
import { convertFileSrc, invoke, isTauri } from "@tauri-apps/api/core";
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
}

interface GalleryList {
  dir: string;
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
  /** Parameters read from another tool's text (A1111 style), only what it states */
  recalled: Partial<GenerationParams> | null;
  source: GallerySource;
  prompt: string;
  negativePrompt: string;
  model: string;
  seed: number | null;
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

export function metadataFor(kind: ProjectKind, params: GenerationParams): Record<string, unknown> {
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
    recalled: null,
    source: "none",
    prompt: file.comfyTexts[0] ?? "",
    negativePrompt: file.comfyTexts[1] ?? "",
    model: "",
    seed: null,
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
    return {
      ...base,
      kind,
      params,
      source: "latentStudio",
      prompt: params.prompt,
      negativePrompt: params.negativePrompt,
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
  return { ...base, source: file.comfyGraph ? "comfyui" : "none" };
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
    recalled: null,
    source: "latentStudio",
    prompt: image.params.prompt,
    negativePrompt: image.params.negativePrompt,
    model: image.params.model,
    seed: image.seed,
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
export function filterItems(items: GalleryItem[], query: string, source: GallerySource | "all" = "all") {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((item) => {
    if (source !== "all" && item.source !== source) return false;
    if (words.length === 0) return true;
    const text = [item.prompt, item.negativePrompt, item.model, item.seed ?? "", item.path ?? ""]
      .join("\n")
      .toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** Today's folder for new images, in local time: `LatentStudio/2026-12-10/img` */
export function filenamePrefix(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `LatentStudio/${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}/img`;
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
] as const;

export const DEFAULT_NAME_FORMAT = "{date}_{time}_{seed}";

export interface NameValues {
  seed: number;
  /** Null when the model's hash is unknown */
  modelHash: string | null;
  date: Date;
}

/** Problem with a format, or null when it is fine */
export function checkNameFormat(format: string): string | null {
  if (!format.trim()) return "The format is empty";
  const names: readonly string[] = NAME_VARIABLES.map((v) => v.name);
  let rest = format.trim();
  for (;;) {
    const open = rest.indexOf("{");
    const close = rest.indexOf("}");
    if (open < 0 && close < 0) return null;
    if (open < 0 || close < open) return "Braces must enclose a variable, like {seed}";
    const name = rest.slice(open + 1, close);
    if (!names.includes(name)) return `Unknown variable {${name}}`;
    rest = rest.slice(close + 1);
  }
}

/** Fills in a file name format. The Rust side replaces characters that file names cannot hold. */
export function formatFileName(format: string, values: NameValues): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const d = values.date;
  const vars: Record<string, string> = {
    seed: String(values.seed),
    model_hash: values.modelHash ?? "unknown",
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`,
  };
  return format.trim().replace(/\{(\w+)\}/g, (all, name: string) => vars[name] ?? all);
}

export interface GallerySettings {
  fileNameFormat: string;
}

export interface Gallery {
  available: boolean;
  dir: string | null;
  items: GalleryItem[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  /** Saves an image ComfyUI returned; returns null outside the desktop app */
  store: (ref: ImageRef, data: Uint8Array, name?: string) => Promise<GalleryItem | null>;
  settings: GallerySettings;
  saveSettings: (settings: GallerySettings) => Promise<void>;
  /** Images of this session that are not saved */
  addSession: (images: GeneratedImage[]) => void;
  remove: (items: GalleryItem[]) => Promise<number>;
}

export function useGallery(): Gallery {
  const available = isTauri();
  const [dir, setDir] = useState<string | null>(null);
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

  const [settings, setSettings] = useState<GallerySettings>({ fileNameFormat: DEFAULT_NAME_FORMAT });
  useEffect(() => {
    if (available) void invoke<GallerySettings>("gallery_settings").then(setSettings).catch(() => undefined);
  }, [available]);
  const saveSettings = useCallback(
    async (next: GallerySettings) => {
      if (available) await invoke<void>("gallery_save_settings", { settings: next });
      setSettings(next);
    },
    [available],
  );

  const store = useCallback(
    async (ref: ImageRef, data: Uint8Array, name?: string) => {
      if (!available) return null;
      // Header values must be ASCII
      const result = await invoke<StoreResult>("gallery_store", data, {
        headers: {
          "x-subfolder": encodeURIComponent(ref.subfolder),
          "x-filename": encodeURIComponent(ref.filename),
          ...(name ? { "x-name": encodeURIComponent(name) } : {}),
        },
      });
      const item = itemFromFile(result.image, dir);
      setFiles((list) => [item, ...list.filter((i) => i.id !== item.id)]);
      return item;
    },
    [available, dir],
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

  const items = useMemo(
    () => [...session, ...files].sort((a, b) => b.createdAt - a.createdAt),
    [session, files],
  );

  return { available, dir, items, loading, error, refresh, store, settings, saveSettings, addSession, remove };
}
