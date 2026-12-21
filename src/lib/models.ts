import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { convertFileSrc, invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/** Model files in the models folder and their information (src-tauri/src/models) */

export interface ModelInfo {
  source: "civitai" | "stabilityMatrix" | "civitaiInfo";
  modelId: number | null;
  versionId: number | null;
  modelName: string | null;
  versionName: string | null;
  modelType: string | null;
  baseModel: string | null;
  trainedWords: string[];
  tags: string[];
  nsfw: boolean;
  author: string | null;
  description: string | null;
  url: string | null;
}

export interface ModelEntry {
  /** ComfyUI's folder name: checkpoints, loras, vae, ... */
  kind: string;
  comfyName: string;
  fileName: string;
  path: string;
  size: number;
  modified: number;
  sha256: string | null;
  autoV2: string | null;
  info: ModelInfo | null;
  civitai: "found" | "notFound" | null;
  hasThumbnail: boolean;
  /** Modification time (ms) of the preview image file, used to bust thumbnail cache when preview changes */
  previewModified?: number | null;
  /** What the user wrote about the model in this app */
  user: UserInfo | null;
  /** Precomputed lowercase search haystack */
  searchText?: string;
}

export interface UserInfo {
  title: string | null;
  trainedWords: string[] | null;
  notes: string | null;
}

/** Trigger words: the user's when set, else Civitai's */
export function triggerWords(entry: ModelEntry): string[] {
  return entry.user?.trainedWords ?? entry.info?.trainedWords ?? [];
}

export interface ModelList {
  modelsDir: string | null;
  entries: ModelEntry[];
}

export interface ModelProgress {
  task: "hash" | "civitai";
  current: number;
  total: number;
  name: string;
  fraction: number;
}

export interface JobSummary {
  hashed: number;
  found: number;
  notFound: number;
  failed: string[];
  cancelled: boolean;
}

export interface ModelSettings {
  civitaiApiKey: string | null;
  showNsfwPreviews: boolean;
}

export const KIND_LABELS: Record<string, string> = {
  checkpoints: "Checkpoints",
  loras: "LoRA",
  embeddings: "Embeddings",
  vae: "VAE",
  upscale_models: "Upscalers",
  controlnet: "ControlNet",
  diffusion_models: "Diffusion models",
  text_encoders: "Text encoders",
  clip_vision: "CLIP vision",
  hypernetworks: "Hypernetworks",
  style_models: "Style models",
  gligen: "GLIGEN",
  vae_approx: "VAE approx",
  latent_upscale_models: "Latent upscalers",
  photomaker: "PhotoMaker",
  model_patches: "Model patches",
  ipadapter: "IP-Adapter",
  ultralytics: "Detectors (Ultralytics)",
  sams: "SAM",
};

export function kindLabel(kind: string) {
  return KIND_LABELS[kind] ?? kind;
}

/** Title shown for a model: Civitai's name, else the file name without extension */
export function modelTitle(entry: ModelEntry) {
  return entry.user?.title || entry.info?.modelName || entry.fileName.replace(/\.[^.]+$/, "");
}

export function formatSize(bytes: number) {
  if (bytes >= 1 << 30) return `${(bytes / (1 << 30)).toFixed(2)} GB`;
  if (bytes >= 1 << 20) return `${(bytes / (1 << 20)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export type InfoFilter = "all" | "withInfo" | "withoutInfo";

export interface ModelFilter {
  kind: string | null;
  query: string;
  baseModel: string | null;
  info: InfoFilter;
}

function buildModelSearchText(e: ModelEntry): string {
  return [
    e.comfyName,
    e.info?.modelName,
    e.info?.versionName,
    e.info?.baseModel,
    e.info?.modelType,
    e.info?.author,
    ...(e.info?.trainedWords ?? []),
    ...(e.info?.tags ?? []),
    e.user?.title,
    ...(e.user?.trainedWords ?? []),
    e.user?.notes,
    e.autoV2,
  ]
    .filter(Boolean)
    .join("\n")
    .toLowerCase();
}

/** Words of the query must all appear in the name, path, Civitai names, base model, trigger words or tags */
export function filterModels(entries: ModelEntry[], filter: ModelFilter): ModelEntry[] {
  const words = filter.query.toLowerCase().split(/\s+/).filter(Boolean);
  return entries.filter((e) => {
    if (filter.kind && e.kind !== filter.kind) return false;
    if (filter.baseModel && e.info?.baseModel !== filter.baseModel) return false;
    if (filter.info === "withInfo" && !e.info) return false;
    if (filter.info === "withoutInfo" && e.info) return false;
    if (!words.length) return true;
    const haystack = e.searchText ?? buildModelSearchText(e);
    return words.every((w) => haystack.includes(w));
  });
}

export function baseModels(entries: ModelEntry[]): string[] {
  return [...new Set(entries.map((e) => e.info?.baseModel).filter((b): b is string => !!b))].sort();
}

const KIND_ORDER = new Map(Object.keys(KIND_LABELS).map((k, i) => [k, i]));

export function kindCounts(entries: ModelEntry[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const e of entries) counts.set(e.kind, (counts.get(e.kind) ?? 0) + 1);
  const rank = (kind: string) => KIND_ORDER.get(kind) ?? 99;
  return [...counts].sort((a, b) => rank(a[0]) - rank(b[0]));
}

export type ModelSort =
  | "name-asc"
  | "name-desc"
  | "size-desc"
  | "size-asc"
  | "modified-desc"
  | "modified-asc";

const nameCollator = new Intl.Collator(undefined, { sensitivity: "base" });

export function sortModels(entries: ModelEntry[], sort: ModelSort): ModelEntry[] {
  const decorated = entries.map((entry) => ({ entry, title: modelTitle(entry) }));
  decorated.sort((a, b) => {
    const byName = () => nameCollator.compare(a.title, b.title);
    if (sort === "name-asc") return byName();
    if (sort === "name-desc") return -byName();
    if (sort === "size-desc") return b.entry.size - a.entry.size || byName();
    if (sort === "size-asc") return a.entry.size - b.entry.size || byName();
    if (sort === "modified-desc") return b.entry.modified - a.entry.modified || byName();
    return a.entry.modified - b.entry.modified || byName();
  });
  return decorated.map((d) => d.entry);
}

const thumbnails = new Map<string, Promise<string | null>>();
const resolvedThumbnails = new Map<string, string | null>();
const MAX_THUMBNAILS = 1000;

function thumbCacheKey(path: string, revision?: number | null): string {
  return `${path}|${revision ?? ""}`;
}

export function peekThumbnail(path: string, revision?: number | null): string | null {
  return resolvedThumbnails.get(thumbCacheKey(path, revision)) ?? null;
}

/** Thumbnail asset URL, loaded once per (path, revision) and LRU-bounded */
export function loadThumbnail(path: string, revision?: number | null): Promise<string | null> {
  const key = thumbCacheKey(path, revision);
  let promise = thumbnails.get(key);
  if (promise) {
    thumbnails.delete(key);
  } else {
    promise = invoke<string | null>("models_thumbnail", { path })
      .then((thumbPath) => {
        const url = thumbPath ? (isTauri() ? `${convertFileSrc(thumbPath)}${revision ? `?v=${revision}` : ""}` : thumbPath) : null;
        resolvedThumbnails.set(key, url);
        if (resolvedThumbnails.size > MAX_THUMBNAILS) {
          resolvedThumbnails.delete(resolvedThumbnails.keys().next().value!);
        }
        return url;
      })
      .catch(() => null);
  }
  thumbnails.set(key, promise);
  if (thumbnails.size > MAX_THUMBNAILS) thumbnails.delete(thumbnails.keys().next().value!);
  return promise;
}

function evictThumbnail(path: string) {
  const prefix = `${path}|`;
  for (const key of thumbnails.keys()) {
    if (key.startsWith(prefix)) thumbnails.delete(key);
  }
  for (const key of resolvedThumbnails.keys()) {
    if (key.startsWith(prefix)) resolvedThumbnails.delete(key);
  }
}

const progressListeners = new Set<() => void>();
let progressSnapshot: ModelProgress | null = null;

function setModelsProgress(next: ModelProgress | null) {
  progressSnapshot = next;
  for (const l of progressListeners) l();
}

function subscribeModelsProgress(listener: () => void) {
  progressListeners.add(listener);
  return () => {
    progressListeners.delete(listener);
  };
}

function getModelsProgressSnapshot() {
  return progressSnapshot;
}

/** Subscribes to model hashing/Civitai progress without re-rendering the root App component */
export function useModelsProgress(): ModelProgress | null {
  return useSyncExternalStore(subscribeModelsProgress, getModelsProgressSnapshot);
}

/** The model list and the actions on it. `available` is false outside the Tauri app. */
export function useModels() {
  const available = isTauri();
  const [list, setList] = useState<ModelList | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const refreshGenRef = useRef(0);
  const inFlightRef = useRef(0);

  const refresh = useCallback(async () => {
    if (!available) return;
    const gen = ++refreshGenRef.current;
    inFlightRef.current += 1;
    setLoading(true);
    try {
      const next = await invoke<ModelList>("models_list");
      if (refreshGenRef.current !== gen) return;
      setList({
        ...next,
        entries: next.entries.map((e) => ({ ...e, searchText: buildModelSearchText(e) })),
      });
    } finally {
      inFlightRef.current = Math.max(0, inFlightRef.current - 1);
      if (inFlightRef.current === 0) setLoading(false);
    }
  }, [available]);

  useEffect(() => {
    if (!available) return;
    const unlisten = listen<ModelProgress>("models-progress", (e) => setModelsProgress(e.payload));
    return () => void unlisten.then((f) => f());
  }, [available]);

  // Files changed in the models folder: read the list again once it has been read
  const loaded = list !== null;
  useEffect(() => {
    if (!available || !loaded) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unlisten = listen("models-changed", () => {
      clearTimeout(timer);
      timer = setTimeout(() => void refresh().catch(() => undefined), 500);
    });
    return () => {
      clearTimeout(timer);
      void unlisten.then((f) => f());
    };
  }, [available, loaded, refresh]);

  const runJob = useCallback(
    async (command: "models_hash" | "models_fetch_civitai", args: Record<string, unknown>) => {
      setBusy(true);
      setModelsProgress(null);
      try {
        return await invoke<JobSummary>(command, args);
      } finally {
        setBusy(false);
        setModelsProgress(null);
        await refresh().catch(() => undefined);
      }
    },
    [refresh],
  );

  return {
    available,
    list,
    loading,
    busy,
    refresh,
    hash: (paths: string[]) => runJob("models_hash", { paths }),
    fetchCivitai: (paths: string[], refresh = false) => runJob("models_fetch_civitai", { paths, refresh }),
    cancel: () => invoke<void>("models_cancel"),
    saveUserInfo: async (path: string, info: UserInfo) => {
      await invoke<void>("models_save_user_info", { path, info });
      await refresh();
    },
    rename: async (path: string, name: string) => {
      const next = await invoke<string>("models_rename", { path, name });
      evictThumbnail(path);
      await refresh();
      return next;
    },
    remove: async (path: string) => {
      await invoke<void>("models_delete", { path });
      evictThumbnail(path);
      await refresh();
    },
    settings: () => invoke<ModelSettings>("models_settings"),
    saveSettings: (settings: ModelSettings) => invoke<void>("models_save_settings", { settings }),
  };
}

export type Models = ReturnType<typeof useModels>;
