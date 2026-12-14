import { convertFileSrc, invoke, isTauri } from "@tauri-apps/api/core";
import type { GeneratedImage, InputImage } from "../../types";
import { isRecord, paramsFromGraph, paramsFromMetadata, parseParametersText } from "./metadata";
import type { GalleryFile, GalleryItem, GallerySource } from "./types";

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
    const text = [item.prompt, item.negativePrompt, item.params?.prompt ?? "", item.model, item.seed ?? "", item.path ?? ""]
      .join("\n")
      .toLowerCase();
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
      diff = compareNullableNumber(a.params?.steps ?? a.recalled?.steps, b.params?.steps ?? b.recalled?.steps, desc);
    } else if (sort === "cfg-desc" || sort === "cfg-asc") {
      diff = compareNullableNumber(a.params?.cfg ?? a.recalled?.cfg, b.params?.cfg ?? b.recalled?.cfg, desc);
    }
    return diff !== 0 ? diff : b.createdAt - a.createdAt;
  });
}

/**
 * Thumbnails (data URLs of about 20-40 KB) read in this session, the most recently used last. Kept to a limit so
 * browsing a large gallery does not keep every thumbnail in memory; the Rust side caches them on disk, so one that
 * was dropped is read again quickly.
 */
const thumbnails = new Map<string, Promise<string | null>>();
const MAX_THUMBNAILS = 1000;

export function loadGalleryThumbnail(item: GalleryItem): Promise<string | null> {
  if (!item.path || !isTauri()) return Promise.resolve(item.url);
  const key = `${item.path}|${item.size}|${item.createdAt}`;
  let promise = thumbnails.get(key);
  if (promise) {
    thumbnails.delete(key);
  } else {
    promise = invoke<string>("gallery_thumbnail", { path: item.path }).catch(() => null);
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
