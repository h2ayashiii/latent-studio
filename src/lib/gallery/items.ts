import { convertFileSrc, invoke, isTauri } from "@tauri-apps/api/core";
import type { GeneratedImage, InputImage } from "../../types";
import { isRecord, paramsFromGraph, paramsFromMetadata, parseParametersText } from "./metadata";
import type { GalleryFile, GalleryImageMeta, GalleryImageSummary, GalleryItem, GallerySource } from "./types";

function absolutePath(dir: string, path: string): string {
  const sep = dir.includes("\\") ? "\\" : "/";
  return `${dir.replace(/[\\/]+$/, "")}${sep}${path.split("/").join(sep)}`;
}

export function buildSearchText(fields: {
  prompt: string;
  negativePrompt: string;
  rawPrompt?: string | null;
  model: string;
  seed: number | null;
  path: string | null;
}): string {
  return [fields.prompt, fields.negativePrompt, fields.rawPrompt ?? "", fields.model, fields.seed ?? "", fields.path ?? ""]
    .join("\n")
    .toLowerCase();
}

/** Converts a lightweight Rust summary into a gallery item (full params are loaded on demand) */
export function itemFromSummary(summary: GalleryImageSummary, _dir: string | null = null): GalleryItem {
  return {
    id: summary.path,
    path: summary.path,
    file: summary.file,
    url: isTauri() ? convertFileSrc(summary.file) : summary.file,
    width: summary.width,
    height: summary.height,
    size: summary.size,
    createdAt: summary.modified,
    kind: summary.kind,
    params: null,
    expanded: null,
    recalled: null,
    source: summary.source,
    prompt: summary.prompt,
    negativePrompt: summary.negativePrompt,
    model: summary.model,
    seed: summary.seed,
    steps: summary.steps,
    cfg: summary.cfg,
    hasParams: summary.hasParams,
    detailsLoaded: !summary.hasParams,
    searchText: buildSearchText({
      prompt: summary.prompt,
      negativePrompt: summary.negativePrompt,
      rawPrompt: summary.rawPrompt,
      model: summary.model,
      seed: summary.seed,
      path: summary.path,
    }),
    favorite: !!summary.favorite,
  };
}

/** Hydrates a summary item with full metadata fetched from `gallery_item_meta` */
export function applyItemMeta(item: GalleryItem, meta: GalleryImageMeta, dir: string | null = null): GalleryItem {
  if (!item.path || !item.file) return { ...item, detailsLoaded: true };
  return itemFromFile(
    {
      path: item.path,
      file: item.file,
      size: item.size ?? 0,
      modified: item.createdAt,
      favorite: item.favorite,
      ...meta,
    },
    dir,
  );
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
    steps: null,
    cfg: null,
    hasParams: false,
    detailsLoaded: true,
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
    const prompt = expanded?.prompt ?? params.prompt;
    const negativePrompt = expanded?.negativePrompt ?? params.negativePrompt;
    return {
      ...base,
      kind,
      params,
      expanded,
      source: "latentStudio",
      prompt,
      negativePrompt,
      model: params.model,
      seed: params.seed,
      steps: params.steps,
      cfg: params.cfg,
      hasParams: true,
      searchText: buildSearchText({
        prompt,
        negativePrompt,
        rawPrompt: params.prompt,
        model: params.model,
        seed: params.seed,
        path: file.path,
      }),
    };
  }
  if (file.parameters) {
    const recalled = parseParametersText(file.parameters);
    const prompt = recalled.prompt ?? "";
    const negativePrompt = recalled.negativePrompt ?? "";
    const model = recalled.model ?? "";
    const seed = recalled.seed ?? null;
    return {
      ...base,
      recalled,
      source: "parameters",
      prompt,
      negativePrompt,
      model,
      seed,
      steps: recalled.steps ?? null,
      cfg: recalled.cfg ?? null,
      hasParams: true,
      searchText: buildSearchText({ prompt, negativePrompt, model, seed, path: file.path }),
    };
  }
  if (file.comfyGraph) {
    const recalled = file.comfyParams ? paramsFromGraph(file.comfyParams) : null;
    const hasRecalled = !!(recalled && Object.keys(recalled).length > 0);
    const prompt = recalled?.prompt ?? base.prompt;
    const negativePrompt = recalled?.negativePrompt ?? base.negativePrompt;
    const model = recalled?.model ?? "";
    const seed = recalled?.seed ?? null;
    return {
      ...base,
      recalled: hasRecalled ? recalled : null,
      source: "comfyui",
      prompt,
      negativePrompt,
      model,
      seed,
      steps: recalled?.steps ?? null,
      cfg: recalled?.cfg ?? null,
      hasParams: hasRecalled,
      searchText: buildSearchText({ prompt, negativePrompt, model, seed, path: file.path }),
    };
  }
  return {
    ...base,
    source: "none",
    searchText: buildSearchText({
      prompt: base.prompt,
      negativePrompt: base.negativePrompt,
      model: "",
      seed: null,
      path: file.path,
    }),
  };
}

