import type { ImageSort } from "./gallery";
import type { ModelSort } from "./models";

const IMAGES_FILTER_KEY = "latent-studio.images.filter";
const IMAGES_SORT_KEY = "latent-studio.images.sort";
const MODELS_FILTER_KEY = "latent-studio.models.filter";
const MODELS_SORT_KEY = "latent-studio.models.sort";

export const DEFAULT_IMAGES_FILTER = "all";
export const DEFAULT_IMAGES_SORT: ImageSort = "newest";
export const DEFAULT_MODELS_FILTER = "all";
export const DEFAULT_MODELS_SORT: ModelSort = "name-asc";

const VALID_IMAGE_SORTS = new Set<ImageSort>([
  "newest",
  "oldest",
  "size-desc",
  "size-asc",
  "steps-desc",
  "steps-asc",
  "cfg-desc",
  "cfg-asc",
]);

const VALID_MODEL_SORTS = new Set<ModelSort>([
  "name-asc",
  "name-desc",
  "size-desc",
  "size-asc",
  "modified-desc",
  "modified-asc",
]);

function readStorage(key: string): string | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(key, value);
  } catch {
    // Ignore storage errors (private mode / quota)
  }
}

export function loadImagesFilter(): string {
  return readStorage(IMAGES_FILTER_KEY) || DEFAULT_IMAGES_FILTER;
}

export function saveImagesFilter(filter: string): void {
  writeStorage(IMAGES_FILTER_KEY, filter);
}

export function loadImagesSort(): ImageSort {
  const saved = readStorage(IMAGES_SORT_KEY) as ImageSort | null;
  return saved && VALID_IMAGE_SORTS.has(saved) ? saved : DEFAULT_IMAGES_SORT;
}

export function saveImagesSort(sort: ImageSort): void {
  writeStorage(IMAGES_SORT_KEY, sort);
}

export function loadModelsFilter(): string {
  return readStorage(MODELS_FILTER_KEY) || DEFAULT_MODELS_FILTER;
}

export function saveModelsFilter(filter: string): void {
  writeStorage(MODELS_FILTER_KEY, filter);
}

export function loadModelsSort(): ModelSort {
  const saved = readStorage(MODELS_SORT_KEY) as ModelSort | null;
  return saved && VALID_MODEL_SORTS.has(saved) ? saved : DEFAULT_MODELS_SORT;
}

export function saveModelsSort(sort: ModelSort): void {
  writeStorage(MODELS_SORT_KEY, sort);
}