/** An image of this session that is not in the output folder (simulated, or saving failed) */
export function itemFromGenerated(image: GeneratedImage): GalleryItem {
  const prompt = image.expanded?.prompt ?? image.params.prompt;
  const negativePrompt = image.expanded?.negativePrompt ?? image.params.negativePrompt;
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
    prompt,
    negativePrompt,
    model: image.params.model,
    seed: image.seed,
    steps: image.params.steps,
    cfg: image.params.cfg,
    hasParams: true,
    detailsLoaded: true,
    searchText: buildSearchText({
      prompt,
      negativePrompt,
      rawPrompt: image.params.prompt,
      model: image.params.model,
      seed: image.seed,
      path: null,
    }),
    favorite: false,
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
  model: string | null = null,
) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((item) => {
    if (source !== "all" && item.source !== source) return false;
    if (model !== null && item.model !== model) return false;
    if (favoritesOnly && !item.favorite) return false;
    if (words.length === 0) return true;
    const text =
      item.searchText ??
      buildSearchText({
        prompt: item.prompt,
        negativePrompt: item.negativePrompt,
        rawPrompt: item.params?.prompt,
        model: item.model,
        seed: item.seed,
        path: item.path,
      });
    return words.every((w) => text.includes(w));
  });
}

export function imageModels(items: GalleryItem[]): string[] {
  return [...new Set(items.map((i) => i.model).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

export type ImageSort =
  | "newest"
  | "oldest"
  | "size-desc"
  | "size-asc"
  | "steps-desc"
  | "steps-asc"
  | "cfg-desc"
  | "cfg-asc";

function compareNullableNumber(a: number | null | undefined, b: number | null | undefined, desc: boolean): number {
  const aHas = typeof a === "number";
  const bHas = typeof b === "number";
  if (aHas && bHas) return desc ? b - a : a - b;
  if (aHas) return -1;
  if (bHas) return 1;
  return 0;
}

export function sortItems(items: GalleryItem[], sort: ImageSort): GalleryItem[] {
  if (sort === "newest") return items;
  if (sort === "oldest") return items.slice().reverse();
  const desc = sort.endsWith("-desc");
  return items.slice().sort((a, b) => {
    let diff = 0;
    if (sort === "size-desc" || sort === "size-asc") {
      diff = compareNullableNumber(a.size, b.size, desc);
    } else if (sort === "steps-desc" || sort === "steps-asc") {
      diff = compareNullableNumber(
        a.steps ?? a.params?.steps ?? a.recalled?.steps,
        b.steps ?? b.params?.steps ?? b.recalled?.steps,
        desc,
      );
    } else if (sort === "cfg-desc" || sort === "cfg-asc") {
      diff = compareNullableNumber(
        a.cfg ?? a.params?.cfg ?? a.recalled?.cfg,
        b.cfg ?? b.params?.cfg ?? b.recalled?.cfg,
        desc,
      );
    }
    return diff !== 0 ? diff : b.createdAt - a.createdAt;
  });
}

/**
 * Thumbnail asset URLs resolved in this session, the most recently used last.
 * Each entry is a short `asset://` URL string pointing to the cached thumbnail (`.thumb`) on disk.
 */
const thumbnails = new Map<string, Promise<string | null>>();
const resolvedThumbnails = new Map<string, string | null>();
const MAX_THUMBNAILS = 1000;

export function clearGalleryThumbnailCache(): void {
  thumbnails.clear();
  resolvedThumbnails.clear();
}

export function galleryThumbKey(item: Pick<GalleryItem, "path" | "size" | "createdAt">): string {
  return `${item.path}|${item.size}|${item.createdAt}`;
}

export function peekGalleryThumbnail(item: Pick<GalleryItem, "path" | "url" | "size" | "createdAt">): string | null {
  if (!item.path || !isTauri()) return item.url;
  return resolvedThumbnails.get(galleryThumbKey(item)) ?? null;
}

export function loadGalleryThumbnail(item: Pick<GalleryItem, "path" | "url" | "size" | "createdAt">): Promise<string | null> {
  if (!item.path || !isTauri()) return Promise.resolve(item.url);
  const key = galleryThumbKey(item);
  let promise = thumbnails.get(key);
  if (promise) {
    thumbnails.delete(key);
  } else {
    promise = invoke<string>("gallery_thumbnail", { path: item.path })
      .then((thumbPath) => {
        const url = thumbPath ? convertFileSrc(thumbPath) : null;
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

/** Bytes of an image in the output folder */
export async function readGalleryImage(path: string): Promise<Uint8Array> {
  const data = await invoke<ArrayBuffer | number[]>("gallery_read", { path });
  return data instanceof ArrayBuffer ? new Uint8Array(data) : Uint8Array.from(data);
}
